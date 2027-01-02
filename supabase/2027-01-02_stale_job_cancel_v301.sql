-- =====================================================================
-- v301 (2027-01-02) · Auto-cancel stale K-Desk MR jobs (>3 days idle)
--   1. Adds private.iay_expire_jobs(p_jc_prefix text):
--      Marks queued/running 'pay' and 'attend' jobs of that GP as
--      'cancelled' (no rows deleted) when coalesce(updated_at, picked_at,
--      created_at) < now() - interval '3 days'. Logs a single audit_logs
--      row (action 'stale_job_cancel') with the job ids and old statuses
--      only if at least one job changed.
--   2. Calls private.iay_expire_jobs() at the start of both
--      public.iay_job_create and public.admin_mr_fill_job, AFTER their
--      permission checks. Signatures, grants and behaviour are unchanged.
--   Note: K-Desk progress RPCs (kdesk_iay_job_take, kdesk_iay_report,
--   private.iay_job_tally, kdesk_iay_job_close) already set
--   iay_jobs.updated_at = now(), so active jobs are never cancelled.
-- Supabase dashboard → SQL Editor → paste all → Run. Safe to run twice.
-- =====================================================================
begin;

create or replace function private.iay_expire_jobs(p_jc_prefix text)
returns integer language plpgsql security definer set search_path to '' as $$
declare
  v_count integer := 0;
  v_ids jsonb := '[]'::jsonb;
  v_jobs jsonb := '[]'::jsonb;
  v_gp_id smallint;
begin
  if p_jc_prefix is null or trim(p_jc_prefix) = '' then
    return 0;
  end if;

  with stale as (
    select j.id, j.status as old_status
      from public.iay_jobs j
     where j.jc_prefix = p_jc_prefix
       and j.status in ('queued', 'running')
       and j.kind in ('pay', 'attend')
       and coalesce(j.updated_at, j.picked_at, j.created_at) < now() - interval '3 days'
     for update
  ),
  upd as (
    update public.iay_jobs j
       set status = 'cancelled',
           updated_at = now()
      from stale s
     where j.id = s.id
    returning s.id, s.old_status
  )
  select count(*),
         coalesce(jsonb_agg(id order by id), '[]'::jsonb),
         coalesce(jsonb_agg(jsonb_build_object('id', id, 'old_status', old_status) order by id), '[]'::jsonb)
    into v_count, v_ids, v_jobs
    from upd;

  if v_count > 0 then
    select g.id into v_gp_id from public.gram_panchayats g where g.jc_prefix = p_jc_prefix;
    insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
    values (
      auth.uid(),
      v_gp_id,
      'stale_job_cancel',
      'iay_jobs',
      p_jc_prefix,
      jsonb_build_object('count', v_count, 'job_ids', v_ids, 'jobs', v_jobs)
    );
  end if;

  return v_count;
end $$;

revoke all on function private.iay_expire_jobs(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- public.iay_job_create (v300 signature unchanged; calls iay_expire_jobs)
-- ---------------------------------------------------------------------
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

  perform private.iay_expire_jobs(p_jc_prefix);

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

-- ---------------------------------------------------------------------
-- public.admin_mr_fill_job (v298 signature unchanged; calls iay_expire_jobs)
-- ---------------------------------------------------------------------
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

  perform private.iay_expire_jobs(v_prefix);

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

select private.schema_mark(301, 'Auto-cancel stale K-Desk MR jobs (>3 days idle) before creating new MR fill jobs');

commit;

notify pgrst, 'reload schema';
