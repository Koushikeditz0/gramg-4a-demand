-- =====================================================================
-- Gram Setu — Wage List job: MRs saved by K-Desk + two periods of a work (v273, 2026-12-25)
--
-- admin_wl_job only. 1) MRs that the screen shows as WL pending because K-Desk
-- Payment only saved them (v261) are now sent too. 2) A work with two pending
-- periods is no longer refused: the second period goes into a second job.
-- Needs v272. Supabase dashboard → SQL Editor → paste all → Run. Safe to run again.
-- =====================================================================
begin;

create or replace function public.admin_wl_job(p_gp_id smallint, p_items jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_uid uuid := private.require_admin_gp(p_gp_id);
  v_t date := private.iay_today();
  r jsonb; v_code text; v_from date; v_to date; v_name text; v_mrs jsonb;
  v_prefix text; v_kd text[];
  v_items jsonb := '[]'::jsonb; v_seen text[] := '{}';
  v_nth jsonb := '{}'::jsonb; v_n int; v_max int := 0; v_job jsonb;
  v_total int := 0; v_busy int := 0; v_gone int := 0; v_id bigint; v_first bigint;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 200 then
    raise exception 'BAD_INPUT' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(272, p_gp_id::int);

  -- same list as admin_pipeline_mrs (v261): MRs that K-Desk Payment only saved count as filled
  select g.jc_prefix into v_prefix from public.gram_panchayats g where g.id = p_gp_id;
  select coalesce(array_agg(distinct upper(split_part(e.k, '|', 1)) || '|' || ltrim(split_part(e.k, '|', 2), '0')), '{}')
    into v_kd
    from public.iay_jobs j, jsonb_each(j.results) e(k, v)
   where j.jc_prefix = v_prefix and j.kind = 'pay' and j.created_at > now() - interval '60 days' and e.v->>'s' = 'done';

  -- earliest period first, so the second period of a work lands in the second job
  for r in select e from jsonb_array_elements(p_items) e
            order by nullif(e->>'from', '')::date, nullif(e->>'to', '')::date, upper(e->>'code') loop
    v_code := upper(coalesce(r->>'code', ''));
    v_from := nullif(r->>'from', '')::date; v_to := nullif(r->>'to', '')::date;
    continue when (v_code || '|' || v_from || '|' || v_to) = any(v_seen);
    v_seen := v_seen || (v_code || '|' || v_from || '|' || v_to);

    select max(m.work_name), jsonb_agg(ltrim(m.mr_no, '0') order by m.mr_no) into v_name, v_mrs
      from public.pipeline_mrs m cross join lateral (select private.mr_stage(m, v_t) as s0) s
     where m.gp_id = p_gp_id and upper(m.work_code) = v_code and m.date_from = v_from and m.date_to = v_to
       and (s.s0 = 'wl_pending'
            or (s.s0 in ('fill_pending', 'fill_today') and (upper(m.work_code) || '|' || ltrim(m.mr_no, '0')) = any (v_kd)));
    if v_mrs is null then v_gone := v_gone + 1; continue; end if;

    if exists (select 1 from public.kdesk_wl_jobs j, jsonb_array_elements(j.items) i
                where j.gp_id = p_gp_id and j.status = 'queued' and i->>'code' = v_code
                  and i->>'from' = to_char(v_from, 'DD/MM/YYYY') and i->>'to' = to_char(v_to, 'DD/MM/YYYY')) then
      v_busy := v_busy + 1; continue;
    end if;

    -- K-Desk remembers finished works by work code, so one job never holds a code twice
    v_n := coalesce((v_nth->>v_code)::int, 0) + 1;
    v_nth := v_nth || jsonb_build_object(v_code, v_n);
    v_max := greatest(v_max, v_n);
    v_items := v_items || jsonb_build_object('n', v_n, 'item', jsonb_build_object('code', v_code, 'name', coalesce(v_name, ''),
                 'mrs', v_mrs, 'from', to_char(v_from, 'DD/MM/YYYY'), 'to', to_char(v_to, 'DD/MM/YYYY')));
  end loop;

  for v_n in 1 .. v_max loop
    select jsonb_agg(x->'item' order by o) into v_job
      from jsonb_array_elements(v_items) with ordinality t(x, o) where (x->>'n')::int = v_n;
    insert into public.kdesk_wl_jobs (gp_id, items, total, created_by)
    values (p_gp_id, v_job, jsonb_array_length(v_job), v_uid) returning id into v_id;
    v_first := coalesce(v_first, v_id);
    v_total := v_total + jsonb_array_length(v_job);
    insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
    values (v_uid, p_gp_id, 'wl_job_create', 'kdesk_wl_jobs', v_id::text,
            jsonb_build_object('total', jsonb_array_length(v_job), 'busy', v_busy, 'gone', v_gone, 'part', v_n, 'parts', v_max));
  end loop;
  return jsonb_build_object('job_id', v_first, 'jobs', v_max, 'total', v_total, 'busy', v_busy, 'gone', v_gone, 'multi', 0);
end $$;

revoke all on function public.admin_wl_job(smallint, jsonb) from public, anon;
grant execute on function public.admin_wl_job(smallint, jsonb) to authenticated;

select private.schema_mark(273, 'Wage List job: K-Desk-saved MRs, two periods of a work');

commit;

notify pgrst, 'reload schema';
