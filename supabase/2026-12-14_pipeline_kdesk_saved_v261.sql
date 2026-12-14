-- v261 (2026-12-14): Admin 💸 Pipeline / Today count an MR as filled as soon as K-Desk saved it.
-- Koushik filled MRs with K-Desk Payment only (Gram Setu job), but Pipeline still showed "MR fill pending":
-- pipeline_mrs only changes when the Raspberry Pi reads the portal's MR report (mr_report_sync), so until the
-- next Pi run the saved MRs stayed "Not filled".
-- Now: an MR in stage fill_pending / fill_today that has a "done" result in a K-Desk Payment only job
-- (iay_jobs kind 'pay', last 60 days, same GP) counts as filled → 'wl_pending', with 'kd': true
-- ("Saved by K-Desk, waiting for the next portal report"). The next Pi sync confirms it from the portal.
-- Only admin_pipeline_mrs changes (rows + counts); otherwise the same as v260. Safe to re-run.
CREATE OR REPLACE FUNCTION public.admin_pipeline_mrs(p_gp_id smallint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_uid uuid := private.require_admin_gp(p_gp_id); v_t date := private.iay_today(); v_s public.pipeline_mr_syncs%rowtype;
        v_prefix text; v_kd text[];
begin
  select * into v_s from public.pipeline_mr_syncs where gp_id = p_gp_id;
  if not found then return null; end if;
  select g.jc_prefix into v_prefix from public.gram_panchayats g where g.id = p_gp_id;
  -- v261: "WORK CODE|MR" that K-Desk Payment only saved (job results), upper-case, MR without leading zeros
  select coalesce(array_agg(distinct upper(split_part(e.k, '|', 1)) || '|' || ltrim(split_part(e.k, '|', 2), '0')), '{}')
    into v_kd
    from public.iay_jobs j, jsonb_each(j.results) e(k, v)
   where j.jc_prefix = v_prefix and j.kind = 'pay' and j.created_at > now() - interval '60 days' and e.v->>'s' = 'done';
  return jsonb_build_object(
    'at', v_s.at, 'source', v_s.source, 'n', v_s.n, 'today', v_t,
    -- MRs still to move (everything except running / zero / wage list done); v251: + pd, amt from K-Desk Payment only
    'rows', coalesce((select jsonb_agg(jsonb_build_object('code', x.work_code, 'name', left(x.work_name, 90), 'mr', x.mr_no,
                 'from', x.date_from, 'to', x.date_to, 's', x.s, 'tot', x.total, 'meas', x.meas_date,
                 'pd', x.persondays, 'amt', x.amount, 'kd', x.kd) order by x.date_to, x.work_code)
               from (select m.*, y.persondays, y.amount, k.kd,
                            case when k.kd then 'wl_pending' else k.s0 end as s
                       from public.pipeline_mrs m
                       cross join lateral (select private.mr_stage(m, v_t) as s0) s0
                       cross join lateral (select s0.s0,
                                                  s0.s0 in ('fill_pending', 'fill_today')
                                                  and (upper(m.work_code) || '|' || ltrim(m.mr_no, '0')) = any (v_kd) as kd) k
                       left join public.pipeline_mr_pay y on y.gp_id = m.gp_id and y.work_code = m.work_code
                                                         and y.mr_no = case when m.mr_no ~ '^[0-9]{1,12}$' then m.mr_no::bigint::text else m.mr_no end
                      where m.gp_id = p_gp_id and k.s0 in ('fill_today', 'fill_pending', 'emb', 'verify', 'wl_pending')) x), '[]'::jsonb),
    'counts', coalesce((select jsonb_object_agg(s, jsonb_build_object('all', n_all, 'pba', n_pba))
               from (select case when z.s0 in ('fill_pending', 'fill_today') and (upper(m.work_code) || '|' || ltrim(m.mr_no, '0')) = any (v_kd)
                                 then 'wl_pending' else z.s0 end s,
                            count(*) n_all, count(*) filter (where m.work_code ~* '/IAY/') n_pba
                       from public.pipeline_mrs m cross join lateral (select private.mr_stage(m, v_t) as s0) z
                      where m.gp_id = p_gp_id group by 1) c), '{}'::jsonb),
    'kd_saved', coalesce(array_length(v_kd, 1), 0),
    -- v221: work code (+ name) of each wage list on the Send-for-payment list, from the MRs that carry its WL number
    'wl_code', coalesce((select jsonb_object_agg(w.wl, jsonb_build_object('code', w.code, 'name', w.name))
               from (select distinct on (upper(trim(m.wl_no))) upper(trim(m.wl_no)) wl, m.work_code code, left(m.work_name, 90) name
                       from public.pipeline_mrs m
                      where m.gp_id = p_gp_id and m.wl_no ~* '^\s*\d+WL\d+\s*$'
                        and upper(trim(m.wl_no)) in (select upper(i->>'wl') from public.pipeline_snaps s, jsonb_array_elements(s.items) i
                                                      where s.gp_id = p_gp_id and s.kind = 'send_pay')
                      order by upper(trim(m.wl_no)), m.work_code) w), '{}'::jsonb));
end $function$;

revoke all on function public.admin_pipeline_mrs(smallint) from public, anon;
grant execute on function public.admin_pipeline_mrs(smallint) to authenticated;

select private.schema_mark(261, 'Pipeline: MR saved by K-Desk Payment only counts as filled before the next Pi report');
