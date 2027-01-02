-- =====================================================================
-- v298 (2027-01-02) · PBA (IAY) MR fill K-Desk job batch size
--   Adds p_limit integer default null to public.iay_job_create.
--   - p_limit null = all eligible rows (same as before).
--   - For attend / pay: skips MRs already in a queued/running job of the
--     same GP & kind (so consecutive batches send the next MRs), sorts
--     oldest end date first, then applies p_limit.
--   - Returns "remaining" (eligible MRs not included in this job) and "busy".
--   - Demand jobs are unchanged.
-- Supabase dashboard → SQL Editor → paste all → Run. Safe to run twice.
-- =====================================================================
begin;

drop function if exists public.iay_job_create(text, text, text, date, integer, text);

create or replace function public.iay_job_create(
  p_jc_prefix text,
  p_kind text,
  p_source text,
  p_date date default null,
  p_past integer default 2,
  p_title text default null,
  p_limit integer default null
)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_scope text := private.iay_scope();
  v_t date := private.iay_today();
  v_items jsonb := '[]'::jsonb;
  v_out int := 0;
  v_busy int := 0;
  v_eligible int := 0;
  v_remaining int := 0;
  v_id bigint;
  v_list jsonb;
begin
  if p_jc_prefix is null then raise exception 'PICK_ONE_GP'; end if;
  if v_scope is not null and v_scope <> p_jc_prefix then raise exception 'NOT_AUTHORIZED' using errcode = '42501'; end if;
  if p_kind not in ('demand', 'attend', 'pay') then raise exception 'BAD_KIND'; end if;
  if p_limit is not null and p_limit < 1 then raise exception 'BAD_LIMIT'; end if;

  if p_kind = 'demand' then
    if p_source not in ('mr_gap', 'mr_due5', 'mr_start_on', 'no_mr') then raise exception 'BAD_SOURCE'; end if;
    if p_source in ('mr_start_on', 'no_mr') and p_date is null then raise exception 'BAD_DATE'; end if;
    with s as (
      select x.*,
             coalesce(x.next_start, case when p_source = 'no_mr' then p_date end) as from_d,
             14 * least(3 - (x.n_eff % 3), x.remaining) as days
        from private.iay_state(p_jc_prefix) x
       where case p_source
               when 'mr_gap' then x.next_start <= v_t
               when 'mr_due5' then x.next_start > v_t and x.next_start <= v_t + 5
               when 'mr_start_on' then x.next_start = p_date
               else x.n_all = 0
             end and x.remaining > 0)
    select coalesce(jsonb_agg(jsonb_build_object('work_code', work_code, 'reg', jcn,
                      'app', trim(split_part(ben_name, ' (+', 1)), 'from', to_char(from_d, 'DD/MM/YYYY'), 'days', days)
                      order by jcn) filter (where coalesce(jcn, '') <> '' and coalesce(ben_name, '') <> '' and from_d is not null), '[]'::jsonb),
           count(*) filter (where not (coalesce(jcn, '') <> '' and coalesce(ben_name, '') <> '' and from_d is not null))
      into v_items, v_out from s;
  else
    if p_source not in ('older', 'day', 'all') then raise exception 'BAD_SOURCE'; end if;
    if p_kind = 'pay' then perform private.iay_mb_fill(p_jc_prefix); end if;
    v_list := private.iay_pending_core(v_scope, p_jc_prefix, p_source, p_date, p_past);

    with raw as (
      select x->>'work_code' as work_code,
             x->>'mr_no' as mr_no,
             x->>'end' as end_str,
             case when (x->>'end') ~ '^\d{4}-\d{2}-\d{2}' then (x->>'end')::date else null end as end_d,
             coalesce((x->>'seq')::int, 1) as seq,
             a.mb_no,
             a.page_from,
             exists (
               select 1 from public.iay_jobs j, jsonb_array_elements(j.items) i
                where j.jc_prefix = p_jc_prefix
                  and j.kind = p_kind
                  and j.status in ('queued', 'running')
                  and upper(i->>'work_code') = upper(x->>'work_code')
                  and ltrim(i->>'mr', '0') = ltrim(x->>'mr_no', '0')
             ) as busy
        from jsonb_array_elements(v_list) x
        left join public.iay_mb_allot a on a.work_code = x->>'work_code'
    ),
    stats as (
      select count(*) filter (where busy) as busy_n,
             count(*) filter (where not busy and p_kind = 'pay' and mb_no is null) as out_n,
             count(*) filter (where not busy and (p_kind = 'attend' or mb_no is not null)) as elig_n
        from raw
    ),
    picked as (
      select * from raw
       where not busy and (p_kind = 'attend' or mb_no is not null)
       order by end_d asc nulls last, work_code, seq, mr_no
       limit coalesce(p_limit, 2147483647)
    )
    select coalesce((
             select jsonb_agg(
                      case when p_kind = 'attend'
                        then jsonb_build_object('work_code', work_code, 'mr', mr_no, 'end', end_str)
                        else jsonb_build_object('work_code', work_code, 'mr', mr_no, 'end', end_str,
                                                'mb', mb_no, 'page', page_from + seq - 1)
                      end
                      order by end_d asc nulls last, work_code, seq, mr_no
                    )
               from picked
           ), '[]'::jsonb),
           s.busy_n, s.out_n, s.elig_n
      into v_items, v_busy, v_out, v_eligible
      from stats s;

    v_remaining := greatest(v_eligible - jsonb_array_length(v_items), 0);
  end if;

  if jsonb_array_length(v_items) = 0 then
    return jsonb_build_object('job_id', null, 'total', 0, 'left_out', v_out, 'busy', v_busy, 'remaining', v_remaining);
  end if;

  insert into public.iay_jobs (jc_prefix, kind, title, items, total, created_by)
  values (p_jc_prefix, p_kind, left(coalesce(nullif(p_title, ''), p_kind || ' ' || to_char(v_t, 'DD/MM')), 150),
          v_items, jsonb_array_length(v_items), auth.uid())
  returning id into v_id;

  insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
  values (auth.uid(), (select id from public.gram_panchayats where jc_prefix = p_jc_prefix), 'iay_job_create', 'iay_jobs', v_id::text,
          jsonb_build_object('kind', p_kind, 'source', p_source, 'total', jsonb_array_length(v_items),
                             'left_out', v_out, 'busy', v_busy, 'remaining', v_remaining, 'limit', p_limit));

  return jsonb_build_object('job_id', v_id, 'total', jsonb_array_length(v_items), 'left_out', v_out, 'busy', v_busy, 'remaining', v_remaining);
end $$;

revoke all on function public.iay_job_create(text, text, text, date, integer, text, integer) from public, anon;
grant execute on function public.iay_job_create(text, text, text, date, integer, text, integer) to authenticated;

select private.schema_mark(298, 'PBA MR fill (iay_job_create): batch limit, oldest end date first, skip busy, return remaining');

commit;

notify pgrst, 'reload schema';
