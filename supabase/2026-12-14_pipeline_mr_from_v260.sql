-- v260: Admin 💸 Pipeline MR tables show the MR period (from – to), not only the end date.
-- pipeline_mrs.date_from was already stored by mr_report_sync (v220); admin_pipeline_mrs now returns it as 'from'.
-- Same as v251 otherwise. Safe to re-run.
CREATE OR REPLACE FUNCTION public.admin_pipeline_mrs(p_gp_id smallint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_uid uuid := private.require_admin_gp(p_gp_id); v_t date := private.iay_today(); v_s public.pipeline_mr_syncs%rowtype;
begin
  select * into v_s from public.pipeline_mr_syncs where gp_id = p_gp_id;
  if not found then return null; end if;
  return jsonb_build_object(
    'at', v_s.at, 'source', v_s.source, 'n', v_s.n, 'today', v_t,
    -- MRs still to move (everything except running / zero / wage list done); v251: + pd, amt from K-Desk Payment only
    'rows', coalesce((select jsonb_agg(jsonb_build_object('code', m.work_code, 'name', left(m.work_name, 90), 'mr', m.mr_no,
                 'from', m.date_from, 'to', m.date_to, 's', private.mr_stage(m, v_t), 'tot', m.total, 'meas', m.meas_date,
                 'pd', y.persondays, 'amt', y.amount) order by m.date_to, m.work_code)
               from public.pipeline_mrs m
               left join public.pipeline_mr_pay y on y.gp_id = m.gp_id and y.work_code = m.work_code
                                                 and y.mr_no = case when m.mr_no ~ '^[0-9]{1,12}$' then m.mr_no::bigint::text else m.mr_no end
              where m.gp_id = p_gp_id and private.mr_stage(m, v_t) in ('fill_today', 'fill_pending', 'emb', 'verify', 'wl_pending')), '[]'::jsonb),
    'counts', coalesce((select jsonb_object_agg(s, jsonb_build_object('all', n_all, 'pba', n_pba))
               from (select private.mr_stage(m, v_t) s, count(*) n_all, count(*) filter (where m.work_code ~* '/IAY/') n_pba
                       from public.pipeline_mrs m where m.gp_id = p_gp_id group by 1) c), '{}'::jsonb),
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

select private.schema_mark(260, 'Pipeline MR period (from date) in admin_pipeline_mrs');
