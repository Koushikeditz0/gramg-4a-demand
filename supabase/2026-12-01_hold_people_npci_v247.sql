-- =====================================================================
-- Gram Setu — NPCI run only for the people of the held IAY wage lists (v247, 2026-12-01)
--
-- K-Desk 1.38.0, ABPS Enable (NPCI) page, "👥 শুধু Hold-এর লোক":
--   kdesk_wl_hold_people()  the workers without ABPS in this GP's wage lists on Hold
--                           (job card + name + wage lists), so the run checks only them.
--   kdesk_abps_mark(rows)   after the portal saved a green (NPCI enabled) row, mark that
--                           worker ABPS = yes right away, so his wage lists leave Hold
--                           without waiting for the next ABPS Sync (which confirms it later).
-- Only job card, applicant no. and name. No Aadhaar / account number. Needs v245. Safe to run again.
-- =====================================================================

create or replace function public.kdesk_wl_hold_people()
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_gp smallint := private.require_kdesk();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object('jc', p.jc, 'name', p.name, 'wls', p.wls, 'informed', coalesce(n.informed, false)) order by p.jc, p.name)
      from (
        select upper(trim(x->>'jc')) jc, min(x->>'name') name, jsonb_agg(distinct s.wl) wls,
               upper(trim(x->>'jc')) || '|' || private.nm(x->>'name') k
          from private.wl_hold_state(v_gp) s cross join lateral jsonb_array_elements(s.no_people) x
         where s.verdict <> 'ok' and coalesce(x->>'jc', '') <> '' and private.nm(x->>'name') <> ''
           and not exists (select 1 from public.wl_holds h where h.gp_id = v_gp and h.wl_no = s.wl and h.action = 'release')
         group by upper(trim(x->>'jc')), private.nm(x->>'name')) p
      left join public.wl_hold_people n on n.gp_id = v_gp and n.person_key = p.k), '[]'::jsonb);
end $$;

-- p_rows = [{ jc, app }] : rows the portal saved after "Check with NPCI" turned them green
create or replace function public.kdesk_abps_mark(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_gp smallint := private.require_kdesk(); v_n int := 0;
begin
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 500 then raise exception 'BAD_INPUT' using errcode = '22023'; end if;
  with m as (
    update public.workers w set abps = true, updated_at = now()
      from (select distinct upper(trim(x->>'jc')) jc, trim(x->>'app') app from jsonb_array_elements(p_rows) x
             where coalesce(x->>'jc', '') <> '' and coalesce(x->>'app', '') <> '') r
     where w.gp_id = v_gp and upper(w.job_card_no) = r.jc and w.applicant_no::text = r.app and w.abps is not true
    returning 1)
  select count(*) into v_n from m;
  if v_n > 0 then
    insert into public.audit_logs (actor_id, gp_id, action, entity, details)
    values (auth.uid(), v_gp, 'kdesk_abps_mark', 'workers', jsonb_build_object('rows', jsonb_array_length(p_rows), 'updated', v_n));
  end if;
  return jsonb_build_object('updated', v_n);
end $$;

revoke all on function public.kdesk_wl_hold_people() from public, anon;
revoke all on function public.kdesk_abps_mark(jsonb) from public, anon;
grant execute on function public.kdesk_wl_hold_people() to authenticated;
grant execute on function public.kdesk_abps_mark(jsonb) to authenticated;

select private.schema_mark(247, 'NPCI run for the people of held IAY wage lists (K-Desk)');
