-- =====================================================================
-- v268 · Deactivate / Reactivate a Gram Panchayat (Super Admin only)
--   admin_set_gp_active(p_gp_id, p_active, p_confirm)
--     Deactivate: GP is hidden everywhere (Admin, reports, Pi pay sync,
--       morning push) and every login of that GP (GP Admin, supervisors,
--       K-Desk, report viewers) is switched off. NOTHING is deleted.
--       p_confirm must be the GP name (typed by Koushik).
--     Reactivate: GP comes back, and only the logins that were switched
--       off by the deactivation are switched on again.
--   admin_list_off_gps() — deactivated GPs for the Reactivate card.
-- Supabase dashboard → SQL Editor → paste all → Run. Safe to run twice.
-- =====================================================================
begin;

-- marks logins that were switched off because their GP was deactivated
alter table public.profiles add column if not exists off_with_gp boolean not null default false;

create or replace function public.admin_list_off_gps()
 returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  perform private.require_super_admin();
  return coalesce((select jsonb_agg(jsonb_build_object(
            'id', g.id, 'name', g.name, 'jc_prefix', g.jc_prefix,
            'users', (select count(*) from public.profiles p where p.gp_id = g.id and p.off_with_gp)) order by g.name)
          from public.gram_panchayats g where not g.active), '[]'::jsonb);
end $$;
revoke all on function public.admin_list_off_gps() from public, anon;
grant execute on function public.admin_list_off_gps() to authenticated;

create or replace function public.admin_set_gp_active(p_gp_id smallint, p_active boolean, p_confirm text default null)
 returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_uid uuid := private.require_super_admin(); v_g public.gram_panchayats%rowtype; v_n integer := 0;
begin
  if p_gp_id is null or p_active is null then raise exception 'BAD_INPUT' using errcode = '22023'; end if;
  select * into v_g from public.gram_panchayats where id = p_gp_id for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;

  if not p_active then
    if lower(btrim(coalesce(p_confirm, ''))) <> lower(btrim(v_g.name)) then
      raise exception 'CONFIRM_MISMATCH' using errcode = '22023';
    end if;
    if not v_g.active then return jsonb_build_object('ok', true, 'id', p_gp_id, 'active', false, 'users', 0); end if;
    update public.profiles set active = false, off_with_gp = true
     where gp_id = p_gp_id and active and role <> 'super_admin';
    get diagnostics v_n = row_count;
    update public.gram_panchayats set active = false where id = p_gp_id;
  else
    if v_g.active then return jsonb_build_object('ok', true, 'id', p_gp_id, 'active', true, 'users', 0); end if;
    update public.gram_panchayats set active = true where id = p_gp_id;
    update public.profiles set active = true, off_with_gp = false
     where gp_id = p_gp_id and off_with_gp;
    get diagnostics v_n = row_count;
  end if;

  insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
  values (v_uid, p_gp_id, case when p_active then 'gp_reactivate' else 'gp_deactivate' end,
          'gram_panchayats', p_gp_id::text, jsonb_build_object('name', v_g.name, 'jc_prefix', v_g.jc_prefix, 'users', v_n));
  return jsonb_build_object('ok', true, 'id', p_gp_id, 'name', v_g.name, 'active', p_active, 'users', v_n);
end $$;
revoke all on function public.admin_set_gp_active(smallint, boolean, text) from public, anon;
grant execute on function public.admin_set_gp_active(smallint, boolean, text) to authenticated;

select private.schema_mark(268, 'Admin: deactivate / reactivate a GP');

commit;

notify pgrst, 'reload schema';
