-- =====================================================================
-- Gram Setu SQL v294 — Phase E: Admin Viewer Request List (Approve / Return)
--
-- Changes:
--   1. public.admin_viewer_requests_list(p_gp_id, p_status):
--      One unified list of Mobile & Account requests submitted by Viewers,
--      returning old (current) values alongside requested new values,
--      optional photo path, requester name, and pending_count.
--   2. public.admin_viewer_request_approve(p_id):
--      - Account request: validates account/IFSC, blocks duplicate/Joint
--        collisions, updates public.worker_accounts, inserts a status='done'
--        row into public.account_photos (so it enters the K-Desk Bank Queue
--        immediately; no-photo entries use 'no-photo/...' + purged_at=now()),
--        and logs audit_logs.
--      - Mobile request: calls private.jc_set_mobile_impl(..., 'admin', ...)
--        so it updates jc_register_members and enters the existing K-Desk
--        mobile push list (kdesk_jc_mobile_pending), and logs audit_logs.
--   3. public.admin_viewer_request_return(p_id, p_reason):
--      Marks request 'returned' with mandatory reason (no data changed)
--      and logs audit_logs.
--
-- Safe to run after v293. Safe to run again.
-- =====================================================================

begin;

-- ---------- 1) Admin list of Viewer update requests (Mobile + Account) ----------
create or replace function public.admin_viewer_requests_list(
  p_gp_id smallint,
  p_status text default 'pending'
)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  v_uid uuid := private.require_admin_gp(p_gp_id);
  v_st text := lower(btrim(coalesce(p_status, 'pending')));
begin
  if v_st not in ('pending', 'approved', 'returned', 'all') then
    v_st := 'pending';
  end if;

  return jsonb_build_object(
    'pending_count', (
      select count(*)
        from public.viewer_update_requests r
       where r.gp_id = p_gp_id and r.status = 'pending'
    ),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id,
        'req_type', r.req_type,
        'status', r.status,
        'return_reason', r.return_reason,
        'worker_id', r.worker_id,
        'member_id', r.member_id,
        'job_card_no', r.job_card_no,
        'applicant_name', r.applicant_name,
        'applicant_no', w.applicant_no,
        'village_no', w.village_no,
        -- Old (current) values
        'old_account_no', wa.account_no,
        'old_ifsc', wa.ifsc,
        'old_bank_name', wa.bank_name,
        'old_mobile_no', m.mobile_no,
        'old_mobile_belongs_to', m.mobile_belongs_to,
        -- Requested new values
        'account_no', r.account_no,
        'ifsc', r.ifsc,
        'bank_name', r.bank_name,
        'photo_path', r.photo_path,
        'photo_size', r.photo_size,
        'mobile_no', r.mobile_no,
        'mobile_belongs_to', r.mobile_belongs_to,
        -- Meta
        'requested_by', coalesce(nullif(p_req.full_name, ''), p_req.username, 'Viewer'),
        'requested_at', r.requested_at,
        'reviewed_by', coalesce(nullif(p_rev.full_name, ''), p_rev.username),
        'reviewed_at', r.reviewed_at
      ) order by r.requested_at desc)
      from (
        select *
          from public.viewer_update_requests
         where gp_id = p_gp_id
           and (v_st = 'all' or status = v_st)
         order by requested_at desc
         limit 200
      ) r
      left join public.workers w on w.id = r.worker_id
      left join public.worker_accounts wa on wa.worker_id = r.worker_id
      left join public.jc_register_members m on m.id = r.member_id
      left join public.profiles p_req on p_req.user_id = r.requested_by
      left join public.profiles p_rev on p_rev.user_id = r.reviewed_by
    ), '[]'::jsonb)
  );
end $$;
revoke all on function public.admin_viewer_requests_list(smallint, text) from public, anon;
grant execute on function public.admin_viewer_requests_list(smallint, text) to authenticated;

-- ---------- 2) Admin approve request (Account -> Bank Queue, Mobile -> K-Desk push list) ----------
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

  -- Account request approval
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

  -- Block duplicate / Joint collision on another worker in this GP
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

  -- 1) Update public.worker_accounts
  insert into public.worker_accounts (worker_id, account_no, ifsc, bank_name, source, updated_at)
  values (v_w.id, v_r.account_no, v_r.ifsc, coalesce(v_r.bank_name, case when v_had_old then v_old.bank_name else null end), 'viewer_approved', now())
  on conflict (worker_id) do update
     set account_no = excluded.account_no,
         ifsc = excluded.ifsc,
         bank_name = coalesce(excluded.bank_name, public.worker_accounts.bank_name),
         source = 'viewer_approved',
         updated_at = now();

  -- 2) Queue into K-Desk Bank Queue via public.account_photos (status='done')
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
    v_r.account_no, v_r.ifsc, v_w.applicant_name,
    case when v_had_old then to_jsonb(v_old) else null end, true, null, null, null
  )
  returning id into v_photo_id;

  -- 3) Mark request approved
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
      'old_account_no', case when v_had_old then v_old.account_no else null end,
      'old_ifsc', case when v_had_old then v_old.ifsc else null end,
      'new_account_no', v_r.account_no,
      'new_ifsc', v_r.ifsc,
      'new_bank_name', v_r.bank_name,
      'has_photo', v_has_photo,
      'photo_id', v_photo_id
    )
  );

  return jsonb_build_object('ok', true, 'req_type', 'account', 'status', 'approved', 'photo_id', v_photo_id, 'queued_for_kdesk', true);
end $$;
revoke all on function public.admin_viewer_request_approve(uuid) from public, anon;
grant execute on function public.admin_viewer_request_approve(uuid) to authenticated;

-- ---------- 3) Admin return request (with mandatory reason) ----------
create or replace function public.admin_viewer_request_return(p_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to ''
set statement_timeout to '30s'
as $$
declare
  v_r public.viewer_update_requests%rowtype;
  v_uid uuid;
  v_reason text := nullif(left(btrim(coalesce(p_reason, '')), 200), '');
begin
  select * into v_r from public.viewer_update_requests where id = p_id for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = '22023';
  end if;
  v_uid := private.require_admin_gp(v_r.gp_id);
  if v_r.status <> 'pending' then
    raise exception 'ALREADY_REVIEWED' using errcode = '22023';
  end if;
  if v_reason is null then
    raise exception 'NEED_REASON' using errcode = '22023', hint = 'Enter a reason for returning this request.';
  end if;

  update public.viewer_update_requests
     set status = 'returned',
         return_reason = v_reason,
         reviewed_by = v_uid,
         reviewed_at = now()
   where id = v_r.id;

  insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
  values (
    v_uid, v_r.gp_id, 'viewer_request_return', 'viewer_update_requests', v_r.id::text,
    jsonb_build_object('req_type', v_r.req_type, 'job_card_no', v_r.job_card_no, 'reason', v_reason)
  );

  return jsonb_build_object('ok', true, 'req_type', v_r.req_type, 'status', 'returned', 'reason', v_reason);
end $$;
revoke all on function public.admin_viewer_request_return(uuid, text) from public, anon;
grant execute on function public.admin_viewer_request_return(uuid, text) to authenticated;

select private.schema_mark(294, 'Phase E: Admin unified Viewer update requests list (Approve -> Bank Queue / K-Desk mobile, Return)');

commit;

notify pgrst, 'reload schema';
