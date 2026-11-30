-- v243 (2026-11-30): K-Desk "Gram Setu থেকে আনো" panel upgrade (K-Desk v1.34.0).
-- 1) kdesk_list_preview(p_list_ids): the same worker rows as kdesk_list_rows, plus 'acc' (y/p/n/null, see v242),
--    but it does NOT count as a load (no export_count +1, no audit row). K-Desk uses it to show the workers
--    of a list before it is queued. Only the one A/c letter goes out, never the account number.
-- 2) kdesk_list_action(p_list_id, p_action, p_reason):
--      'unlock' = locked -> submitted (K-Desk still sees the list; the supervisor can take it back to edit)
--      'return' = submitted/locked -> draft (back to the supervisor; it leaves K-Desk until submitted again)
--    The reason is kept in audit_logs. Only the kdesk login's own GP. Nothing else changes.
-- Safe to run again.
begin;

create or replace function public.kdesk_list_preview(p_list_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare v_gp smallint := private.require_kdesk(); v_n integer; v_has boolean; v jsonb;
begin
  if coalesce(cardinality(p_list_ids), 0) = 0 or cardinality(p_list_ids) > 200 then
    raise exception 'BAD_INPUT' using errcode = '22023';
  end if;
  select count(*) into v_n from public.demand_lists l
   where l.id = any(p_list_ids) and l.gp_id = v_gp and l.status = 'active' and l.submit_state in ('submitted', 'locked');
  if v_n <> (select count(distinct x) from unnest(p_list_ids) x) then
    raise exception 'LIST_NOT_FOUND' using errcode = '42501';
  end if;
  v_has := private.gp_has_acc(v_gp);
  select coalesce(jsonb_agg(jsonb_build_object(
           'list_id', l.id, 'worker_id', w.id, 'job_card_no', w.job_card_no, 'applicant_no', w.applicant_no,
           'applicant_name', w.applicant_name, 'village_no', w.village_no, 'household_no', w.household_no,
           'eligible', w.eligible, 'ekyc', w.ekyc, 'abps', w.abps, 'worker_active', w.active,
           'acc', private.acc_mark(w.id, v_has))
           order by l.id, w.village_no, w.household_no, w.job_card_no, w.applicant_no), '[]'::jsonb)
    into v
    from public.demand_lists l
    join public.demand_list_items i on i.list_id = l.id
    join public.workers w on w.id = i.worker_id
   where l.id = any(p_list_ids);
  return v;
end $function$;

create or replace function public.kdesk_list_action(p_list_id uuid, p_action text, p_reason text default null)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare v_gp smallint := private.require_kdesk(); v_list public.demand_lists%rowtype;
        v_reason text := nullif(left(trim(coalesce(p_reason, '')), 300), '');
begin
  select * into v_list from public.demand_lists
   where id = p_list_id and gp_id = v_gp and status = 'active' and submit_state in ('submitted', 'locked')
   for update;
  if not found then raise exception 'LIST_NOT_FOUND' using errcode = '42501'; end if;
  if p_action = 'unlock' then
    if v_list.submit_state <> 'locked' then raise exception 'LIST_NOT_LOCKED' using errcode = '22023'; end if;
    update public.demand_lists
       set submit_state = 'submitted', locked_at = null, locked_by = null, version = version + 1, updated_at = now()
     where id = p_list_id returning * into v_list;
  elsif p_action = 'return' then
    update public.demand_lists
       set submit_state = 'draft', submitted_at = null, locked_at = null, locked_by = null,
           version = version + 1, updated_at = now()
     where id = p_list_id returning * into v_list;
  else
    raise exception 'BAD_INPUT' using errcode = '22023';
  end if;
  insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
  values (auth.uid(), v_gp, 'list_' || p_action || '_kdesk', 'demand_lists', p_list_id::text,
          jsonb_build_object('owner', v_list.owner_id, 'work_name', v_list.work_name, 'reason', v_reason));
  return jsonb_build_object('submit_state', v_list.submit_state);
end $function$;

revoke all on function public.kdesk_list_preview(uuid[]) from public, anon;
revoke all on function public.kdesk_list_action(uuid, text, text) from public, anon;
grant execute on function public.kdesk_list_preview(uuid[]) to authenticated;
grant execute on function public.kdesk_list_action(uuid, text, text) to authenticated;

select private.schema_mark(243, 'K-Desk pull panel: list preview + unlock/return');

commit;

notify pgrst, 'reload schema';
