-- =====================================================================
-- Gram Setu — Send Wagelist job for K-Desk (v278, 2026-12-27)
--
-- Admin → 💸 Pipeline → Send pending wage list: tick wage lists → "Send to
-- K-Desk". K-Desk 2.29.0 (Send Wagelist For Payment → Admin job) sends only
-- those. K-Desk's own Hold check still applies. Only the wage list numbers
-- are stored. Nothing is sent until the operator confirms in K-Desk.
-- Supabase dashboard → SQL Editor → paste all → Run. Safe to run again.
-- =====================================================================
begin;

create table if not exists public.kdesk_send_jobs (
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
alter table public.kdesk_send_jobs enable row level security;   -- no policy: only the functions below
revoke all on public.kdesk_send_jobs from anon, authenticated;

create or replace function public.admin_send_job(p_gp_id smallint, p_wls jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_uid uuid := private.require_admin_gp(p_gp_id);
  v_wl text; v_items jsonb := '[]'::jsonb; v_seen text[] := '{}';
  v_busy int := 0; v_gone int := 0; v_id bigint;
begin
  if jsonb_typeof(p_wls) is distinct from 'array' or jsonb_array_length(p_wls) not between 1 and 300 then
    raise exception 'BAD_INPUT' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(278, p_gp_id::int);
  for v_wl in select upper(btrim(e)) from jsonb_array_elements_text(p_wls) e order by 1 loop
    continue when v_wl = '' or v_wl = any(v_seen);
    v_seen := v_seen || v_wl;
    -- must still be in the last Send Wagelist list K-Desk read
    if not exists (select 1 from public.pipeline_snaps s, jsonb_array_elements(s.items) i
                    where s.gp_id = p_gp_id and s.kind = 'send_pay' and upper(btrim(i->>'wl')) = v_wl) then
      v_gone := v_gone + 1; continue;
    end if;
    if exists (select 1 from public.kdesk_send_jobs j
                where j.gp_id = p_gp_id and j.status = 'queued' and j.items ? v_wl) then
      v_busy := v_busy + 1; continue;
    end if;
    v_items := v_items || to_jsonb(v_wl);
  end loop;
  if jsonb_array_length(v_items) = 0 then
    return jsonb_build_object('job_id', null, 'total', 0, 'busy', v_busy, 'gone', v_gone);
  end if;
  insert into public.kdesk_send_jobs (gp_id, items, total, created_by)
  values (p_gp_id, v_items, jsonb_array_length(v_items), v_uid) returning id into v_id;
  insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
  values (v_uid, p_gp_id, 'send_job_create', 'kdesk_send_jobs', v_id::text,
          jsonb_build_object('total', jsonb_array_length(v_items), 'busy', v_busy, 'gone', v_gone));
  return jsonb_build_object('job_id', v_id, 'total', jsonb_array_length(v_items), 'busy', v_busy, 'gone', v_gone);
end $$;

-- open jobs, and the latest K-Desk result of each wage list (30 days)
create or replace function public.admin_send_jobs(p_gp_id smallint)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id);
begin
  return jsonb_build_object(
    'jobs', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'at', created_at, 'total', total, 'wls', items) order by id)
                        from public.kdesk_send_jobs where gp_id = p_gp_id and status = 'queued'), '[]'::jsonb),
    'results', coalesce((select jsonb_object_agg(x.wl, x.v) from (
        select distinct on (upper(e->>'wl')) upper(e->>'wl') as wl,
               jsonb_build_object('result', e->>'result', 'msg', e->>'msg', 'at', j.updated_at) as v
          from public.kdesk_send_jobs j, jsonb_array_elements(j.results) e
         where j.gp_id = p_gp_id and j.updated_at > now() - interval '30 days' and coalesce(e->>'wl', '') <> ''
         order by upper(e->>'wl'), j.updated_at desc, j.id desc) x), '{}'::jsonb));
end $$;

create or replace function public.admin_send_job_cancel(p_gp_id smallint, p_id bigint)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id); v_ok boolean;
begin
  update public.kdesk_send_jobs set status = 'cancelled', updated_at = now()
   where id = p_id and gp_id = p_gp_id and status = 'queued';
  v_ok := found;
  if v_ok then
    insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
    values (v_uid, p_gp_id, 'send_job_cancel', 'kdesk_send_jobs', p_id::text, '{}'::jsonb);
  end if;
  return jsonb_build_object('ok', v_ok);
end $$;

create or replace function public.kdesk_send_jobs()
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_gp smallint := private.require_kdesk();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'wls', items, 'total', total, 'created_at', created_at) order by id)
                     from public.kdesk_send_jobs where gp_id = v_gp and status = 'queued'), '[]'::jsonb);
end $$;

create or replace function public.kdesk_send_job_report(p_id bigint, p_results jsonb, p_done boolean)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_gp smallint := private.require_kdesk();
begin
  if jsonb_typeof(p_results) is distinct from 'array' or jsonb_array_length(p_results) > 300
     or length(p_results::text) > 150000 then
    raise exception 'BAD_INPUT' using errcode = '22023';
  end if;
  update public.kdesk_send_jobs
     set results = case when jsonb_array_length(p_results) > 0 then p_results else results end,
         status = case when p_done then 'done' else status end, updated_at = now()
   where id = p_id and gp_id = v_gp and status = 'queued';
  return jsonb_build_object('ok', found);
end $$;

revoke all on function public.admin_send_job(smallint, jsonb) from public, anon;
revoke all on function public.admin_send_jobs(smallint) from public, anon;
revoke all on function public.admin_send_job_cancel(smallint, bigint) from public, anon;
revoke all on function public.kdesk_send_jobs() from public, anon;
revoke all on function public.kdesk_send_job_report(bigint, jsonb, boolean) from public, anon;
grant execute on function public.admin_send_job(smallint, jsonb) to authenticated;
grant execute on function public.admin_send_jobs(smallint) to authenticated;
grant execute on function public.admin_send_job_cancel(smallint, bigint) to authenticated;
grant execute on function public.kdesk_send_jobs() to authenticated;
grant execute on function public.kdesk_send_job_report(bigint, jsonb, boolean) to authenticated;

select private.schema_mark(278, 'Send Wagelist job for K-Desk');

commit;

notify pgrst, 'reload schema';
