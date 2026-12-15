-- v262 (2026-12-15): "Name as per Aadhaar" next to the Job Card name in the Admin worker popup (Ctrl+K / click a Job Card).
-- Koushik: the Job Card name stays as it is; the Aadhaar name is shown beside it because spellings often differ.
--  * workers.aadhaar_name (text) = the NAME only. Never an Aadhaar number: any value with a digit is dropped.
--  * Worker import (Admin → Data Import) now keeps the file's "Name as per Aadhaar" column (the app sends it in
--    raw.aadhaar_name). Only admin_commit_import changes: after the normal update it fills aadhaar_name for
--    new / changed / unchanged workers. A blank cell never clears a saved name.
--  * The Aadhaar name is NOT part of "changed" (classify is unchanged), so the first import after this does not
--    copy ~80k old rows into worker_history (~40 MB). Rollback of an import does not undo Aadhaar names.
--  * admin_worker_card returns 'aadhaar_name'.
-- Safe to re-run.

alter table public.workers add column if not exists aadhaar_name text;

create or replace function private.import_aadhaar_name(p text)
returns text language sql immutable set search_path to '' as $function$
  select case when v is null or v ~ '[0-9]' or length(v) > 150 then null else v end
  from (select nullif(btrim(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g')), '') as v) t;
$function$;
revoke all on function private.import_aadhaar_name(text) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_commit_import(p_job_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET statement_timeout TO '120s'
AS $function$
declare
  v_uid uuid := private.require_admin_job(p_job_id);
  v_job public.import_jobs%rowtype;
  v_new integer := 0; v_upd integer := 0; v_acc integer := 0; v_deact integer := 0; v_aname integer := 0;
begin
  select * into v_job from public.import_jobs where id = p_job_id for update;
  if not found or v_job.status <> 'staged' or v_job.classified_at is null then
    raise exception 'IMPORT_NOT_READY' using errcode = '22023';
  end if;
  -- one import at a time per GP
  perform pg_advisory_xact_lock(hashtextextended('import:' || v_job.gp_id, 0));

  -- previous values of everything that will change
  insert into public.worker_history (worker_id, import_job_id, old_row)
  select w.id, p_job_id,
         to_jsonb(w) || jsonb_build_object('_account', (select to_jsonb(a) from public.worker_accounts a where a.worker_id = w.id))
  from public.import_staging_rows s join public.workers w on w.id = s.worker_id
  where s.import_job_id = p_job_id and s.is_primary and s.classification = 'updated';

  update public.workers w set
    applicant_name      = coalesce(s.payload->>'applicant_name', w.applicant_name),
    aadhaar_seeded      = coalesce((s.payload->>'aadhaar_seeded')::boolean, w.aadhaar_seeded),
    authentication_done = coalesce((s.payload->>'authentication_done')::boolean, w.authentication_done),
    abps                = coalesce((s.payload->>'abps')::boolean, w.abps),
    ekyc                = coalesce((s.payload->>'ekyc')::boolean, w.ekyc),
    active = true, last_import_job_id = p_job_id, updated_at = now()
  from public.import_staging_rows s
  where s.import_job_id = p_job_id and s.is_primary and s.classification = 'updated' and w.id = s.worker_id;
  get diagnostics v_upd = row_count;

  insert into public.workers (gp_id, job_card_no, applicant_no, applicant_name, aadhaar_seeded,
                              authentication_done, abps, ekyc, created_import_job_id, last_import_job_id)
  select v_job.gp_id, s.job_card_no, s.applicant_no, s.payload->>'applicant_name',
         coalesce((s.payload->>'aadhaar_seeded')::boolean, false),
         coalesce((s.payload->>'authentication_done')::boolean, false),
         coalesce((s.payload->>'abps')::boolean, false),
         coalesce((s.payload->>'ekyc')::boolean, false),
         p_job_id, p_job_id
  from public.import_staging_rows s
  where s.import_job_id = p_job_id and s.is_primary and s.classification = 'new'
  order by s.row_no;
  get diagnostics v_new = row_count;

  update public.import_staging_rows s set worker_id = w.id
    from public.workers w
   where s.import_job_id = p_job_id and s.is_primary and s.classification = 'new'
     and w.gp_id = v_job.gp_id and w.job_card_no = s.job_card_no and w.applicant_no = s.applicant_no;

  -- v262: Name as per Aadhaar (name only, never a number); a blank never clears; not in worker_history
  update public.workers w set aadhaar_name = v.n
    from (select s.worker_id, private.import_aadhaar_name(s.raw->>'aadhaar_name') as n
            from public.import_staging_rows s
           where s.import_job_id = p_job_id and s.is_primary and s.worker_id is not null
             and s.classification in ('new', 'updated', 'unchanged')) v
   where w.id = v.worker_id and v.n is not null and w.aadhaar_name is distinct from v.n;
  get diagnostics v_aname = row_count;

  -- accounts: only when the file has BOTH Account No and IFSC; a blank never deletes
  insert into public.worker_accounts (worker_id, account_no, ifsc, last_import_job_id)
  select s.worker_id, s.payload->>'account_no', s.payload->>'ifsc', p_job_id
  from public.import_staging_rows s
  where s.import_job_id = p_job_id and s.is_primary and s.classification in ('new', 'updated')
    and s.payload ? 'account_no' and s.payload ? 'ifsc'
  on conflict (worker_id) do update
     set account_no = excluded.account_no, ifsc = excluded.ifsc,
         last_import_job_id = excluded.last_import_job_id, updated_at = now()
   where (public.worker_accounts.account_no, public.worker_accounts.ifsc)
         is distinct from (excluded.account_no, excluded.ifsc);
  get diagnostics v_acc = row_count;

  if coalesce((v_job.options->>'deactivate_missing')::boolean, false) then
    insert into public.worker_history (worker_id, import_job_id, old_row)
    select w.id, p_job_id,
           to_jsonb(w) || jsonb_build_object('_account', (select to_jsonb(a) from public.worker_accounts a where a.worker_id = w.id))
    from public.workers w
    where w.gp_id = v_job.gp_id and w.active
      and not exists (select 1 from public.import_staging_rows s
                      where s.import_job_id = p_job_id and s.is_primary and s.worker_id = w.id);
    update public.workers w set active = false, last_import_job_id = p_job_id, updated_at = now()
    where w.gp_id = v_job.gp_id and w.active
      and not exists (select 1 from public.import_staging_rows s
                      where s.import_job_id = p_job_id and s.is_primary and s.worker_id = w.id);
    get diagnostics v_deact = row_count;
  end if;

  update public.import_jobs
     set status = 'committed', committed_at = now(), committed_by = v_uid,
         counts = counts || jsonb_build_object('committed_new', v_new, 'committed_updated', v_upd,
                                               'committed_accounts', v_acc, 'committed_deactivated', v_deact,
                                               'committed_aadhaar_names', v_aname)
   where id = p_job_id;
  insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
  values (v_uid, v_job.gp_id, 'import_committed', 'import_jobs', p_job_id::text,
          jsonb_build_object('new', v_new, 'updated', v_upd, 'accounts', v_acc, 'deactivated', v_deact, 'aadhaar_names', v_aname));
  return jsonb_build_object('new', v_new, 'updated', v_upd, 'accounts', v_acc, 'deactivated', v_deact, 'aadhaar_names', v_aname);
end $function$;

CREATE OR REPLACE FUNCTION public.admin_worker_card(p_gp_id smallint, p_worker_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := private.require_admin_gp(p_gp_id);
  w public.workers;
begin
  select * into w from public.workers where id = p_worker_id and gp_id = p_gp_id;
  if not found then raise exception 'NOT_FOUND' using errcode = '22023'; end if;
  return jsonb_build_object(
    'worker', jsonb_build_object('id', w.id, 'job_card_no', w.job_card_no, 'applicant_no', w.applicant_no, 'name', w.applicant_name,
       'aadhaar_name', w.aadhaar_name,
       'village_no', w.village_no, 'village', (select local_name from public.village_names where gp_id = w.gp_id and village_no = w.village_no),
       'ekyc', w.ekyc, 'abps', w.abps, 'aadhaar_seeded', w.aadhaar_seeded, 'eligible', w.eligible,
       'active', w.active, 'inactive_reason', w.inactive_reason, 'inactive_at', w.inactive_at, 'keep_active', w.keep_active,
       'created_at', w.created_at, 'updated_at', w.updated_at),
    'account', (select jsonb_build_object('account_no', a.account_no, 'ifsc', a.ifsc, 'bank', a.bank_name, 'source', a.source, 'updated_at', a.updated_at)
                  from public.worker_accounts a where a.worker_id = w.id),
    'household', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'applicant_no', x.applicant_no, 'name', x.applicant_name, 'active', x.active) order by x.applicant_no)
                  from public.workers x where x.gp_id = w.gp_id and x.job_card_no = w.job_card_no and x.id <> w.id), '[]'::jsonb),
    'marks', coalesce((select jsonb_agg(jsonb_build_object('reason', m.reason, 'status', m.status, 'note', m.note, 'admin_note', m.admin_note, 'at', m.marked_at) order by m.marked_at desc)
                  from public.worker_marks m where m.worker_id = w.id), '[]'::jsonb),
    'photos', coalesce((select jsonb_agg(jsonb_build_object('status', ph.status, 'at', ph.uploaded_at, 'done_at', ph.done_at, 'reason', ph.return_reason) order by ph.uploaded_at desc)
                  from (select * from public.account_photos where worker_id = w.id order by uploaded_at desc limit 5) ph), '[]'::jsonb),
    'lists', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'work_name', l.work_name, 'work_code', coalesce(r.work_code, l.work_code),
                    'state', l.submit_state, 'list_status', l.status, 'from_date', l.from_date, 'work_days', l.work_days,
                    'username', p.username, 'in_list', i.active,
                    'demand', r.demand_status, 'demand_at', r.demand_at, 'alloc', r.alloc_status, 'alloc_at', r.alloc_at) order by l.updated_at desc)
                  from public.demand_list_items i
                  join public.demand_lists l on l.id = i.list_id
                  left join public.profiles p on p.user_id = l.owner_id
                  left join public.list_item_results r on r.list_id = i.list_id and r.worker_id = i.worker_id
                 where i.worker_id = w.id and l.deleted_at is null), '[]'::jsonb),
    'pba', coalesce((select jsonb_agg(jsonb_build_object('work_code', iw.work_code, 'ben', iw.ben_name, 'status', iw.work_status,
                    'wl_no', iw.wl_no, 'mrs', (select count(*) from public.iay_mrs m where m.work_code = iw.work_code)))
                  from public.iay_works iw where iw.jcn = w.job_card_no), '[]'::jsonb)
  );
end $function$;

select private.schema_mark(262, 'Name as per Aadhaar (name only) from worker import, shown in Admin worker popup');
