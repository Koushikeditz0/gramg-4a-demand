-- =====================================================================
-- Gram Setu SQL v292 — Phase C: Admin Add Account / Change Joint Account
--
-- Changes:
--   1. Extends private.photo_access() so gp_admin (own GP) and super_admin
--      (any GP) can upload optional passbook photos to their own folder
--      ("<gp_id>/<uid>/<file>.jpg") in R2 / Supabase Storage.
--   2. Adds safety guard in public.admin_account_photo_cleanup() so
--      no-photo entries ('no-photo/%') are never sent to storage deletion.
--   3. Adds public.admin_save_worker_account() (Admin only, audit logged):
--      - Allowed when worker has NO account, or when existing account is
--        automatically detected as Joint (reason required for Joint change).
--      - Blocks changing a normal single existing account (often frozen on
--        portal) and blocks saving an account number already used by another
--        worker in the same GP (same normalized account_no + IFSC prefix) or
--        marked Joint.
--      - Updates public.worker_accounts AND inserts a status='done' row into
--        public.account_photos so it immediately appears in the K-Desk Bank
--        Queue (admin_kdesk_bank_queue & kdesk_bank_pending).
--      - No-photo case uses a unique 'no-photo/<gp>/<worker>/<uuid>' path
--        with size_bytes=0 and purged_at=now(), keeping every path reader
--        safe (cleanup & stored_bytes skip it; bank queue reads it).
--
-- Safe to run after v291. Safe to run again.
-- =====================================================================

begin;

-- ---------- 1) Allow Admin (gp_admin / super_admin) to upload optional passbook photos ----------
create or replace function private.photo_access(p_name text, p_mode text)
returns boolean language plpgsql stable security definer set search_path to '' as $$
declare v_parts text[] := string_to_array(coalesce(p_name, ''), '/'); v_p public.profiles%rowtype; v_gp smallint;
begin
  if auth.uid() is null or array_length(v_parts, 1) <> 3 or v_parts[1] !~ '^\d{1,5}$' then return false; end if;
  if not private.session_ok() then return false; end if;
  select * into v_p from public.profiles where user_id = auth.uid() and active;
  if not found then return false; end if;
  v_gp := v_parts[1]::smallint;
  if p_mode = 'insert' then
    if v_parts[2] <> auth.uid()::text or v_parts[3] !~ '^[A-Za-z0-9_-]{1,80}\.jpg$' then
      return false;
    end if;
    if v_p.role = 'super_admin' then return true; end if;
    if v_p.role in ('gp_user', 'gp_admin') and v_p.gp_id = v_gp then return true; end if;
    return false;
  end if;
  if v_p.role = 'super_admin' then return true; end if;
  if v_p.role = 'gp_admin' and v_p.gp_id = v_gp then return true; end if;
  return v_p.role = 'gp_user' and v_p.gp_id = v_gp and v_parts[2] = auth.uid()::text;
end $$;
revoke all on function private.photo_access(text, text) from public, anon;
grant execute on function private.photo_access(text, text) to authenticated;

-- ---------- 2) Belt-and-suspenders guard in cleanup for no-photo entries ----------
create or replace function public.admin_account_photo_cleanup(p_gp_id smallint)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id);
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'path', a.path))
    from public.account_photos a
   where a.gp_id = p_gp_id
     and a.purged_at is null
     and a.path not like 'no-photo/%'
     and ((a.status = 'new' and a.uploaded_at < now() - interval '30 days')
       or (a.status in ('done', 'returned') and coalesce(a.done_at, a.uploaded_at) < now() - interval '7 days')
       or a.status not in ('new', 'done', 'returned'))), '[]'::jsonb);
end $$;
revoke all on function public.admin_account_photo_cleanup(smallint) from public, anon;
grant execute on function public.admin_account_photo_cleanup(smallint) to authenticated;

-- ---------- 3) Admin RPC: Add account / Change Joint account -> worker_accounts + K-Desk Bank Queue ----------
create or replace function public.admin_save_worker_account(
  p_gp_id smallint,
  p_worker_id bigint,
  p_account_no text,
  p_ifsc text,
  p_bank_name text default null,
  p_reason text default null,
  p_photo_path text default null,
  p_photo_size integer default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
set statement_timeout to '30s'
as $$
declare
  v_uid uuid := private.require_admin_gp(p_gp_id);
  v_w public.workers%rowtype;
  v_old public.worker_accounts%rowtype;
  v_had_old boolean := false;
  v_old_joint boolean := false;
  v_acc text := regexp_replace(coalesce(p_account_no, ''), '\s+', '', 'g');
  v_ifsc text := upper(regexp_replace(coalesce(p_ifsc, ''), '\s+', '', 'g'));
  v_bank text := nullif(left(btrim(coalesce(p_bank_name, '')), 120), '');
  v_reason text := nullif(left(btrim(coalesce(p_reason, '')), 200), '');
  v_photo_path text := nullif(btrim(coalesce(p_photo_path, '')), '');
  v_has_photo boolean := false;
  v_store_path text;
  v_store_size integer := 0;
  v_others jsonb;
  v_photo_id uuid;
begin
  select * into v_w from public.workers where id = p_worker_id and gp_id = p_gp_id;
  if not found then
    raise exception 'NOT_FOUND' using errcode = '22023';
  end if;

  if v_acc !~ '^[0-9]{6,20}$' then
    raise exception 'BAD_ACCOUNT_NO' using errcode = '22023';
  end if;
  if v_ifsc !~ '^[A-Z]{4}0[A-Z0-9]{6}$' then
    raise exception 'BAD_IFSC' using errcode = '22023';
  end if;

  select * into v_old from public.worker_accounts where worker_id = v_w.id;
  v_had_old := found and coalesce(btrim(v_old.account_no), '') <> '';

  if v_had_old then
    v_old_joint := jsonb_array_length(
      private.worker_joint_others(v_w.gp_id, v_w.id, v_old.account_no, v_old.ifsc)
    ) > 0;
    if not v_old_joint then
      raise exception 'ACCOUNT_ALREADY_EXISTS'
        using errcode = '22023',
              hint = 'Only missing or Joint accounts can be updated here.';
    end if;
    if v_reason is null then
      raise exception 'NEED_REASON'
        using errcode = '22023',
              hint = 'Enter a reason for changing this Joint account.';
    end if;
  end if;

  -- Block if the new account number already belongs to another worker in this GP
  v_others := private.worker_joint_others(v_w.gp_id, v_w.id, v_acc, v_ifsc);
  if jsonb_array_length(v_others) > 0 then
    raise exception 'ACCOUNT_ALREADY_IN_USE'
      using errcode = '22023',
            hint = 'This account number is already used by another worker in this GP.';
  end if;

  -- Also block if the new account number is marked Joint on another worker in this GP
  if exists (
    select 1
      from public.worker_accounts a
      join public.workers w on w.id = a.worker_id
     where w.gp_id = v_w.gp_id
       and w.id <> v_w.id
       and a.is_joint = true
       and private.worker_account_norm(a.account_no) = private.worker_account_norm(v_acc)
       and (
         nullif(upper(left(btrim(coalesce(a.ifsc, '')), 4)), '') is null
         or upper(left(btrim(coalesce(a.ifsc, '')), 4)) = left(v_ifsc, 4)
       )
  ) then
    raise exception 'ACCOUNT_MARKED_JOINT'
      using errcode = '22023',
            hint = 'This account number is marked Joint on another worker in this GP.';
  end if;

  -- Optional passbook photo validation
  if v_photo_path is not null then
    if split_part(v_photo_path, '/', 1) <> p_gp_id::text
       or split_part(v_photo_path, '/', 2) <> v_uid::text
       or split_part(v_photo_path, '/', 3) !~ '^[A-Za-z0-9_-]{1,80}\.jpg$'
       or (split_part(v_photo_path, '/', 3) !~ '^r2' and
           not exists (select 1 from storage.objects o where o.bucket_id = 'account-copies' and o.name = v_photo_path)) then
      raise exception 'PHOTO_NOT_FOUND' using errcode = '22023';
    end if;
    v_has_photo := true;
    v_store_path := v_photo_path;
    v_store_size := greatest(coalesce(p_photo_size, 0), 0);
  else
    v_has_photo := false;
    v_store_path := 'no-photo/' || p_gp_id::text || '/' || v_w.id::text || '/' || gen_random_uuid()::text;
    v_store_size := 0;
  end if;

  -- 1) Update public.worker_accounts
  insert into public.worker_accounts (worker_id, account_no, ifsc, bank_name, source, updated_at)
  values (v_w.id, v_acc, v_ifsc, coalesce(v_bank, case when v_had_old then v_old.bank_name else null end), 'admin', now())
  on conflict (worker_id) do update
     set account_no = excluded.account_no,
         ifsc = excluded.ifsc,
         bank_name = coalesce(excluded.bank_name, public.worker_accounts.bank_name),
         source = 'admin',
         updated_at = now();

  -- 2) Insert verified row in public.account_photos so it enters K-Desk Bank Queue
  update public.account_photos
     set status = 'replaced'
   where worker_id = v_w.id
     and gp_id = p_gp_id
     and status = 'new'
     and purged_at is null;

  insert into public.account_photos (
    gp_id, worker_id, list_id, path, size_bytes, uploaded_by,
    status, done_at, done_by, purged_at,
    account_no, ifsc, holder_name,
    prev_account, acc_written, portal_status, portal_note, portal_at
  )
  values (
    p_gp_id, v_w.id, null, v_store_path, v_store_size, v_uid,
    'done', now(), v_uid, case when v_has_photo then null else now() end,
    v_acc, v_ifsc, v_w.applicant_name,
    case when v_had_old then to_jsonb(v_old) else null end, true, null, null, null
  )
  returning id into v_photo_id;

  -- 3) Audit log (old & new values with user and time)
  insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
  values (
    v_uid,
    p_gp_id,
    case when v_had_old then 'admin_account_change' else 'admin_account_add' end,
    'worker_accounts',
    v_w.id::text,
    jsonb_build_object(
      'worker_id', v_w.id,
      'job_card_no', v_w.job_card_no,
      'applicant_no', v_w.applicant_no,
      'old_account_no', case when v_had_old then v_old.account_no else null end,
      'old_ifsc', case when v_had_old then v_old.ifsc else null end,
      'old_bank_name', case when v_had_old then v_old.bank_name else null end,
      'new_account_no', v_acc,
      'new_ifsc', v_ifsc,
      'new_bank_name', v_bank,
      'reason', v_reason,
      'has_photo', v_has_photo,
      'photo_id', v_photo_id,
      'at', now()
    )
  );

  return jsonb_build_object(
    'ok', true,
    'worker_id', v_w.id,
    'photo_id', v_photo_id,
    'account_no', v_acc,
    'ifsc', v_ifsc,
    'bank_name', v_bank,
    'queued_for_kdesk', true
  );
end $$;
revoke all on function public.admin_save_worker_account(smallint, bigint, text, text, text, text, text, integer) from public, anon;
grant execute on function public.admin_save_worker_account(smallint, bigint, text, text, text, text, text, integer) to authenticated;

select private.schema_mark(292, 'Phase C: Admin Add/Change Joint account -> worker_accounts + K-Desk Bank Queue');

commit;

notify pgrst, 'reload schema';
