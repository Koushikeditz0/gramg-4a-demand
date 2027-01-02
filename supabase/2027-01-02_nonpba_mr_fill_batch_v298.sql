-- =====================================================================
-- v298 (2027-01-02) · Non-PBA MR fill K-Desk job batch size
--   Drops public.admin_mr_fill_job(smallint, boolean, text) and recreates
--   it with an optional p_limit integer default null (null = all rows).
--   Applies p_limit only AFTER excluding busy and saved rows, ordered by
--   oldest date_to first. Also returns "remaining" (eligible MRs not put
--   in this job). Audit log records the limit.
-- Supabase dashboard → SQL Editor → paste all → Run. Safe to run twice.
-- =====================================================================
begin;

drop function if exists public.admin_mr_fill_job(smallint, boolean, text);

create or replace function public.admin_mr_fill_job(
  p_gp_id smallint,
  p_skip_today boolean default false,
  p_title text default null,
  p_limit int default null
)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_uid uuid := private.require_admin_gp(p_gp_id);
  v_t date := private.iay_today();
  v_prefix text;
  v_items jsonb := '[]'::jsonb;
  v_busy int := 0;
  v_saved int := 0;
  v_eligible int := 0;
  v_remaining int := 0;
  v_id bigint;
begin
  if p_limit is not null and p_limit < 1 then raise exception 'BAD_LIMIT'; end if;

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
  ),
  stats as (
    select count(*) filter (where busy) as busy_n,
           count(*) filter (where saved and not busy) as saved_n,
           count(*) filter (where not busy and not saved) as elig_n
      from c
  ),
  picked as (
    select work_code, mr_no, date_to
      from c
     where not busy and not saved
     order by date_to, work_code, mr_no
     limit coalesce(p_limit, 2147483647)
  )
  select coalesce((
           select jsonb_agg(jsonb_build_object('work_code', upper(work_code), 'mr', ltrim(mr_no, '0'),
                                               'end', to_char(date_to, 'DD/MM/YYYY'), 'pre', true)
                            order by date_to, work_code, mr_no)
             from picked
         ), '[]'::jsonb),
         s.busy_n, s.saved_n, s.elig_n
    into v_items, v_busy, v_saved, v_eligible
    from stats s;

  v_remaining := greatest(v_eligible - jsonb_array_length(v_items), 0);

  if jsonb_array_length(v_items) = 0 then
    return jsonb_build_object('job_id', null, 'total', 0, 'busy', v_busy, 'saved', v_saved, 'remaining', v_remaining);
  end if;

  insert into public.iay_jobs (jc_prefix, kind, title, items, total, created_by)
  values (v_prefix, 'pay', left(coalesce(nullif(trim(p_title), ''), 'Non-PBA MR fill · ' || to_char(v_t, 'DD/MM')), 150),
          v_items, jsonb_array_length(v_items), v_uid)
  returning id into v_id;

  insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
  values (v_uid, p_gp_id, 'mr_fill_job_create', 'iay_jobs', v_id::text,
          jsonb_build_object('kind', 'pay', 'source', 'nonpba_fill', 'total', jsonb_array_length(v_items),
                             'busy', v_busy, 'saved', v_saved, 'limit', p_limit, 'remaining', v_remaining));

  return jsonb_build_object('job_id', v_id, 'total', jsonb_array_length(v_items), 'busy', v_busy, 'saved', v_saved, 'remaining', v_remaining);
end $$;

revoke all on function public.admin_mr_fill_job(smallint, boolean, text, int) from public, anon;
grant execute on function public.admin_mr_fill_job(smallint, boolean, text, int) to authenticated;

select private.schema_mark(298, 'Non-PBA MR fill K-Desk job: add p_limit batch size and remaining count');

commit;

notify pgrst, 'reload schema';
