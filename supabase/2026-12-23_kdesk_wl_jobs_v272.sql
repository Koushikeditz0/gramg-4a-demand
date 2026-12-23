-- =====================================================================
-- Gram Setu — Wage List job for K-Desk (v272, 2026-12-23)
--
-- Admin → 💸 Pipeline → Wage list generation pending: tick works (one job =
-- one work + one working period) → "Send to K-Desk". K-Desk 2.24.0 opens
-- Generate Wagelist, sets From/To to each period and makes the wage lists.
-- A work with wage-list-pending MRs in two or more periods is NOT sent yet
-- (the portal's behaviour for that case is not verified).
-- Supabase dashboard → SQL Editor → paste all → Run. Safe to run again.
-- =====================================================================
begin;

create table if not exists public.kdesk_wl_jobs (
  id         bigint generated always as identity primary key,
  gp_id      smallint not null references public.gram_panchayats(id),
  items      jsonb not null,
  total      integer not null,
  status     text not null default 'queued' check (status in ('queued', 'done', 'cancelled')),
  results    jsonb not null default '[]'::jsonb,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.kdesk_wl_jobs enable row level security;   -- no policy: only the functions below
revoke all on public.kdesk_wl_jobs from anon, authenticated;

create or replace function public.admin_wl_job(p_gp_id smallint, p_items jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_uid uuid := private.require_admin_gp(p_gp_id);
  v_t date := private.iay_today();
  r jsonb; v_code text; v_from date; v_to date; v_name text; v_mrs jsonb; v_periods int;
  v_items jsonb := '[]'::jsonb; v_seen text[] := '{}';
  v_busy int := 0; v_gone int := 0; v_multi int := 0; v_id bigint;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 200 then
    raise exception 'BAD_INPUT' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(272, p_gp_id::int);
  for r in select * from jsonb_array_elements(p_items) loop
    v_code := upper(coalesce(r->>'code', ''));
    v_from := nullif(r->>'from', '')::date; v_to := nullif(r->>'to', '')::date;
    continue when v_code = any(v_seen);
    v_seen := v_seen || v_code;

    select count(distinct (m.date_from, m.date_to)) into v_periods
      from public.pipeline_mrs m
     where m.gp_id = p_gp_id and upper(m.work_code) = v_code and private.mr_stage(m, v_t) = 'wl_pending';
    if v_periods > 1 then v_multi := v_multi + 1; continue; end if;

    select max(m.work_name), jsonb_agg(ltrim(m.mr_no, '0') order by m.mr_no) into v_name, v_mrs
      from public.pipeline_mrs m
     where m.gp_id = p_gp_id and upper(m.work_code) = v_code and private.mr_stage(m, v_t) = 'wl_pending'
       and m.date_from = v_from and m.date_to = v_to;
    if v_mrs is null then v_gone := v_gone + 1; continue; end if;

    if exists (select 1 from public.kdesk_wl_jobs j, jsonb_array_elements(j.items) i
                where j.gp_id = p_gp_id and j.status = 'queued' and i->>'code' = v_code) then
      v_busy := v_busy + 1; continue;
    end if;

    v_items := v_items || jsonb_build_object('code', v_code, 'name', coalesce(v_name, ''), 'mrs', v_mrs,
                 'from', to_char(v_from, 'DD/MM/YYYY'), 'to', to_char(v_to, 'DD/MM/YYYY'), 'sort', to_char(v_from, 'YYYYMMDD') || to_char(v_to, 'YYYYMMDD'));
  end loop;

  if jsonb_array_length(v_items) = 0 then
    return jsonb_build_object('job_id', null, 'total', 0, 'busy', v_busy, 'gone', v_gone, 'multi', v_multi);
  end if;
  select jsonb_agg(x - 'sort' order by x->>'sort', x->>'code') into v_items from jsonb_array_elements(v_items) x;
  insert into public.kdesk_wl_jobs (gp_id, items, total, created_by)
  values (p_gp_id, v_items, jsonb_array_length(v_items), v_uid) returning id into v_id;
  insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
  values (v_uid, p_gp_id, 'wl_job_create', 'kdesk_wl_jobs', v_id::text,
          jsonb_build_object('total', jsonb_array_length(v_items), 'busy', v_busy, 'gone', v_gone, 'multi', v_multi));
  return jsonb_build_object('job_id', v_id, 'total', jsonb_array_length(v_items), 'busy', v_busy, 'gone', v_gone, 'multi', v_multi);
end $$;

create or replace function public.kdesk_wl_jobs()
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_gp smallint := private.require_kdesk();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'items', items, 'total', total, 'created_at', created_at) order by id)
                     from public.kdesk_wl_jobs where gp_id = v_gp and status = 'queued'), '[]'::jsonb);
end $$;

-- p_done true closes the job (run finished, or the operator removes it)
create or replace function public.kdesk_wl_job_report(p_id bigint, p_results jsonb, p_done boolean)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_gp smallint := private.require_kdesk();
begin
  if jsonb_typeof(p_results) is distinct from 'array' or jsonb_array_length(p_results) > 200
     or length(p_results::text) > 100000 then
    raise exception 'BAD_INPUT' using errcode = '22023';
  end if;
  update public.kdesk_wl_jobs
     set results = case when jsonb_array_length(p_results) > 0 then p_results else results end,
         status = case when p_done then 'done' else status end, updated_at = now()
   where id = p_id and gp_id = v_gp and status = 'queued';
  return jsonb_build_object('ok', found);
end $$;

revoke all on function public.admin_wl_job(smallint, jsonb) from public, anon;
revoke all on function public.kdesk_wl_jobs() from public, anon;
revoke all on function public.kdesk_wl_job_report(bigint, jsonb, boolean) from public, anon;
grant execute on function public.admin_wl_job(smallint, jsonb) to authenticated;
grant execute on function public.kdesk_wl_jobs() to authenticated;
grant execute on function public.kdesk_wl_job_report(bigint, jsonb, boolean) to authenticated;

select private.schema_mark(272, 'Wage List job for K-Desk (work + period)');

commit;

notify pgrst, 'reload schema';
