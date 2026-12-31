-- =====================================================================
-- Gram Setu SQL v287 — Unified Job Card Drawer: all 5 status flags
--  1. admin_worker_card adds has_account, photo_returned, active_mark
--     to both 'worker' and every entry in 'household'.
--  2. private.jc_register_lookup_rows adds mobile_pending_push so
--     Gram Setu-edited mobiles not yet pushed to MIS show a subtle badge.
-- Safe to run after v286. Safe to run again.
-- =====================================================================

CREATE OR REPLACE FUNCTION public.admin_worker_card(p_gp_id smallint, p_worker_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.require_admin_gp(p_gp_id);
  w public.workers;
begin
  select * into w from public.workers where id = p_worker_id and gp_id = p_gp_id;
  if not found then raise exception 'NOT_FOUND' using errcode = '22023'; end if;
  return jsonb_build_object(
    'worker', jsonb_build_object('id', w.id, 'job_card_no', w.job_card_no, 'applicant_no', w.applicant_no, 'name', w.applicant_name,
       'aadhaar_name', w.aadhaar_name,
       'village_no', w.village_no, 'village', (select local_name from public.village_names where gp_id = w.gp_id and village_no = w.village_no),
       'ekyc', w.ekyc, 'abps', w.abps, 'aadhaar_seeded', w.aadhaar_seeded, 'eligible', w.eligible,
       'active', w.active, 'inactive_reason', w.inactive_reason, 'inactive_at', w.inactive_at, 'keep_active', w.keep_active,
       'has_account', exists (select 1 from public.worker_accounts a where a.worker_id = w.id and coalesce(btrim(a.account_no), '') <> ''),
       'photo_returned', coalesce((select ph.status = 'returned' from public.account_photos ph where ph.worker_id = w.id order by ph.uploaded_at desc limit 1), false),
       'active_mark', (select m.reason from public.worker_marks m where m.worker_id = w.id and m.status in ('pending', 'open', 'approved') order by m.marked_at desc limit 1),
       'created_at', w.created_at, 'updated_at', w.updated_at),
    'account', (select jsonb_build_object('account_no', a.account_no, 'ifsc', a.ifsc, 'bank', a.bank_name, 'source', a.source, 'updated_at', a.updated_at)
                  from public.worker_accounts a where a.worker_id = w.id),
    'household', coalesce((select jsonb_agg(jsonb_build_object(
                    'id', x.id, 'applicant_no', x.applicant_no, 'name', x.applicant_name,
                    'aadhaar_name', x.aadhaar_name,
                    'active', x.active, 'inactive_reason', x.inactive_reason, 'keep_active', x.keep_active,
                    'ekyc', x.ekyc, 'abps', x.abps,
                    'has_account', exists (select 1 from public.worker_accounts a where a.worker_id = x.id and coalesce(btrim(a.account_no), '') <> ''),
                    'photo_returned', coalesce((select ph.status = 'returned' from public.account_photos ph where ph.worker_id = x.id order by ph.uploaded_at desc limit 1), false),
                    'active_mark', (select m.reason from public.worker_marks m where m.worker_id = x.id and m.status in ('pending', 'open', 'approved') order by m.marked_at desc limit 1))
                    order by x.applicant_no)
                  from public.workers x where x.gp_id = w.gp_id and x.job_card_no = w.job_card_no and x.id <> w.id), '[]'::jsonb),
    'marks', coalesce((select jsonb_agg(jsonb_build_object('reason', m.reason, 'status', m.status, 'note', m.note, 'admin_note', m.admin_note, 'at', m.marked_at) order by m.marked_at desc)
                  from public.worker_marks m where m.worker_id = w.id), '[]'::jsonb),
    'photos', coalesce((select jsonb_agg(jsonb_build_object('status', ph.status, 'at', ph.uploaded_at, 'done_at', ph.done_at, 'reason', ph.return_reason) order by ph.uploaded_at desc)
                  from (select * from public.account_photos where worker_id = w.id order by uploaded_at desc limit 5) ph), '[]'::jsonb),
    'lists', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'work_name', l.work_name, 'work_code', coalesce(r.work_code, l.work_code),
                    'state', l.submit_state, 'list_status', l.status, 'from_date', l.from_date, 'work_days', l.work_days,
                    'username', p.username, 'in_list', i.active,
                    'demand', r.demand_status, 'demand_at', r.demand_at, 'alloc', r.alloc_status, 'alloc_at', r.alloc_at) order by l.updated_at desc)
                  from public.demand_list_items i
                  join public.demand_lists l on l.id = i.list_id
                  left join public.profiles p on p.user_id = l.owner_id
                  left join public.list_item_results r on r.list_id = i.list_id and r.worker_id = i.worker_id
                 where i.worker_id = w.id and l.deleted_at is null), '[]'::jsonb),
    'pba', coalesce((select jsonb_agg(jsonb_build_object('work_code', iw.work_code, 'ben', iw.ben_name, 'status', iw.work_status,
                    'wl_no', iw.wl_no, 'mrs', (select count(*) from public.iay_mrs m where m.work_code = iw.work_code)))
                  from public.iay_works iw where iw.jcn = w.job_card_no), '[]'::jsonb)
  );
end $function$;

create or replace function private.jc_register_lookup_rows(p_gp smallint, p_q text)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_q text := btrim(coalesce(p_q, '')); v_mob text; v_keys text[];
begin
  if char_length(v_q) < 2 then return '[]'::jsonb; end if;
  v_mob := private.jc_clean_mobile(v_q);
  select array_agg(k) into v_keys from (
    select distinct jc_key as k
      from (
        select c.jc_key from public.jc_register_cards c
         where c.gp_id = p_gp and (c.jc_key ilike '%' || upper(v_q) || '%' or coalesce(c.head_name, '') ilike '%' || v_q || '%')
        union
        select m.jc_key from public.jc_register_members m
         where m.gp_id = p_gp and (
           m.name_norm ilike '%' || lower(v_q) || '%'
           or (v_mob is not null and m.mobile_no = v_mob)
         )
      ) u
    order by jc_key
    limit 20
  ) s;
  if v_keys is null or array_length(v_keys, 1) is null then return '[]'::jsonb; end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'job_card_no', c.job_card_no,
      'head_name', c.head_name,
      'caste', c.caste,
      'issue_date', c.issue_date,
      'verified_date', c.verified_date,
      'is_deleted', c.is_deleted,
      'deleted_date', c.deleted_date,
      'last_seen_at', c.last_seen_at,
      'members', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', m.id,
          'name', m.member_name,
          'father_name', m.father_name,
          'gender', m.gender,
          'age', m.age,
          'applied_date', m.applied_date,
          'issue_date', m.issue_date,
          'is_deleted', m.is_deleted,
          'deleted_date', m.deleted_date,
          'deleted_reason', m.deleted_reason,
          'disabled', m.disabled,
          'minority', m.minority,
          'mobile_no', m.mobile_no,
          'mobile_belongs_to', m.mobile_belongs_to,
          'mobile_src', m.mobile_src,
          'mobile_pending_push', (
            m.mobile_no is not null
            and m.mobile_src in ('admin', 'viewer')
            and (m.mobile_pushed_at is null or m.mobile_updated_at > m.mobile_pushed_at)
          ),
          'details_pending', m.details_pending,
          'entry_kind', case when m.entry_kind = 'baseline' then null else m.entry_kind end
        ) order by m.is_deleted asc, m.id asc)
        from public.jc_register_members m
        where m.gp_id = c.gp_id and m.jc_key = c.jc_key
      ), '[]'::jsonb)
    ) order by c.jc_key)
    from public.jc_register_cards c
    where c.gp_id = p_gp and c.jc_key = any(v_keys)
  ), '[]'::jsonb);
end $$;

select private.schema_mark(287, 'Unified Job Card drawer: has_account, photo_returned, active_mark, mobile_pending_push');

notify pgrst, 'reload schema';
