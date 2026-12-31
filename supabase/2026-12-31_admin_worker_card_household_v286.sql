-- =====================================================================
-- Gram Setu SQL v286 — admin_worker_card: full household status
-- Adds ekyc, abps, aadhaar_name (name only), keep_active, inactive_reason
-- to each member in the 'household' array so the unified Job Card drawer
-- shows every member's status + Aadhaar mismatch inline.
-- Safe to run after v285. Safe to run again.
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
       'created_at', w.created_at, 'updated_at', w.updated_at),
    'account', (select jsonb_build_object('account_no', a.account_no, 'ifsc', a.ifsc, 'bank', a.bank_name, 'source', a.source, 'updated_at', a.updated_at)
                  from public.worker_accounts a where a.worker_id = w.id),
    'household', coalesce((select jsonb_agg(jsonb_build_object(
                    'id', x.id, 'applicant_no', x.applicant_no, 'name', x.applicant_name,
                    'aadhaar_name', x.aadhaar_name,
                    'active', x.active, 'inactive_reason', x.inactive_reason, 'keep_active', x.keep_active,
                    'ekyc', x.ekyc, 'abps', x.abps) order by x.applicant_no)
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

select private.schema_mark(286, 'admin_worker_card returns ekyc/abps/aadhaar_name for all household members');

notify pgrst, 'reload schema';
