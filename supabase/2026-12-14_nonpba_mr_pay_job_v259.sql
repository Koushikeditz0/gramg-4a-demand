-- =====================================================================
-- v259 (2026-12-14) · Non-PBA "MR fill pending" → K-Desk Payment only job
--   Koushik: for normal (non-PBA) works the NS fills the e-MB from the e-MB login. After that the
--   portal page "MR Filling – Payment only" (msrpayment.aspx) comes already filled (MB No, Page No,
--   attendance, wage, amount, all read-only); only Save is needed. Before the e-MB it is blank / 0.
--   Admin → 💸 Pipeline → MR fill pending → "Send to K-Desk (Payment only)" calls admin_mr_fill_job:
--   it puts every non-PBA MR in stage fill_pending (and fill_today unless p_skip_today) into one
--   iay_jobs row, kind 'pay', items { work_code, mr, end, pre: true } with NO MB / Page.
--   K-Desk (v2.13.0+) sees pre = true and uses the page's own values (types nothing, checks, Saves;
--   skips any MR whose page is not filled). Results come back by kdesk_iay_report (unchanged) and the
--   amount by kdesk_mr_pay (v251, unchanged).
--   Left out: MRs already in a queued/running K-Desk pay job, and MRs K-Desk already saved
--   (pipeline_mr_pay) that the Pi MR report has not caught up with yet.
-- Supabase dashboard → SQL Editor → paste all → Run. Safe to run twice.
-- =====================================================================
begin;

create or replace function public.admin_mr_fill_job(p_gp_id smallint, p_skip_today boolean default false, p_title text default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_uid uuid := private.require_admin_gp(p_gp_id);
  v_t date := private.iay_today();
  v_prefix text; v_items jsonb; v_busy int := 0; v_saved int := 0; v_id bigint;
begin
  select g.jc_prefix into v_prefix from public.gram_panchayats g where g.id = p_gp_id;
  if v_prefix is null then raise exception 'NOT_FOUND'; end if;

  with c as (
    select m.work_code, m.mr_no, m.date_to,
           exists (select 1 from public.iay_jobs j, jsonb_array_elements(j.items) i
                    where j.jc_prefix = v_prefix and j.kind = 'pay' and j.status in ('queued', 'running')
                      and upper(i->>'work_code') = upper(m.work_code) and ltrim(i->>'mr', '0') = ltrim(m.mr_no, '0')) as busy,
           exists (select 1 from public.pipeline_mr_pay y
                    where y.gp_id = p_gp_id and upper(y.work_code) = upper(m.work_code) and ltrim(y.mr_no, '0') = ltrim(m.mr_no, '0')) as saved
      from public.pipeline_mrs m
     where m.gp_id = p_gp_id
       and m.work_code !~* '/IAY/'
       and private.mr_stage(m, v_t) in ('fill_pending', 'fill_today')
       and not (p_skip_today and m.date_to = v_t)
  )
  select coalesce(jsonb_agg(jsonb_build_object('work_code', upper(work_code), 'mr', ltrim(mr_no, '0'),
                                               'end', to_char(date_to, 'DD/MM/YYYY'), 'pre', true)
                            order by date_to, work_code, mr_no) filter (where not busy and not saved), '[]'::jsonb),
         count(*) filter (where busy), count(*) filter (where saved and not busy)
    into v_items, v_busy, v_saved
    from c;

  if jsonb_array_length(v_items) = 0 then
    return jsonb_build_object('job_id', null, 'total', 0, 'busy', v_busy, 'saved', v_saved);
  end if;
  insert into public.iay_jobs (jc_prefix, kind, title, items, total, created_by)
  values (v_prefix, 'pay', left(coalesce(nullif(trim(p_title), ''), 'Non-PBA MR fill · ' || to_char(v_t, 'DD/MM')), 150),
          v_items, jsonb_array_length(v_items), v_uid)
  returning id into v_id;
  insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
  values (v_uid, p_gp_id, 'mr_fill_job_create', 'iay_jobs', v_id::text,
          jsonb_build_object('kind', 'pay', 'source', 'nonpba_fill', 'total', jsonb_array_length(v_items), 'busy', v_busy, 'saved', v_saved));
  return jsonb_build_object('job_id', v_id, 'total', jsonb_array_length(v_items), 'busy', v_busy, 'saved', v_saved);
end $$;

revoke all on function public.admin_mr_fill_job(smallint, boolean, text) from public, anon;
grant execute on function public.admin_mr_fill_job(smallint, boolean, text) to authenticated;

select private.schema_mark(259, 'Non-PBA MR fill pending → K-Desk Payment only job (pre-filled pages)');

commit;

notify pgrst, 'reload schema';
