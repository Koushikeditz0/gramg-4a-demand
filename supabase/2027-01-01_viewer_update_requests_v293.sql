-- =====================================================================
-- Gram Setu SQL v293 — Phase D: Viewer "Request update" (Account & Mobile)
--
-- Changes:
--   1. Creates public.viewer_update_requests (RLS enabled, no direct table
--      grants) with partial unique indexes allowing only ONE pending
--      request per worker (account) and per member (mobile).
--   2. Server-side enforcement: public.report_jc_set_mobile() now blocks
--      non-admin callers (Viewers must submit a request instead of direct
--      editing). Admin direct edits stay unchanged.
--   3. Extends private.photo_access() so active Viewers with GP access can
--      upload optional passbook photos ONLY into their own folder
--      ("<gp_id>/<auth.uid()>/<file>.jpg") and read only their own uploads.
--   4. Enhances public.report_jc_register_lookup() to include has_account
--      (boolean only), is_joint (boolean only), and latest request statuses
--      (Pending / Approved / Returned + reason) per member — NEVER exposing
--      any worker's account number or IFSC to Viewers.
--   5. Adds public.report_submit_update_request() for Viewers (and Admins
--      on report.html) to submit Mobile or Account (optional photo) update
--      requests. Nothing in worker_accounts or jc_register_members changes
--      until Admin approves (Phase E).
--
-- Safe to run after v292. Safe to run again.
-- =====================================================================

begin;

-- ---------- 1) Table: public.viewer_update_requests ----------
create table if not exists public.viewer_update_requests (
  id                uuid primary key default gen_random_uuid(),
  gp_id             smallint not null references public.gram_panchayats(id),
  req_type          text not null check (req_type in ('account', 'mobile')),
  worker_id         bigint references public.workers(id) on delete cascade,
  member_id         bigint references public.jc_register_members(id) on delete cascade,
  job_card_no       text not null,
  applicant_name    text not null,
  account_no        text,
  ifsc              text,
  bank_name         text,
  photo_path        text,
  photo_size        integer,
  mobile_no         text,
  mobile_belongs_to text,
  status            text not null default 'pending' check (status in ('pending', 'approved', 'returned')),
  return_reason     text,
  requested_by      uuid not null,
  requested_at      timestamptz not null default now(),
  reviewed_by       uuid,
  reviewed_at       timestamptz,
  applied_photo_id  uuid
);

create index if not exists viewer_update_requests_gp_status_idx
  on public.viewer_update_requests (gp_id, status, requested_at desc);

create unique index if not exists viewer_update_requests_pending_acc_idx
  on public.viewer_update_requests (gp_id, worker_id)
  where status = 'pending' and req_type = 'account' and worker_id is not null;

create unique index if not exists viewer_update_requests_pending_mob_idx
  on public.viewer_update_requests (gp_id, member_id)
  where status = 'pending' and req_type = 'mobile' and member_id is not null;

alter table public.viewer_update_requests enable row level security;
revoke all on public.viewer_update_requests from public, anon, authenticated;

-- ---------- 2) Extend private.photo_access() for Viewer optional photo uploads ----------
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
    if v_p.role = 'viewer' and (v_gp = any (private.report_gps())) then return true; end if;
    return false;
  end if;
  if v_p.role = 'super_admin' then return true; end if;
  if v_p.role = 'gp_admin' and v_p.gp_id = v_gp then return true; end if;
  if v_p.role = 'gp_user' and v_p.gp_id = v_gp and v_parts[2] = auth.uid()::text then return true; end if;
  if v_p.role = 'viewer' and (v_gp = any (private.report_gps())) and v_parts[2] = auth.uid()::text then return true; end if;
  return false;
end $$;
revoke all on function private.photo_access(text, text) from public, anon;
grant execute on function private.photo_access(text, text) to authenticated;

-- ---------- 3) Server-side lock: Viewers cannot directly edit mobiles ----------
create or replace function public.report_jc_set_mobile(
  p_member_id bigint,
  p_mobile text,
  p_apply_family boolean default false,
  p_belongs_to text default null
)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_gp smallint; v_uid uuid;
begin
  if not private.report_is_admin() then
    raise exception 'NOT_AUTHORIZED'
      using errcode = '42501',
            hint = 'Viewers cannot edit mobiles directly. Use Request update.';
  end if;
  select gp_id into v_gp from public.jc_register_members where id = p_member_id;
  if v_gp is null then raise exception 'NOT_FOUND' using errcode = '22023'; end if;
  v_uid := private.require_admin_gp(v_gp);
  return private.jc_set_mobile_impl(p_member_id, p_mobile, coalesce(p_apply_family, false), v_uid, 'admin', p_belongs_to);
end $$;
revoke all on function public.report_jc_set_mobile(bigint, text, boolean, text) from public, anon;
grant execute on function public.report_jc_set_mobile(bigint, text, boolean, text) to authenticated;

-- ---------- 4) Viewer lookup: add safe booleans + request statuses (NO account numbers!) ----------
create or replace function public.report_jc_register_lookup(p_gp smallint, p_q text)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare
  v_uid uuid := private.require_report_gp(p_gp);
  v_cards jsonb;
begin
  v_cards := private.jc_register_lookup_rows(p_gp, p_q);
  if v_cards is null or jsonb_array_length(v_cards) = 0 then
    return '[]'::jsonb;
  end if;

  return coalesce((
    select jsonb_agg(
      card || jsonb_build_object(
        'members', coalesce((
          select jsonb_agg(
            mem || jsonb_build_object(
              'worker_id', w.id,
              'has_account', case when w.id is null then null else (coalesce(btrim(wa.account_no), '') <> '') end,
              'is_joint', case when w.id is null or coalesce(btrim(wa.account_no), '') = '' then false
                               else (jsonb_array_length(private.worker_joint_others(p_gp, w.id, wa.account_no, wa.ifsc)) > 0) end,
              'req_mobile', (
                select jsonb_build_object(
                  'status', r.status,
                  'return_reason', r.return_reason,
                  'requested_at', r.requested_at,
                  'reviewed_at', r.reviewed_at
                )
                  from public.viewer_update_requests r
                 where r.gp_id = p_gp
                   and r.req_type = 'mobile'
                   and r.member_id = (mem->>'id')::bigint
                 order by r.requested_at desc
                 limit 1
              ),
              'req_account', case when w.id is null then null else (
                select jsonb_build_object(
                  'status', r.status,
                  'return_reason', r.return_reason,
                  'requested_at', r.requested_at,
                  'reviewed_at', r.reviewed_at
                )
                  from public.viewer_update_requests r
                 where r.gp_id = p_gp
                   and r.req_type = 'account'
                   and r.worker_id = w.id
                 order by r.requested_at desc
                 limit 1
              ) end
            )
          )
          from jsonb_array_elements(coalesce(card->'members', '[]'::jsonb)) as mem
          left join lateral (
            select wk.id
              from public.workers wk
             where wk.gp_id = p_gp
               and private.jc_base_key(wk.job_card_no) = private.jc_base_key(card->>'job_card_no')
               and regexp_replace(upper(wk.applicant_name), '[^A-Z]', '', 'g')
                   = regexp_replace(upper(coalesce(mem->>'name', '')), '[^A-Z]', '', 'g')
             order by wk.active desc, wk.applicant_no asc, wk.id asc
             limit 1
          ) w on true
          left join public.worker_accounts wa on wa.worker_id = w.id
        ), '[]'::jsonb)
      )
    )
    from jsonb_array_elements(v_cards) as card
  ), '[]'::jsonb);
end $$;
revoke all on function public.report_jc_register_lookup(smallint, text) from public, anon;
grant execute on function public.report_jc_register_lookup(smallint, text) to authenticated;

-- ---------- 5) Viewer RPC: submit update request (Mobile or Account, photo optional) ----------
create or replace function public.report_submit_update_request(
  p_gp smallint,
  p_req_type text,
  p_member_id bigint,
  p_mobile text default null,
  p_belongs_to text default null,
  p_account_no text default null,
  p_ifsc text default null,
  p_bank_name text default null,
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
  v_uid uuid := private.require_report_gp(p_gp);
  v_type text := lower(btrim(coalesce(p_req_type, '')));
  v_m public.jc_register_members%rowtype;
  v_w public.workers%rowtype;
  v_mob text;
  v_rel text;
  v_acc text;
  v_ifsc text;
  v_bank text;
  v_photo_path text := nullif(btrim(coalesce(p_photo_path, '')), '');
  v_photo_size integer := null;
  v_req_id uuid;
begin
  if v_type not in ('account', 'mobile') then
    raise exception 'BAD_INPUT' using errcode = '22023';
  end if;

  select * into v_m
    from public.jc_register_members
   where id = p_member_id and gp_id = p_gp;
  if not found then
    raise exception 'NOT_FOUND' using errcode = '22023';
  end if;
  if v_m.is_deleted then
    raise exception 'MEMBER_DELETED' using errcode = '22023';
  end if;

  -- Match worker row if present (mandatory for account requests)
  select * into v_w
    from public.workers wk
   where wk.gp_id = p_gp
     and private.jc_base_key(wk.job_card_no) = private.jc_base_key(v_m.jc_key)
     and regexp_replace(upper(wk.applicant_name), '[^A-Z]', '', 'g')
         = regexp_replace(upper(v_m.member_name), '[^A-Z]', '', 'g')
   order by wk.active desc, wk.applicant_no asc, wk.id asc
   limit 1;

  if v_type = 'mobile' then
    v_mob := private.jc_clean_mobile(p_mobile);
    if v_mob is null then
      raise exception 'INVALID_MOBILE' using errcode = '22023';
    end if;
    v_rel := private.jc_clean_relation(p_belongs_to);
    if p_belongs_to is not null and btrim(p_belongs_to) <> '' and v_rel is null then
      raise exception 'INVALID_RELATION' using errcode = '22023';
    end if;

    if exists (
      select 1 from public.viewer_update_requests r
       where r.gp_id = p_gp and r.req_type = 'mobile' and r.member_id = v_m.id and r.status = 'pending'
    ) then
      raise exception 'ALREADY_PENDING'
        using errcode = '23505',
              hint = 'A mobile update request is already pending for this member.';
    end if;

    insert into public.viewer_update_requests (
      gp_id, req_type, worker_id, member_id, job_card_no, applicant_name,
      mobile_no, mobile_belongs_to, status, requested_by
    )
    values (
      p_gp, 'mobile', v_w.id, v_m.id, v_m.job_card_no, v_m.member_name,
      v_mob, v_rel, 'pending', v_uid
    )
    returning id into v_req_id;

    insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
    values (
      v_uid, p_gp, 'viewer_request_mobile', 'viewer_update_requests', v_req_id::text,
      jsonb_build_object('member_id', v_m.id, 'worker_id', v_w.id, 'job_card_no', v_m.job_card_no, 'belongs_to', v_rel)
    );

    return jsonb_build_object('ok', true, 'id', v_req_id, 'req_type', 'mobile', 'status', 'pending');
  end if;

  -- Account request
  if v_w.id is null then
    raise exception 'WORKER_NOT_SYNCED'
      using errcode = '22023',
            hint = 'This member is not synced in the workers list yet.';
  end if;

  v_acc := regexp_replace(coalesce(p_account_no, ''), '\s+', '', 'g');
  v_ifsc := upper(regexp_replace(coalesce(p_ifsc, ''), '\s+', '', 'g'));
  v_bank := nullif(left(btrim(coalesce(p_bank_name, '')), 120), '');

  if v_acc !~ '^[0-9]{6,20}$' then
    raise exception 'BAD_ACCOUNT_NO' using errcode = '22023';
  end if;
  if v_ifsc !~ '^[A-Z]{4}0[A-Z0-9]{6}$' then
    raise exception 'BAD_IFSC' using errcode = '22023';
  end if;

  if v_photo_path is not null then
    if split_part(v_photo_path, '/', 1) <> p_gp::text
       or split_part(v_photo_path, '/', 2) <> v_uid::text
       or split_part(v_photo_path, '/', 3) !~ '^[A-Za-z0-9_-]{1,80}\.jpg$'
       or (split_part(v_photo_path, '/', 3) !~ '^r2' and
           not exists (select 1 from storage.objects o where o.bucket_id = 'account-copies' and o.name = v_photo_path)) then
      raise exception 'PHOTO_NOT_FOUND' using errcode = '22023';
    end if;
    v_photo_size := greatest(coalesce(p_photo_size, 0), 0);
  end if;

  if exists (
    select 1 from public.viewer_update_requests r
     where r.gp_id = p_gp and r.req_type = 'account' and r.worker_id = v_w.id and r.status = 'pending'
  ) then
    raise exception 'ALREADY_PENDING'
      using errcode = '23505',
            hint = 'An account update request is already pending for this worker.';
  end if;

  insert into public.viewer_update_requests (
    gp_id, req_type, worker_id, member_id, job_card_no, applicant_name,
    account_no, ifsc, bank_name, photo_path, photo_size, status, requested_by
  )
  values (
    p_gp, 'account', v_w.id, v_m.id, v_m.job_card_no, v_m.member_name,
    v_acc, v_ifsc, v_bank, v_photo_path, v_photo_size, 'pending', v_uid
  )
  returning id into v_req_id;

  insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
  values (
    v_uid, p_gp, 'viewer_request_account', 'viewer_update_requests', v_req_id::text,
    jsonb_build_object(
      'member_id', v_m.id, 'worker_id', v_w.id, 'job_card_no', v_m.job_card_no,
      'ifsc', v_ifsc, 'has_photo', v_photo_path is not null
    )
  );

  return jsonb_build_object('ok', true, 'id', v_req_id, 'req_type', 'account', 'status', 'pending');
end $$;
revoke all on function public.report_submit_update_request(smallint, text, bigint, text, text, text, text, text, text, integer) from public, anon;
grant execute on function public.report_submit_update_request(smallint, text, bigint, text, text, text, text, text, text, integer) to authenticated;

select private.schema_mark(293, 'Phase D: Viewer Request update (Mobile & Account with optional photo) + lock direct mobile edit');

commit;

notify pgrst, 'reload schema';
