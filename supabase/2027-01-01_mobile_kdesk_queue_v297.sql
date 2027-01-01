-- =====================================================================
-- Gram Setu SQL v297 — Mobile Waiting for K-Desk queue + Family fallback
--
-- Changes:
--   1. Updates public.admin_viewer_request_approve(p_id):
--      When approving a Mobile request, after updating the requested member,
--      automatically fills any OTHER active member on the same Job Card
--      whose mobile_no is currently blank (never overwrites members who
--      already have their own individual mobile number), queueing them for
--      K-Desk Mobile Push.
--   2. Adds public.admin_kdesk_mobile_queue(p_gp_id):
--      Admin-only list of approved / admin-edited mobile numbers waiting
--      for K-Desk to push to the portal (UpdAppMobileNo.aspx).
--   3. Adds public.admin_kdesk_mobile_mark_done(p_gp_id, p_ids):
--      Allows Admin to take already-updated rows off the K-Desk mobile queue
--      (audit logged).
--
-- Safe to run after v296. Safe to run again.
-- =====================================================================

begin;

-- ---------- 1) admin_viewer_request_approve: + family blank-member mobile fill ----------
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
  v_jc_key text;
  v_fam_filled integer := 0;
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
    select m.mobile_no, m.mobile_belongs_to, m.jc_key
      into v_old_mob, v_old_rel, v_jc_key
      from public.jc_register_members m
     where m.id = v_r.member_id and m.gp_id = v_r.gp_id;
    if not found then
      raise exception 'NOT_FOUND' using errcode = '22023';
    end if;

    v_mob_res := private.jc_set_mobile_impl(
      v_r.member_id, v_r.mobile_no, false, v_uid, 'admin', v_r.mobile_belongs_to
    );

    -- Family rule: fill other active members on the SAME Job Card whose mobile is still blank
    -- (never overwrite any member who already has their own individual mobile number).
    update public.jc_register_members
       set mobile_no = v_r.mobile_no,
           mobile_belongs_to = case when v_r.mobile_belongs_to = 'Self' then 'Relative' else v_r.mobile_belongs_to end,
           mobile_src = 'admin',
           mobile_updated_by = v_uid,
           mobile_updated_at = now(),
           mobile_pushed_at = null
     where gp_id = v_r.gp_id
       and jc_key = v_jc_key
       and id <> v_r.member_id
       and not is_deleted
       and (mobile_no is null or btrim(mobile_no) = '');
    get diagnostics v_fam_filled = row_count;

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
        'new_belongs_to', v_r.mobile_belongs_to,
        'family_blank_filled', v_fam_filled
      )
    );

    return jsonb_build_object(
      'ok', true, 'req_type', 'mobile', 'status', 'approved',
      'mobile', v_mob_res, 'family_blank_filled', v_fam_filled
    );
  end if;

  -- Account request approval (unchanged from v295)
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

-- ---------- 2) Admin K-Desk Mobile Push Queue ----------
create or replace function public.admin_kdesk_mobile_queue(p_gp_id smallint)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  v_uid uuid := private.require_admin_gp(p_gp_id);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', m.id,
      'job_card_no', m.job_card_no,
      'name', m.member_name,
      'mobile_no', m.mobile_no,
      'belongs_to', m.mobile_belongs_to,
      'src', m.mobile_src,
      'updated_at', m.mobile_updated_at
    ) order by m.job_card_no, m.id)
    from public.jc_register_members m
   where m.gp_id = p_gp_id
     and not m.is_deleted
     and m.mobile_no is not null
     and btrim(m.mobile_no) <> ''
     and m.mobile_src in ('admin', 'viewer')
     and (m.mobile_pushed_at is null or m.mobile_pushed_at < m.mobile_updated_at)
  ), '[]'::jsonb);
end $$;
revoke all on function public.admin_kdesk_mobile_queue(smallint) from public, anon;
grant execute on function public.admin_kdesk_mobile_queue(smallint) to authenticated;

-- ---------- 3) Admin mark mobile queue rows done (remove from K-Desk queue) ----------
create or replace function public.admin_kdesk_mobile_mark_done(p_gp_id smallint, p_ids bigint[])
returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid uuid := private.require_admin_gp(p_gp_id);
  v_n integer := 0;
begin
  if coalesce(array_length(p_ids, 1), 0) = 0 or array_length(p_ids, 1) > 1000 then
    raise exception 'BAD_INPUT' using errcode = '22023';
  end if;
  update public.jc_register_members
     set mobile_pushed_at = now()
   where gp_id = p_gp_id
     and id = any(p_ids)
     and (mobile_pushed_at is null or mobile_pushed_at < mobile_updated_at);
  get diagnostics v_n = row_count;
  if v_n > 0 then
    insert into public.audit_logs (actor_id, gp_id, action, entity, details)
    values (v_uid, p_gp_id, 'mobile_queue_mark_done', 'jc_register_members', jsonb_build_object('rows', v_n));
  end if;
  return v_n;
end $$;
revoke all on function public.admin_kdesk_mobile_mark_done(smallint, bigint[]) from public, anon;
grant execute on function public.admin_kdesk_mobile_mark_done(smallint, bigint[]) to authenticated;

select private.schema_mark(297, 'Mobile Waiting for K-Desk queue + family blank-member mobile fill on approval');

commit;

notify pgrst, 'reload schema';
