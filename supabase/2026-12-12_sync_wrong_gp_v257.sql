-- v257 (2026-12-12): ABPS Sync under the wrong GP's kdesk login must not leave a "held" run.
-- Koushik now runs two GPs (Petla + Gosanimari-I) on one PC. If K-Desk syncs GP B while logged in to
-- Gram Setu as GP A, kdesk_sync_flags already drops GP B's rows (jc_prefix filter), but kdesk_sync_finish
-- compares village NUMBERS only, so every GP A worker in those village numbers looked "missing" and the run
-- was HELD in Admin → 🚫 Portal removed (Apply there would wrongly deactivate GP A workers).
-- Change: when not one active worker matched (seen = 0) the run ends as 'nothing' with a clear note.
-- K-Desk v2.3.2 also stops before sending when the GPs differ; this is the server-side safety net.
-- Only kdesk_sync_finish changes. Safe to run again.

create or replace function public.kdesk_sync_finish(p_run uuid, p_villages integer[], p_complete boolean)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
 set statement_timeout to '60s'
as $function$
declare
  v_gp smallint := private.require_kdesk();
  r public.kdesk_sync_runs; v_scope integer; v_seen integer; v_ids bigint[]; v_miss integer;
  v_limit integer; v_st text; v_n integer := 0; v_note text;
begin
  select * into r from public.kdesk_sync_runs where run_id = p_run for update;
  if not found or r.gp_id <> v_gp then raise exception 'BAD_RUN' using errcode = '22023'; end if;
  if r.status <> 'running' then return jsonb_build_object('status', r.status, 'missing', r.missing, 'deactivated', r.deactivated); end if;

  if not coalesce(p_complete, false) or coalesce(cardinality(p_villages), 0) = 0 then
    v_st := 'partial'; v_note := 'Sync was not complete: nothing was made inactive.';
  else
    select count(*), count(s.worker_id) into v_scope, v_seen
      from public.workers w
      left join private.kdesk_sync_seen s on s.run_id = p_run and s.worker_id = w.id
     where w.gp_id = v_gp and w.active and w.village_no = any (p_villages);
    select coalesce(array_agg(w.id order by w.village_no, w.household_no, w.applicant_no), '{}') into v_ids
      from public.workers w
     where w.gp_id = v_gp and w.active and not w.keep_active and w.village_no = any (p_villages)
       and not exists (select 1 from private.kdesk_sync_seen s where s.run_id = p_run and s.worker_id = w.id);
    v_miss := cardinality(v_ids);
    v_limit := greatest(20, ceil(v_scope * 0.02)::integer);
    if v_miss = 0 then
      v_st := 'nothing';
    elsif v_seen = 0 then
      -- v257: not a single worker of this GP in the sync = another GP's data (wrong kdesk login)
      v_st := 'nothing'; v_miss := 0; v_ids := '{}';
      v_note := 'No worker of this GP matched: the sync was most likely of another GP (wrong kdesk login). Nothing changed.';
    elsif v_seen < v_scope * 0.95 then
      v_st := 'held'; v_note := 'Only ' || v_seen || ' of ' || v_scope || ' active workers matched the portal list: held for the Admin.';
    elsif v_miss > v_limit then
      v_st := 'held'; v_note := v_miss || ' workers missing is more than the safe limit (' || v_limit || '): held for the Admin.';
    else
      v_n := private.portal_missing_apply(v_gp, v_ids);
      v_st := 'applied';
    end if;
  end if;

  update public.kdesk_sync_runs
     set finished_at = now(), villages = p_villages, status = v_st, scope_active = v_scope, missing = v_miss,
         deactivated = v_n, missing_ids = case when v_st = 'held' or v_n > 0 then v_ids[1:20000] end, note = v_note
   where run_id = p_run;
  delete from private.kdesk_sync_seen where run_id = p_run;
  -- leftovers of runs that never finished
  delete from private.kdesk_sync_seen s using public.kdesk_sync_runs x
   where x.run_id = s.run_id and x.status = 'running' and x.started_at < now() - interval '1 day';
  update public.kdesk_sync_runs set status = 'partial', note = 'Never finished.'
   where status = 'running' and started_at < now() - interval '1 day';

  insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
  values (auth.uid(), v_gp, 'portal_missing_' || v_st, 'workers', p_run::text,
          jsonb_build_object('scope', v_scope, 'seen', v_seen, 'missing', v_miss, 'deactivated', v_n, 'villages', p_villages));
  return jsonb_build_object('status', v_st, 'scope', v_scope, 'seen', v_seen, 'missing', v_miss, 'deactivated', v_n,
                            'restored', r.restored, 'note', v_note);
end $function$;

select private.schema_mark(257, 'ABPS Sync of another GP (wrong kdesk login): no held run');
