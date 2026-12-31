-- =====================================================================
-- Gram Setu SQL v281 — Supervisor Sansad / Booth tags (2026-12-31)
-- Adds flexible sansad_tags (text[]) to public.gp_supervisors so Admins
-- can tag one or more Sansad/Booth badges (e.g. S-01, S-02, BOOTH-3)
-- per supervisor — useful when Sansads are split or merged.
--
-- Run once in Supabase → SQL Editor. Safe to run again.
-- =====================================================================

alter table public.gp_supervisors
  add column if not exists sansad_tags text[] not null default '{}'::text[];

create or replace function public.admin_get_masters(p_gp_id smallint)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  perform private.require_admin_gp(p_gp_id);
  return jsonb_build_object(
    'works', coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'name', w.work_name, 'code', w.work_code,
                         'used', (select count(*) from public.demand_lists l where l.gp_id = w.gp_id and l.deleted_at is null
                                    and lower(l.work_name) = lower(w.work_name))) order by lower(w.work_name))
                       from public.gp_works w where w.gp_id = p_gp_id and w.active), '[]'::jsonb),
    'supervisors', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'sup_id', s.sup_id,
                         'sansad_tags', coalesce(s.sansad_tags, '{}'::text[])) order by lower(s.name))
                       from public.gp_supervisors s where s.gp_id = p_gp_id and s.active), '[]'::jsonb),
    'jc_prefix', (select g.jc_prefix from public.gram_panchayats g where g.id = p_gp_id));
end $$;

create or replace function public.admin_supervisor_set_sansad(p_id bigint, p_tags text[])
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_gp smallint;
  v_uid uuid;
  v_clean text[];
begin
  select gp_id into v_gp from public.gp_supervisors where id = p_id;
  if v_gp is null then raise exception 'NOT_FOUND' using errcode = '22023'; end if;
  v_uid := private.require_admin_gp(v_gp);

  select coalesce(array_agg(distinct upper(t) order by upper(t)), '{}'::text[])
    into v_clean
  from (
    select left(btrim(x), 30) as t
    from unnest(coalesce(p_tags, '{}'::text[])) as x
    where btrim(coalesce(x, '')) <> ''
    limit 20
  ) s;

  update public.gp_supervisors
     set sansad_tags = v_clean,
         updated_at = now()
   where id = p_id;

  insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
  values (v_uid, v_gp, 'supervisor_sansad_updated', 'gp_supervisors', p_id::text, jsonb_build_object('sansad_tags', v_clean));

  return jsonb_build_object('ok', true, 'sansad_tags', v_clean);
end $$;

revoke all on function public.admin_supervisor_set_sansad(bigint, text[]) from public, anon;
grant execute on function public.admin_supervisor_set_sansad(bigint, text[]) to authenticated;
