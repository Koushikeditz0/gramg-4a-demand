-- v241 (2026-11-29): Admin "Master data" Excel — one row per worker with everything Gram Setu
-- already holds: job card, village, Aadhaar STATUS flags (seeded / authentication / eKYC / ABPS —
-- no Aadhaar numbers, they are never collected), bank account + IFSC + bank name, latest
-- Account copy check, latest Expired / Migrant mark.
-- Admin only (private.require_admin_gp: a GP Admin reaches only their own GP; Report viewers
-- and supervisors get NOT_AUTHORIZED). Read only, except one audit_logs line per download.
-- Paged by worker id (p_after) so a big GP (18k+ workers) comes in a few small calls.
-- Safe to run again.
begin;

create or replace function public.admin_master_data(p_gp_id smallint, p_village integer default null,
                                                     p_after bigint default 0, p_limit integer default 4000)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id); v_rows jsonb; v_last bigint;
begin
  if p_gp_id is null then raise exception 'BAD_INPUT' using errcode = '22023'; end if;
  p_limit := least(greatest(coalesce(p_limit, 4000), 1), 5000);
  if coalesce(p_after, 0) = 0 then
    insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
    values (v_uid, p_gp_id, 'master_data_download', 'workers', p_gp_id::text, jsonb_build_object('village', p_village));
  end if;

  with w as (
    select * from public.workers w
     where w.gp_id = p_gp_id and w.id > coalesce(p_after, 0)
       and (p_village is null or w.village_no = p_village)
     order by w.id limit p_limit
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', w.id, 'village_no', w.village_no, 'village_name', vn.local_name,
           'household_no', w.household_no, 'household_suffix', w.household_suffix,
           'job_card_no', w.job_card_no, 'applicant_no', w.applicant_no, 'applicant_name', w.applicant_name,
           'active', w.active, 'inactive_reason', w.inactive_reason, 'inactive_at', w.inactive_at,
           'aadhaar_seeded', w.aadhaar_seeded, 'authentication_done', w.authentication_done,
           'ekyc', w.ekyc, 'abps', w.abps, 'eligible', w.eligible,
           'account_no', a.account_no, 'ifsc', a.ifsc, 'bank_name', a.bank_name,
           'acc_source', a.source, 'acc_updated', a.updated_at,
           'photo_status', ph.status, 'photo_portal', ph.portal_status, 'photo_at', coalesce(ph.done_at, ph.uploaded_at),
           'mark_reason', mk.reason, 'mark_status', mk.status, 'mark_at', mk.marked_at
         ) order by w.id), '[]'::jsonb), max(w.id)
    into v_rows, v_last
    from w
    left join public.worker_accounts a on a.worker_id = w.id
    left join public.village_names vn on vn.gp_id = w.gp_id and vn.village_no = w.village_no
    left join lateral (select p.status, p.portal_status, p.done_at, p.uploaded_at from public.account_photos p
                        where p.worker_id = w.id and p.status <> 'replaced' order by p.uploaded_at desc limit 1) ph on true
    left join lateral (select m.reason, m.status, m.marked_at from public.worker_marks m
                        where m.worker_id = w.id order by m.marked_at desc limit 1) mk on true;

  return jsonb_build_object('rows', v_rows, 'next', case when jsonb_array_length(v_rows) = p_limit then v_last end);
end $$;

revoke all on function public.admin_master_data(smallint, integer, bigint, integer) from public, anon;
grant execute on function public.admin_master_data(smallint, integer, bigint, integer) to authenticated;

select private.schema_mark(241, 'Admin Master data Excel download');

commit;

notify pgrst, 'reload schema';
