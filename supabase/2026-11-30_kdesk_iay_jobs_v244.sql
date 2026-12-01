-- v244 (2026-11-30): K-Desk "📥 IAY job" panel clean-up (K-Desk v1.35.0).
-- 1) kdesk_iay_jobs(p_kind): same list as before, plus 'done_n' (rows K-Desk has reported a result for)
--    and 'updated_at', so K-Desk can say "taken, no result yet" or "partly done 5/15".
-- 2) kdesk_iay_job_preview(p_id): the job's rows + results, read only. It does NOT mark the job as taken.
-- 3) kdesk_iay_job_close(p_id, p_action):
--      'done'   = the work was finished on the portal another way; the job leaves K-Desk as Done
--      'cancel' = not needed any more; the job leaves K-Desk as Cancelled (same as the Admin's Cancel)
--    Only queued/running jobs of the kdesk login's own GP. Kept in audit_logs. Nothing else changes.
-- Safe to run again.
begin;

create or replace function public.kdesk_iay_jobs(p_kind text)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_p text := private.iay_kdesk_prefix();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'title', title, 'total', total, 'status', status,
                     'ok', ok, 'failed', failed, 'skipped', skipped, 'created_at', created_at, 'picked_at', picked_at,
                     'updated_at', updated_at, 'done_n', (select count(*) from jsonb_object_keys(results))) order by created_at desc)
                     from public.iay_jobs where jc_prefix = v_p and kind = p_kind and status in ('queued', 'running')), '[]'::jsonb);
end $$;

create or replace function public.kdesk_iay_job_preview(p_id bigint)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_p text := private.iay_kdesk_prefix(); j public.iay_jobs%rowtype;
begin
  select * into j from public.iay_jobs where id = p_id and jc_prefix = v_p;
  if not found then raise exception 'JOB_NOT_FOUND'; end if;
  return jsonb_build_object('id', j.id, 'kind', j.kind, 'status', j.status, 'items', j.items, 'results', j.results);
end $$;

create or replace function public.kdesk_iay_job_close(p_id bigint, p_action text)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_p text := private.iay_kdesk_prefix(); j public.iay_jobs%rowtype;
begin
  if p_action not in ('done', 'cancel') then raise exception 'BAD_INPUT' using errcode = '22023'; end if;
  select * into j from public.iay_jobs where id = p_id and jc_prefix = v_p and status in ('queued', 'running') for update;
  if not found then raise exception 'JOB_NOT_FOUND'; end if;
  update public.iay_jobs
     set status = case when p_action = 'done' then 'done' else 'cancelled' end,
         done_at = case when p_action = 'done' then coalesce(done_at, now()) else done_at end,
         updated_at = now()
   where id = p_id;
  insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
  values (auth.uid(), (select id from public.gram_panchayats where jc_prefix = v_p), 'iay_job_' || p_action || '_kdesk', 'iay_jobs', p_id::text,
          jsonb_build_object('kind', j.kind, 'title', j.title, 'total', j.total,
                             'reported', (select count(*) from jsonb_object_keys(j.results)), 'was', j.status));
  return jsonb_build_object('status', case when p_action = 'done' then 'done' else 'cancelled' end);
end $$;

revoke all on function public.kdesk_iay_job_preview(bigint) from public, anon;
revoke all on function public.kdesk_iay_job_close(bigint, text) from public, anon;
grant execute on function public.kdesk_iay_job_preview(bigint) to authenticated;
grant execute on function public.kdesk_iay_job_close(bigint, text) to authenticated;

select private.schema_mark(244, 'K-Desk IAY job panel: progress, preview, close');

commit;

notify pgrst, 'reload schema';
