-- =====================================================================
-- Gram Setu SQL v295 — Sync Name as per Aadhaar via K-Desk ABPS Sync
-- & use Name as per Aadhaar as holder_name when queueing Bank updates
--
-- Changes:
--   1. public.kdesk_sync_flags(p_rows, p_run):
--      Reads optional 'an' ("Name as per Aadhaar") from K-Desk ABPS Sync
--      rows via private.import_aadhaar_name() (drops any value containing
--      digits so an Aadhaar number is never stored) and updates
--      public.workers.aadhaar_name automatically on every sync.
--   2. public.admin_save_worker_account(...) &
--      public.admin_viewer_request_approve(p_id):
--      Uses coalesce(nullif(btrim(v_w.aadhaar_name), ''), v_w.applicant_name)
--      as account_photos.holder_name so K-Desk Bank A/c Update fills
--      "Beneficiary Name as per Account" with Name as per Aadhaar.
--
-- Safe to run after v294. Safe to run again.
-- =====================================================================

begin;

-- ---------- 1) kdesk_sync_flags: v285 + automatic workers.aadhaar_name sync ----------
create or replace function public.kdesk_sync_flags(p_rows jsonb, p_run uuid default null)
 returns jsonb
 language plpgsql security definer
 set search_path to ''
 set statement_timeout to '60s'
as $function$
declare
  v_gp smallint := private.require_kdesk();
  v_prefix text; v_in integer; v_matched integer; v_changed integer; v_changes jsonb;
  v_run_gp smallint; v_run_st text; v_back integer := 0; v_new integer := 0; v_aname integer := 0;
  v_jc jsonb := '{}'::jsonb;
begin
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 or jsonb_array_length(p_rows) > 6000 then
    raise exception 'BAD_INPUT' using errcode = '22023';
  end if;
  if p_run is not null then
    insert into public.kdesk_sync_runs (run_id, gp_id) values (p_run, v_gp) on conflict (run_id) do nothing;
    select gp_id, status into v_run_gp, v_run_st from public.kdesk_sync_runs where run_id = p_run;
    if v_run_gp <> v_gp or v_run_st <> 'running' then raise exception 'BAD_RUN' using errcode = '22023'; end if;
  end if;
  select jc_prefix into v_prefix from public.gram_panchayats where id = v_gp;
  v_in := jsonb_array_length(p_rows);

  create temp table if not exists kd_sync_in2 (
    card text, app integer, name text, raw_name text, aname text,
    s boolean, u boolean, b boolean, e boolean, matched boolean
  ) on commit drop;
  -- Ensure column exists if temp table was already created in the same session
  alter table kd_sync_in2 add column if not exists aname text;
  truncate kd_sync_in2;
  insert into kd_sync_in2 (card, app, name, raw_name, aname, s, u, b, e, matched)
  select private.norm_card(x->>'c'),
         case when (x->>'a') ~ '^[0-9]{1,4}$' then (x->>'a')::integer end,
         lower(btrim(regexp_replace(coalesce(x->>'n', ''), '\s+', ' ', 'g'))),
         btrim(regexp_replace(coalesce(x->>'n', ''), '\s+', ' ', 'g')),
         private.import_aadhaar_name(coalesce(x->>'an', x->>'aname')),
         (x->>'s') = '1', (x->>'u') = '1', (x->>'b') = '1', (x->>'e') = '1', false
  from jsonb_array_elements(p_rows) x
  where left(private.norm_card(x->>'c'), 13) = v_prefix;
  analyze kd_sync_in2;

  create temp table if not exists kd_sync_m (
    worker_id bigint primary key, s boolean, u boolean, b boolean, e boolean, aname text
  ) on commit drop;
  alter table kd_sync_m add column if not exists aname text;
  truncate kd_sync_m;
  insert into kd_sync_m (worker_id, s, u, b, e, aname)
  select distinct on (w.id) w.id, i.s, i.u, i.b, i.e, i.aname
  from kd_sync_in2 i
  join public.workers w on w.gp_id = v_gp and private.norm_card(w.job_card_no) = i.card
   and ((i.app is not null and w.applicant_no = i.app)
     or (i.app is null and i.name <> '' and lower(btrim(regexp_replace(coalesce(w.applicant_name, ''), '\s+', ' ', 'g'))) = i.name
         and (select count(*) from kd_sync_in2 j where j.card = i.card and j.app is null and j.name = i.name) = 1))
  order by w.id;
  get diagnostics v_matched = row_count;

  with ch as (
    update public.workers w
       set aadhaar_seeded = m.s, authentication_done = m.u, abps = m.b, ekyc = m.e, updated_at = now()
      from kd_sync_m m
     where w.id = m.worker_id
       and (w.aadhaar_seeded, w.authentication_done, w.abps, w.ekyc) is distinct from (m.s, m.u, m.b, m.e)
    returning w.id, w.job_card_no, w.applicant_no, m.b, m.e)
  select count(*), coalesce(jsonb_agg(jsonb_build_object('jc', job_card_no, 'app', applicant_no, 'abps', b, 'ekyc', e)), '[]'::jsonb)
    into v_changed, v_changes from ch;

  -- v295: populate/refresh workers.aadhaar_name when K-Desk sends 'an'
  update public.workers w
     set aadhaar_name = m.aname
    from kd_sync_m m
   where w.id = m.worker_id
     and m.aname is not null
     and w.aadhaar_name is distinct from m.aname;
  get diagnostics v_aname = row_count;

  if p_run is not null then
    insert into private.kdesk_sync_seen (run_id, worker_id) select p_run, worker_id from kd_sync_m on conflict do nothing;
    update public.workers w set active = true, inactive_reason = null, inactive_at = null, updated_at = now()
      from kd_sync_m m
     where w.id = m.worker_id and not w.active and w.inactive_reason = 'portal_missing';
    get diagnostics v_back = row_count;
    update public.kdesk_sync_runs set rows_in = rows_in + v_in, matched = matched + v_matched, restored = restored + v_back
     where run_id = p_run;
  end if;

  with nw as (
    insert into public.portal_new_workers as t (gp_id, job_card_no, applicant_no, applicant_name, aadhaar_seeded, authentication_done, abps, ekyc)
    select distinct on (i.card, i.app) v_gp, i.card, i.app, left(i.raw_name, 150), i.s, i.u, i.b, i.e
      from kd_sync_in2 i
     where i.app between 1 and 9999 and i.raw_name <> ''
       and i.card ~ '^WB-[0-9]{2}-[0-9]{3}-[0-9]{3}-[0-9]{3}/[0-9]+(-[A-Z])?$'
       and not exists (select 1 from public.workers w
                        where w.gp_id = v_gp and w.applicant_no = i.app and private.norm_card(w.job_card_no) = i.card)
     order by i.card, i.app
    on conflict (gp_id, job_card_no, applicant_no) do update
       set applicant_name = excluded.applicant_name, aadhaar_seeded = excluded.aadhaar_seeded,
           authentication_done = excluded.authentication_done, abps = excluded.abps, ekyc = excluded.ekyc,
           last_seen = now()
     where t.status = 'new'
    returning 1)
  select count(*) into v_new from nw;

  -- v285: mirror missing Job Cards / applicants into Job Card Register (safe-wrapped)
  begin
    v_jc := private.jc_register_from_abps(v_gp, p_rows, p_run);
  exception when others then
    v_jc := jsonb_build_object('jc_error', sqlerrm);
  end;

  insert into public.audit_logs (actor_id, gp_id, action, entity, details)
  values (auth.uid(), v_gp, 'flags_synced_kdesk', 'workers',
          jsonb_build_object('rows_in', v_in, 'matched', v_matched, 'changed', v_changed, 'aadhaar_names', v_aname,
                             'run', p_run, 'restored', v_back, 'new_found', v_new,
                             'jc_new_cards', coalesce((v_jc->>'jc_new_cards')::int, 0),
                             'jc_new_members', coalesce((v_jc->>'jc_new_members')::int, 0),
                             'changes', (select coalesce(jsonb_agg(c), '[]'::jsonb) from (select c from jsonb_array_elements(v_changes) c limit 2000) t)));
  return jsonb_build_object(
    'rows_in', v_in, 'matched', v_matched, 'changed', v_changed, 'aadhaar_names', v_aname,
    'restored', v_back, 'new_found', v_new,
    'jc_new_cards', coalesce((v_jc->>'jc_new_cards')::int, 0),
    'jc_new_members', coalesce((v_jc->>'jc_new_members')::int, 0)
  );
end $function$;
revoke all on function public.kdesk_sync_flags(jsonb, uuid) from public, anon;
grant execute on function public.kdesk_sync_flags(jsonb, uuid) to authenticated;

-- ---------- 2) admin_save_worker_account: editable holder_name (defaults to Name as per Aadhaar) ----------
drop function if exists public.admin_save_worker_account(smallint, bigint, text, text, text, text, text, integer);
create or replace function public.admin_save_worker_account(
  p_gp_id smallint,
  p_worker_id bigint,
  p_account_no text,
  p_ifsc text,
  p_bank_name text default null,
  p_reason text default null,
  p_photo_path text default null,
  p_photo_size integer default null,
  p_holder_name text default null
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
  v_holder text;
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

  v_others := private.worker_joint_others(v_w.gp_id, v_w.id, v_acc, v_ifsc);
  if jsonb_array_length(v_others) > 0 then
    raise exception 'ACCOUNT_ALREADY_IN_USE'
      using errcode = '22023',
            hint = 'This account number is already used by another worker in this GP.';
  end if;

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

  v_holder := coalesce(
    nullif(left(btrim(coalesce(p_holder_name, '')), 120), ''),
    nullif(btrim(v_w.aadhaar_name), ''),
    v_w.applicant_name
  );

  insert into public.worker_accounts (worker_id, account_no, ifsc, bank_name, source, updated_at)
  values (v_w.id, v_acc, v_ifsc, coalesce(v_bank, case when v_had_old then v_old.bank_name else null end), 'admin', now())
  on conflict (worker_id) do update
     set account_no = excluded.account_no,
         ifsc = excluded.ifsc,
         bank_name = coalesce(excluded.bank_name, public.worker_accounts.bank_name),
         source = 'admin',
         updated_at = now();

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
    v_acc, v_ifsc, v_holder,
    case when v_had_old then to_jsonb(v_old) else null end, true, null, null, null
  )
  returning id into v_photo_id;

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
      'holder_name', v_holder,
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
    'holder_name', v_holder,
    'account_no', v_acc,
    'ifsc', v_ifsc,
    'bank_name', v_bank,
    'queued_for_kdesk', true
  );
end $$;
revoke all on function public.admin_save_worker_account(smallint, bigint, text, text, text, text, text, integer, text) from public, anon;
grant execute on function public.admin_save_worker_account(smallint, bigint, text, text, text, text, text, integer, text) to authenticated;

-- ---------- 3) admin_viewer_request_approve: also use Name as per Aadhaar as holder_name ----------
create or replace function public.admin_viewer_request_approve(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to ''
set statement_timeout to '30s'
as $$
declare
  v_r public.viewer_update_requests%rowtype;
  v_uid uuid;
  v_w public.workers%rowtype;
  v_old public.worker_accounts%rowtype;
  v_had_old boolean := false;
  v_others jsonb;
  v_has_photo boolean := false;
  v_store_path text;
  v_store_size integer := 0;
  v_photo_id uuid;
  v_holder text;
  v_old_mob text;
  v_old_rel text;
  v_mob_res jsonb;
begin
  select * into v_r from public.viewer_update_requests where id = p_id for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = '22023';
  end if;
  v_uid := private.require_admin_gp(v_r.gp_id);
  if v_r.status <> 'pending' then
    raise exception 'ALREADY_REVIEWED' using errcode = '22023';
  end if;

  if v_r.req_type = 'mobile' then
    select m.mobile_no, m.mobile_belongs_to
      into v_old_mob, v_old_rel
      from public.jc_register_members m
     where m.id = v_r.member_id and m.gp_id = v_r.gp_id;
    if not found then
      raise exception 'NOT_FOUND' using errcode = '22023';
    end if;

    v_mob_res := private.jc_set_mobile_impl(
      v_r.member_id, v_r.mobile_no, false, v_uid, 'admin', v_r.mobile_belongs_to
    );

    update public.viewer_update_requests
       set status = 'approved',
           return_reason = null,
           reviewed_by = v_uid,
           reviewed_at = now()
     where id = v_r.id;

    insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
    values (
      v_uid, v_r.gp_id, 'viewer_request_approve_mobile', 'viewer_update_requests', v_r.id::text,
      jsonb_build_object(
        'member_id', v_r.member_id,
        'job_card_no', v_r.job_card_no,
        'old_mobile', v_old_mob,
        'old_belongs_to', v_old_rel,
        'new_mobile', v_r.mobile_no,
        'new_belongs_to', v_r.mobile_belongs_to
      )
    );

    return jsonb_build_object('ok', true, 'req_type', 'mobile', 'status', 'approved', 'mobile', v_mob_res);
  end if;

  select * into v_w from public.workers where id = v_r.worker_id and gp_id = v_r.gp_id;
  if not found then
    raise exception 'NOT_FOUND' using errcode = '22023';
  end if;

  if coalesce(v_r.account_no, '') !~ '^[0-9]{6,20}$' then
    raise exception 'BAD_ACCOUNT_NO' using errcode = '22023';
  end if;
  if coalesce(v_r.ifsc, '') !~ '^[A-Z]{4}0[A-Z0-9]{6}$' then
    raise exception 'BAD_IFSC' using errcode = '22023';
  end if;

  v_others := private.worker_joint_others(v_w.gp_id, v_w.id, v_r.account_no, v_r.ifsc);
  if jsonb_array_length(v_others) > 0 then
    raise exception 'ACCOUNT_ALREADY_IN_USE'
      using errcode = '22023',
            hint = 'This account number is already used by another worker in this GP.';
  end if;

  select * into v_old from public.worker_accounts where worker_id = v_w.id;
  v_had_old := found and coalesce(btrim(v_old.account_no), '') <> '';

  v_has_photo := coalesce(btrim(v_r.photo_path), '') <> '';
  if v_has_photo then
    v_store_path := v_r.photo_path;
    v_store_size := greatest(coalesce(v_r.photo_size, 0), 0);
  else
    v_store_path := 'no-photo/' || v_r.gp_id::text || '/' || v_w.id::text || '/' || gen_random_uuid()::text;
    v_store_size := 0;
  end if;

  v_holder := coalesce(nullif(btrim(v_w.aadhaar_name), ''), v_w.applicant_name);

  insert into public.worker_accounts (worker_id, account_no, ifsc, bank_name, source, updated_at)
  values (v_w.id, v_r.account_no, v_r.ifsc, coalesce(v_r.bank_name, case when v_had_old then v_old.bank_name else null end), 'viewer_approved', now())
  on conflict (worker_id) do update
     set account_no = excluded.account_no,
         ifsc = excluded.ifsc,
         bank_name = coalesce(excluded.bank_name, public.worker_accounts.bank_name),
         source = 'viewer_approved',
         updated_at = now();

  update public.account_photos
     set status = 'replaced'
   where worker_id = v_w.id
     and gp_id = v_r.gp_id
     and status = 'new'
     and purged_at is null;

  insert into public.account_photos (
    gp_id, worker_id, list_id, path, size_bytes, uploaded_by,
    status, done_at, done_by, purged_at,
    account_no, ifsc, holder_name,
    prev_account, acc_written, portal_status, portal_note, portal_at
  )
  values (
    v_r.gp_id, v_w.id, null, v_store_path, v_store_size, v_r.requested_by,
    'done', now(), v_uid, case when v_has_photo then null else now() end,
    v_r.account_no, v_r.ifsc, v_holder,
    case when v_had_old then to_jsonb(v_old) else null end, true, null, null, null
  )
  returning id into v_photo_id;

  update public.viewer_update_requests
     set status = 'approved',
         return_reason = null,
         reviewed_by = v_uid,
         reviewed_at = now(),
         applied_photo_id = v_photo_id
   where id = v_r.id;

  insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
  values (
    v_uid, v_r.gp_id, 'viewer_request_approve_account', 'viewer_update_requests', v_r.id::text,
    jsonb_build_object(
      'worker_id', v_w.id,
      'job_card_no', v_w.job_card_no,
      'holder_name', v_holder,
      'old_account_no', case when v_had_old then v_old.account_no else null end,
      'old_ifsc', case when v_had_old then v_old.ifsc else null end,
      'new_account_no', v_r.account_no,
      'new_ifsc', v_r.ifsc,
      'new_bank_name', v_r.bank_name,
      'has_photo', v_has_photo,
      'photo_id', v_photo_id
    )
  );

  return jsonb_build_object('ok', true, 'req_type', 'account', 'status', 'approved', 'holder_name', v_holder, 'photo_id', v_photo_id, 'queued_for_kdesk', true);
end $$;
revoke all on function public.admin_viewer_request_approve(uuid) from public, anon;
grant execute on function public.admin_viewer_request_approve(uuid) to authenticated;

select private.schema_mark(295, 'Sync workers.aadhaar_name via K-Desk ABPS sync + use Aadhaar name as holder_name in Bank Queue');

commit;

notify pgrst, 'reload schema';
