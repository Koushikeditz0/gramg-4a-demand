-- =====================================================================
-- v300 (2027-01-02) · PBA (IAY) Smart MR Fill Tracker (no K-Desk change)
--   Uses existing public.iay_jobs.results to track every pending PBA MR
--   across the 2 steps: Attendance only → Payment only.
--   1. public.iay_mr_fill_tracker(p_jc_prefix):
--      Live counts + failed lists (with reason & timestamp):
--        - att_pending : Attendance not done yet
--        - att_failed  : Attendance error/skipped (not done)
--        - ready_pay   : Attendance done, Payment not done yet
--        - pay_failed  : Payment error/skipped (not done)
--        - pay_done    : Payment done (waiting for portal report)
--        - att_busy / pay_busy : currently in a queued/running job
--        - no_mb       : ready for Payment but missing MB page
--   2. public.iay_job_create(... + p_require_att boolean default true):
--      - p_source now also supports 'failed' (retry failed MRs only).
--      - Skips MRs already done for that kind (last 90 days) so nothing repeats.
--      - For 'pay', defaults to p_require_att = true (only MRs whose
--        Attendance is already done in iay_jobs.results).
--      - Still skips busy (queued/running) MRs, sorts oldest end date first,
--        applies p_limit, and returns remaining / busy / done_skip / no_att.
-- Supabase dashboard → SQL Editor → paste all → Run. Safe to run twice.
-- =====================================================================
begin;

create or replace function public.iay_mr_fill_tracker(p_jc_prefix text)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare
  v_scope text := private.iay_scope();
  v_t date := private.iay_today();
  v_out jsonb;
begin
  if p_jc_prefix is null then raise exception 'PICK_ONE_GP'; end if;
  if v_scope is not null and v_scope <> p_jc_prefix then raise exception 'NOT_AUTHORIZED' using errcode = '42501'; end if;

  with res as (
    select upper(split_part(e.k, '|', 1)) as work_code,
           ltrim(split_part(e.k, '|', 2), '0') as mr_norm,
           j.kind,
           e.v->>'s' as st,
           coalesce(e.v->>'sm', '') as msg,
           j.created_at,
           j.id as job_id
      from public.iay_jobs j,
           jsonb_each(coalesce(j.results, '{}'::jsonb)) e(k, v)
     where j.jc_prefix = p_jc_prefix
       and j.kind in ('attend', 'pay')
       and j.created_at > now() - interval '90 days'
       and position('|' in e.k) > 0
  ),
  att_agg as (
    select work_code, mr_norm,
           bool_or(st = 'done') as att_done,
           (array_agg(st order by created_at desc, job_id desc))[1] as att_last_s,
           (array_agg(msg order by created_at desc, job_id desc))[1] as att_last_msg,
           (array_agg(created_at order by created_at desc, job_id desc))[1] as att_last_at
      from res
     where kind = 'attend'
     group by work_code, mr_norm
  ),
  pay_agg as (
    select work_code, mr_norm,
           bool_or(st = 'done') as pay_done,
           (array_agg(st order by created_at desc, job_id desc))[1] as pay_last_s,
           (array_agg(msg order by created_at desc, job_id desc))[1] as pay_last_msg,
           (array_agg(created_at order by created_at desc, job_id desc))[1] as pay_last_at
      from res
     where kind = 'pay'
     group by work_code, mr_norm
  ),
  busy_agg as (
    select upper(i->>'work_code') as work_code,
           ltrim(i->>'mr', '0') as mr_norm,
           bool_or(j.kind = 'attend') as att_busy,
           bool_or(j.kind = 'pay') as pay_busy
      from public.iay_jobs j,
           jsonb_array_elements(coalesce(j.items, '[]'::jsonb)) i
     where j.jc_prefix = p_jc_prefix
       and j.kind in ('attend', 'pay')
       and j.status in ('queued', 'running')
     group by upper(i->>'work_code'), ltrim(i->>'mr', '0')
  ),
  rows as (
    select w.work_code, w.reg_no, w.ben_name, w.jcn, w.village,
           r.mr_no, r.end_date,
           coalesce(aa.att_done, false) as att_done,
           aa.att_last_s, aa.att_last_msg, aa.att_last_at,
           coalesce(pa.pay_done, false) as pay_done,
           pa.pay_last_s, pa.pay_last_msg, pa.pay_last_at,
           coalesce(ba.att_busy, false) as att_busy,
           coalesce(ba.pay_busy, false) as pay_busy,
           (mb.mb_no is not null) as has_mb
      from public.iay_mrs r
      join public.iay_works w on w.work_code = r.work_code
      left join att_agg aa on aa.work_code = upper(r.work_code) and aa.mr_norm = ltrim(r.mr_no, '0')
      left join pay_agg pa on pa.work_code = upper(r.work_code) and pa.mr_norm = ltrim(r.mr_no, '0')
      left join busy_agg ba on ba.work_code = upper(r.work_code) and ba.mr_norm = ltrim(r.mr_no, '0')
      left join public.iay_mb_allot mb on mb.work_code = r.work_code
     where w.jc_prefix = p_jc_prefix
       and r.end_date <= v_t
       and coalesce(r.status, '') not in ('Filled', 'WL Generated', 'Zero')
  )
  select jsonb_build_object(
    'counts', jsonb_build_object(
      'total', count(*),
      'att_pending', count(*) filter (where not att_done and not pay_done and not att_busy and coalesce(att_last_s, '') not in ('error', 'skipped')),
      'att_failed', count(*) filter (where not att_done and not pay_done and att_last_s in ('error', 'skipped')),
      'att_busy', count(*) filter (where not att_done and not pay_done and att_busy),
      'ready_pay', count(*) filter (where att_done and not pay_done and not pay_busy),
      'pay_failed', count(*) filter (where not pay_done and pay_last_s in ('error', 'skipped')),
      'pay_busy', count(*) filter (where not pay_done and pay_busy),
      'pay_done', count(*) filter (where pay_done),
      'no_mb', count(*) filter (where att_done and not pay_done and not has_mb)
    ),
    'att_failed', coalesce((
      select jsonb_agg(jsonb_build_object(
               'work_code', x.work_code, 'mr_no', x.mr_no, 'end', x.end_date,
               'name', x.ben_name, 'jcn', x.jcn, 'village', x.village,
               'status', x.att_last_s, 'reason', x.att_last_msg, 'at', x.att_last_at
             ) order by x.end_date asc nulls last, x.work_code, x.mr_no)
        from (select * from rows where not att_done and not pay_done and att_last_s in ('error', 'skipped')
               order by end_date asc nulls last, work_code, mr_no limit 1000) x
    ), '[]'::jsonb),
    'pay_failed', coalesce((
      select jsonb_agg(jsonb_build_object(
               'work_code', x.work_code, 'mr_no', x.mr_no, 'end', x.end_date,
               'name', x.ben_name, 'jcn', x.jcn, 'village', x.village,
               'status', x.pay_last_s, 'reason', x.pay_last_msg, 'at', x.pay_last_at
             ) order by x.end_date asc nulls last, x.work_code, x.mr_no)
        from (select * from rows where not pay_done and pay_last_s in ('error', 'skipped')
               order by end_date asc nulls last, work_code, mr_no limit 1000) x
    ), '[]'::jsonb)
  )
  into v_out
  from rows;

  return v_out;
end $$;

revoke all on function public.iay_mr_fill_tracker(text) from public, anon;
grant execute on function public.iay_mr_fill_tracker(text) to authenticated;

drop function if exists public.iay_job_create(text, text, text, date, integer, text, integer);

create or replace function public.iay_job_create(
  p_jc_prefix text,
  p_kind text,
  p_source text,
  p_date date default null,
  p_past integer default 2,
  p_title text default null,
  p_limit integer default null,
  p_require_att boolean default true
)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_scope text := private.iay_scope();
  v_t date := private.iay_today();
  v_items jsonb := '[]'::jsonb;
  v_out int := 0;
  v_busy int := 0;
  v_done_skip int := 0;
  v_no_att int := 0;
  v_eligible int := 0;
  v_remaining int := 0;
  v_id bigint;
  v_list jsonb;
  v_src text;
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
    if p_source not in ('older', 'day', 'all', 'failed') then raise exception 'BAD_SOURCE'; end if;
    if p_kind = 'pay' then perform private.iay_mb_fill(p_jc_prefix); end if;
    v_src := case when p_source = 'failed' then 'all' else p_source end;
    v_list := private.iay_pending_core(v_scope, p_jc_prefix, v_src, p_date, p_past);

    with res as (
      select upper(split_part(e.k, '|', 1)) as work_code,
             ltrim(split_part(e.k, '|', 2), '0') as mr_norm,
             j.kind,
             e.v->>'s' as st,
             j.created_at,
             j.id as job_id
        from public.iay_jobs j,
             jsonb_each(coalesce(j.results, '{}'::jsonb)) e(k, v)
       where j.jc_prefix = p_jc_prefix
         and j.kind in ('attend', 'pay')
         and j.created_at > now() - interval '90 days'
         and position('|' in e.k) > 0
    ),
    att_agg as (
      select work_code, mr_norm,
             bool_or(st = 'done') as att_done,
             (array_agg(st order by created_at desc, job_id desc))[1] as att_last_s
        from res where kind = 'attend'
       group by work_code, mr_norm
    ),
    pay_agg as (
      select work_code, mr_norm,
             bool_or(st = 'done') as pay_done,
             (array_agg(st order by created_at desc, job_id desc))[1] as pay_last_s
        from res where kind = 'pay'
       group by work_code, mr_norm
    ),
    raw as (
      select x->>'work_code' as work_code,
             x->>'mr_no' as mr_no,
             x->>'end' as end_str,
             case when (x->>'end') ~ '^\d{4}-\d{2}-\d{2}' then (x->>'end')::date else null end as end_d,
             coalesce((x->>'seq')::int, 1) as seq,
             a.mb_no,
             a.page_from,
             coalesce(aa.att_done, false) as att_done,
             coalesce(pa.pay_done, false) as pay_done,
             aa.att_last_s,
             pa.pay_last_s,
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
        left join att_agg aa on aa.work_code = upper(x->>'work_code') and aa.mr_norm = ltrim(x->>'mr_no', '0')
        left join pay_agg pa on pa.work_code = upper(x->>'work_code') and pa.mr_norm = ltrim(x->>'mr_no', '0')
    ),
    scoped as (
      select * from raw
       where p_source <> 'failed'
          or (p_kind = 'attend' and not att_done and att_last_s in ('error', 'skipped'))
          or (p_kind = 'pay' and not pay_done and pay_last_s in ('error', 'skipped'))
    ),
    flags as (
      select *,
             case when p_kind = 'attend' then (att_done or pay_done) else pay_done end as done_already,
             (p_kind = 'pay' and p_require_att and not att_done) as need_att,
             (p_kind = 'pay' and mb_no is null) as need_mb
        from scoped
    ),
    stats as (
      select count(*) filter (where busy) as busy_n,
             count(*) filter (where not busy and done_already) as done_n,
             count(*) filter (where not busy and not done_already and need_att) as no_att_n,
             count(*) filter (where not busy and not done_already and not need_att and need_mb) as out_n,
             count(*) filter (where not busy and not done_already and not need_att and not need_mb) as elig_n
        from flags
    ),
    picked as (
      select * from flags
       where not busy and not done_already and not need_att and not need_mb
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
           s.busy_n, s.done_n, s.no_att_n, s.out_n, s.elig_n
      into v_items, v_busy, v_done_skip, v_no_att, v_out, v_eligible
      from stats s;

    v_remaining := greatest(v_eligible - jsonb_array_length(v_items), 0);
  end if;

  if jsonb_array_length(v_items) = 0 then
    return jsonb_build_object(
      'job_id', null, 'total', 0, 'left_out', v_out,
      'busy', v_busy, 'done_skip', v_done_skip, 'no_att', v_no_att, 'remaining', v_remaining
    );
  end if;

  insert into public.iay_jobs (jc_prefix, kind, title, items, total, created_by)
  values (p_jc_prefix, p_kind, left(coalesce(nullif(p_title, ''), p_kind || ' ' || to_char(v_t, 'DD/MM')), 150),
          v_items, jsonb_array_length(v_items), auth.uid())
  returning id into v_id;

  insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
  values (auth.uid(), (select id from public.gram_panchayats where jc_prefix = p_jc_prefix), 'iay_job_create', 'iay_jobs', v_id::text,
          jsonb_build_object('kind', p_kind, 'source', p_source, 'total', jsonb_array_length(v_items),
                             'left_out', v_out, 'busy', v_busy, 'done_skip', v_done_skip,
                             'no_att', v_no_att, 'require_att', p_require_att,
                             'remaining', v_remaining, 'limit', p_limit));

  return jsonb_build_object(
    'job_id', v_id, 'total', jsonb_array_length(v_items), 'left_out', v_out,
    'busy', v_busy, 'done_skip', v_done_skip, 'no_att', v_no_att, 'remaining', v_remaining
  );
end $$;

revoke all on function public.iay_job_create(text, text, text, date, integer, text, integer, boolean) from public, anon;
grant execute on function public.iay_job_create(text, text, text, date, integer, text, integer, boolean) to authenticated;

select private.schema_mark(300, 'PBA Smart MR Fill: live Attend/Pay tracker, skip done, Payment requires Attendance done, retry failed');

commit;

notify pgrst, 'reload schema';
