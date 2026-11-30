-- v242 (2026-11-30): Supervisor app, New Demand step 2 — "A/c" mark next to eKYC / ABPS.
-- search_households and search_by_name now also return 'acc' per worker:
--   'y' = worker_accounts has Account No AND IFSC
--   'p' = no account yet, but a supervisor sent a passbook photo the Admin has not checked (status 'new')
--   'n' = no account
--   null = this GP has no account data at all (the app then hides the A/c column)
-- Only this one letter goes to the supervisor app; the account number itself never does.
-- Information only: a worker without an account can still be picked (Koushik, 2026-11-30).
-- Everything else in both functions is unchanged. Safe to run again.
begin;

create or replace function private.acc_mark(p_wid bigint, p_has_data boolean)
returns text language sql stable security definer set search_path to '' as $$
  select case
    when not p_has_data then null
    when exists (select 1 from public.worker_accounts a where a.worker_id = p_wid
                  and coalesce(trim(a.account_no), '') <> '' and coalesce(trim(a.ifsc), '') <> '') then 'y'
    when exists (select 1 from public.account_photos p where p.worker_id = p_wid
                  and p.status = 'new' and p.purged_at is null) then 'p'
    else 'n' end
$$;
revoke all on function private.acc_mark(bigint, boolean) from public, anon, authenticated;

create or replace function private.gp_has_acc(p_gp smallint)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (select 1 from public.worker_accounts a join public.workers w on w.id = a.worker_id
                  where w.gp_id = p_gp and coalesce(trim(a.account_no), '') <> '')
$$;
revoke all on function private.gp_has_acc(smallint) from public, anon, authenticated;

create or replace function public.search_by_name(p_query text, p_village integer default null::integer,
                                                 p_limit integer default 50, p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare v_gp smallint := private.require_gp_user(); v_term text := lower(trim(coalesce(p_query, ''))); v jsonb;
        v_has boolean;
begin
  if length(v_term) < 2 then raise exception 'QUERY_TOO_SHORT' using errcode = '22023'; end if;
  v_term := replace(replace(replace(v_term, '\', '\\'), '%', '\%'), '_', '\_');
  v_has := private.gp_has_acc(v_gp);
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'job_card_no', x.job_card_no, 'applicant_no', x.applicant_no, 'applicant_name', x.applicant_name,
           'village_no', x.village_no, 'household_no', x.household_no, 'ekyc', x.ekyc, 'abps', x.abps,
           'aadhaar_seeded', x.aadhaar_seeded, 'authentication_done', x.authentication_done, 'eligible', x.eligible,
           'acc', private.acc_mark(x.id, v_has))
           || coalesce(private.taken_info(x.id, auth.uid()), '{}'::jsonb)
         order by x.applicant_name, x.job_card_no, x.applicant_no), '[]'::jsonb) into v
  from (
    select w.* from public.workers w
    where w.gp_id = v_gp and w.active and lower(w.applicant_name) like '%' || v_term || '%'
      and (p_village is null or w.village_no = p_village)
    order by w.applicant_name, w.job_card_no, w.applicant_no
    limit least(greatest(coalesce(p_limit, 50), 1), 100) offset greatest(coalesce(p_offset, 0), 0)
  ) x;
  return v;
end $function$;

create or replace function public.search_households(p_villages integer[], p_households integer[])
returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare v_gp smallint := private.require_gp_user(); v jsonb; v_has boolean;
begin
  if coalesce(cardinality(p_villages), 0) <> coalesce(cardinality(p_households), 0) then
    raise exception 'BAD_INPUT' using errcode = '22023';
  end if;
  if coalesce(cardinality(p_villages), 0) > 500 then
    raise exception 'TOO_MANY_JOB_CARDS' using errcode = '22023', hint = 'একবারে সর্বোচ্চ ৫০০টি Job Card search করা যায়।';
  end if;
  v_has := private.gp_has_acc(v_gp);
  with q as (
    select t.v, t.h, min(t.o)::integer as ord
    from unnest(p_villages, p_households) with ordinality as t(v, h, o) group by t.v, t.h
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'ord', q.ord, 'id', w.id, 'job_card_no', w.job_card_no, 'applicant_no', w.applicant_no,
           'applicant_name', w.applicant_name, 'village_no', w.village_no, 'household_no', w.household_no,
           'ekyc', w.ekyc, 'abps', w.abps, 'aadhaar_seeded', w.aadhaar_seeded,
           'authentication_done', w.authentication_done, 'eligible', w.eligible,
           'acc', private.acc_mark(w.id, v_has))
           || coalesce(private.taken_info(w.id, auth.uid()), '{}'::jsonb)
         order by q.ord, w.job_card_no, w.applicant_no), '[]'::jsonb) into v
  from q join public.workers w on w.gp_id = v_gp and w.village_no = q.v and w.household_no = q.h and w.active;
  return v;
end $function$;

select private.schema_mark(242, 'Supervisor app A/c mark in worker search');

commit;

notify pgrst, 'reload schema';
