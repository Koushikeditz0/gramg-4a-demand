-- =====================================================================
-- Gram Setu SQL v285 — ABPS Sync → Job Card Register + MIS Mobile Sync
--
-- 1. When K-Desk ABPS Sync runs (kdesk_sync_flags), any Job Card / applicant
--    missing from the GP's Job Card Register (only if baseline already exists)
--    is auto-added with details_pending = true and logged in jc_register_events.
--    Later, one full Register sync / upload fills Caste, Issue/Verified dates
--    and clears details_pending without touching Gram Setu mobile edits.
--
-- 2. MIS Mobile Sync (UpdAppMobileNo.aspx):
--    - kdesk_jc_mobile_sync: fills ONLY blank mobile_no with src = 'mis',
--      never overwrites 'admin' or 'viewer', skips cross-JC duplicates.
--    - kdesk_jc_mobile_pending: lists Gram Setu-edited numbers not yet pushed
--      to the portal so K-Desk can pre-fill UpdAppMobileNo.aspx safely.
--    - kdesk_jc_mobile_mark_pushed: marks those numbers pushed after confirmation.
--
-- 3. Admin summary adds pending_details, mobile_mis, mobile_gramsetu,
--    mobile_pending_push (and fixes caste breakdown to join jc_register_cards).
--
-- Safe to run after v284. Safe to run again.
-- =====================================================================

begin;

-- ---------- 1) Schema additions ----------
alter table public.jc_register_members
  add column if not exists details_pending boolean not null default false,
  add column if not exists mobile_pushed_at timestamptz;

create index if not exists jc_register_members_gp_pending
  on public.jc_register_members (gp_id)
  where details_pending and not is_deleted;

-- ---------- 2) Normalize JC key (pads/strips leading zeros on household no) ----------
create or replace function private.jc_base_key(p text)
returns text language sql immutable set search_path to '' as $$
  select upper(regexp_replace(regexp_replace(btrim(coalesce(p, '')), '\s+', '', 'g'), '/0*([0-9]+)', '/\1'))
$$;
revoke all on function private.jc_base_key(text) from public, anon, authenticated;

-- ---------- 3) Updated Register Sync impl (clears details_pending) ----------
create or replace function private.jc_register_sync_impl(
  p_gp smallint,
  p_rows jsonb,
  p_run_id uuid default null,
  p_is_baseline boolean default false
)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_gp smallint := p_gp;
  v_run uuid := coalesce(p_run_id, gen_random_uuid());
  v_has_data boolean;
  r jsonb;
  v_jc text; v_key text; v_head text; v_caste text; v_name text; v_nnorm text;
  v_father text; v_gender text; v_age smallint; v_applied date; v_issued date;
  v_verified date; v_rem text; v_del boolean; v_del_date date; v_del_reason text;
  v_dis boolean; v_min boolean; v_mob text; v_rel text; v_rm text[];
  v_card public.jc_register_cards%rowtype;
  v_mem public.jc_register_members%rowtype;
  v_new_card boolean; v_kind text;
  v_cards_up int := 0; v_mems_up int := 0; v_events int := 0; v_skip int := 0;
begin
  if jsonb_typeof(coalesce(p_rows, '[]'::jsonb)) <> 'array' then
    raise exception 'BAD_INPUT' using errcode = '22023';
  end if;
  if jsonb_array_length(p_rows) > 2500 then
    raise exception 'TOO_MANY_ROWS' using errcode = '22023';
  end if;

  -- v284: the first upload of a GP is sent in many 1,000-row chunks. Only chunk 1 found the
  -- register empty, so chunks 2..N were wrongly logged as New JC / Add Applicant. Now the run id
  -- of the first upload is remembered and every chunk of that run stays Baseline.
  select exists(select 1 from public.jc_register_cards where gp_id = v_gp) into v_has_data;
  if not v_has_data then
    insert into private.jc_register_baseline_runs (run_id, gp_id) values (v_run, v_gp) on conflict do nothing;
  end if;
  if p_is_baseline or not v_has_data
     or exists (select 1 from private.jc_register_baseline_runs b where b.run_id = v_run and b.gp_id = v_gp) then
    p_is_baseline := true;
  end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    v_jc := left(btrim(coalesce(r->>'jc', '')), 80);
    v_name := left(btrim(regexp_replace(coalesce(r->>'name', ''), '\*+$', '')), 120);
    if v_jc = '' or v_name = '' then v_skip := v_skip + 1; continue; end if;

    v_key := upper(v_jc);
    v_nnorm := lower(regexp_replace(v_name, '\s+', ' ', 'g'));
    v_head := nullif(left(btrim(regexp_replace(coalesce(r->>'head', ''), '\*+$', '')), 120), '');
    v_caste := nullif(upper(left(btrim(coalesce(r->>'caste', '')), 20)), '');
    v_father := nullif(left(btrim(coalesce(r->>'father', '')), 120), '');
    v_gender := nullif(upper(left(btrim(coalesce(r->>'gender', '')), 1)), '');
    if v_gender not in ('M', 'F', 'T', 'O') then v_gender := null; end if;
    v_age := case when coalesce(r->>'age', '') ~ '^\d{1,3}$' then least((r->>'age')::int, 150)::smallint else null end;
    v_applied := private.jc_parse_dmy(r->>'applied');
    v_issued := private.jc_parse_dmy(r->>'issued');
    v_verified := private.jc_parse_dmy(r->>'verified');
    v_rem := nullif(left(btrim(coalesce(r->>'remarks', '')), 400), '');
    v_dis := upper(btrim(coalesce(r->>'disabled', ''))) in ('Y', 'YES', 'TRUE', '1');
    v_min := upper(btrim(coalesce(r->>'minority', ''))) in ('Y', 'YES', 'TRUE', '1');
    v_mob := private.jc_clean_mobile(r->>'mobile');
    v_rel := private.jc_clean_relation(r->>'mobile_belongs_to');

    -- Parse deletion from '*' / explicit flag / "Deleted w.e.f. DD/MM/YYYY; Reason: ..."
    v_del := coalesce((r->>'deleted')::boolean, false)
             or coalesce(r->>'name', '') ~ '\*$'
             or coalesce(v_rem, '') ~* '^deleted\b';
    v_del_date := private.jc_parse_dmy(r->>'del_date');
    v_del_reason := nullif(left(btrim(coalesce(r->>'del_reason', '')), 240), '');
    if v_rem is not null and (v_del_date is null or v_del_reason is null) then
      v_rm := regexp_match(v_rem, 'Deleted\s+w\.e\.f\.\s*(\d{1,2}/\d{1,2}/\d{4})(?:\s*;\s*Reason:\s*(.*))?', 'i');
      if v_rm is not null then
        v_del := true;
        if v_del_date is null then v_del_date := private.jc_parse_dmy(v_rm[1]); end if;
        if v_del_reason is null then v_del_reason := nullif(left(btrim(coalesce(v_rm[2], '')), 240), ''); end if;
      end if;
    end if;

    -- Upsert card
    select * into v_card from public.jc_register_cards where gp_id = v_gp and jc_key = v_key;
    if not found then
      select * into v_card from public.jc_register_cards
       where gp_id = v_gp and private.jc_base_key(jc_key) = private.jc_base_key(v_key)
       limit 1;
      if found then v_key := v_card.jc_key; end if;
    end if;
    v_new_card := not found;
    if v_new_card then
      insert into public.jc_register_cards (gp_id, job_card_no, jc_key, head_name, caste, issue_date, verified_date)
      values (v_gp, v_jc, v_key, v_head, v_caste, v_issued, v_verified);
      v_cards_up := v_cards_up + 1;
      if not p_is_baseline then
        insert into public.jc_register_events (gp_id, event_type, job_card_no, member_name, detail, event_date, sync_run_id)
        values (v_gp, 'new_jc', v_jc, v_head, coalesce(v_caste, ''), coalesce(v_issued, current_date), v_run);
        v_events := v_events + 1;
      end if;
    else
      if not p_is_baseline and v_caste is not null and v_card.caste is not null and v_card.caste <> v_caste then
        insert into public.jc_register_events (gp_id, event_type, job_card_no, member_name, detail, event_date, sync_run_id)
        values (v_gp, 'caste_changed', v_jc, v_card.head_name, v_card.caste || ' → ' || v_caste, current_date, v_run);
        v_events := v_events + 1;
      end if;
      update public.jc_register_cards
         set head_name     = coalesce(v_head, head_name),
             caste         = coalesce(v_caste, caste),
             issue_date    = coalesce(v_issued, issue_date),
             verified_date = coalesce(v_verified, verified_date),
             last_seen_at  = now(),
             updated_at    = now()
       where gp_id = v_gp and jc_key = v_key;
    end if;

    -- Upsert member
    select * into v_mem
      from public.jc_register_members
     where gp_id = v_gp and jc_key = v_key and name_norm = v_nnorm and coalesce(gender, '') = coalesce(v_gender, '');

    if not found then
      v_kind := case when p_is_baseline then 'baseline' when v_new_card then 'new_jc' else 'add_applicant' end;
      insert into public.jc_register_members (
        gp_id, job_card_no, jc_key, member_name, name_norm, father_name, gender, age,
        applied_date, issue_date, remarks, is_deleted, deleted_date, deleted_reason,
        disabled, minority, verified_date, mobile_no, mobile_belongs_to, mobile_src, mobile_updated_at, entry_kind
      ) values (
        v_gp, v_jc, v_key, v_name, v_nnorm, v_father, v_gender, v_age,
        v_applied, v_issued, v_rem, v_del, v_del_date, v_del_reason,
        v_dis, v_min, v_verified,
        case when v_del then null else v_mob end,
        case when not v_del and v_mob is not null then v_rel else null end,
        case when not v_del and v_mob is not null then 'mis' else null end,
        case when not v_del and v_mob is not null then now() else null end,
        v_kind
      );
      v_mems_up := v_mems_up + 1;
      if not p_is_baseline then
        if v_del then
          insert into public.jc_register_events (gp_id, event_type, job_card_no, member_name, detail, event_date, sync_run_id)
          values (v_gp, 'deleted_member', v_jc, v_name, coalesce(v_del_reason, v_rem), coalesce(v_del_date, current_date), v_run);
          v_events := v_events + 1;
        elsif v_kind = 'add_applicant' then
          insert into public.jc_register_events (gp_id, event_type, job_card_no, member_name, detail, event_date, sync_run_id)
          values (v_gp, 'add_applicant', v_jc, v_name, coalesce(v_gender, ''), coalesce(v_applied, current_date), v_run);
          v_events := v_events + 1;
        end if;
      end if;
    else
      if not p_is_baseline and v_mem.is_deleted is distinct from v_del then
        if v_del then
          insert into public.jc_register_events (gp_id, event_type, job_card_no, member_name, detail, event_date, sync_run_id)
          values (v_gp, 'deleted_member', v_jc, v_name, coalesce(v_del_reason, v_rem), coalesce(v_del_date, current_date), v_run);
        else
          insert into public.jc_register_events (gp_id, event_type, job_card_no, member_name, detail, event_date, sync_run_id)
          values (v_gp, 'restored_member', v_jc, v_name, 'Restored on portal', current_date, v_run);
        end if;
        v_events := v_events + 1;
      end if;
      update public.jc_register_members
         set father_name       = coalesce(v_father, father_name),
             age               = coalesce(v_age, age),
             applied_date      = coalesce(v_applied, applied_date),
             issue_date        = coalesce(v_issued, issue_date),
             remarks           = v_rem,
             is_deleted        = v_del,
             deleted_date      = case when v_del then coalesce(v_del_date, deleted_date) else null end,
             deleted_reason    = case when v_del then coalesce(v_del_reason, deleted_reason) else null end,
             disabled          = v_dis,
             minority          = v_min,
             verified_date     = coalesce(v_verified, verified_date),
             -- Deleted member: auto-clear mobile so number is freed for reuse
             -- Active member: MIS only fills blank mobile_no (never overwrites 'admin' or 'viewer')
             mobile_no         = case when v_del then null when mobile_no is null and v_mob is not null then v_mob else mobile_no end,
             mobile_belongs_to = case when v_del then null when mobile_no is null and v_mob is not null then v_rel else mobile_belongs_to end,
             mobile_src        = case when v_del then null when mobile_no is null and v_mob is not null then 'mis' else mobile_src end,
             mobile_updated_at = case when v_del then null when mobile_no is null and v_mob is not null then now() else mobile_updated_at end,
             details_pending   = false,
             last_seen_at      = now(),
             updated_at        = now()
       where id = v_mem.id;
      v_mems_up := v_mems_up + 1;
    end if;
  end loop;

  -- Refresh card-level status for Job Cards touched in this chunk
  update public.jc_register_cards c
     set is_deleted = not exists (
           select 1 from public.jc_register_members m
            where m.gp_id = c.gp_id and m.jc_key = c.jc_key and not m.is_deleted
         ),
         deleted_date = (
           select max(m.deleted_date) from public.jc_register_members m
            where m.gp_id = c.gp_id and m.jc_key = c.jc_key and m.is_deleted
         )
   where c.gp_id = v_gp
     and c.jc_key in (select distinct upper(btrim(x->>'jc')) from jsonb_array_elements(p_rows) x where btrim(coalesce(x->>'jc', '')) <> '');

  return jsonb_build_object(
    'ok', true, 'run_id', v_run, 'baseline', p_is_baseline,
    'cards_added', v_cards_up, 'members_synced', v_mems_up, 'events', v_events, 'skipped', v_skip
  );
end $$;

-- ---------- 4) Helper: add missing JCs/applicants seen in ABPS Sync ----------
create or replace function private.jc_register_from_abps(
  p_gp smallint,
  p_rows jsonb,
  p_run uuid default null
)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_prefix text;
  v_run uuid := coalesce(p_run, gen_random_uuid());
  v_has_data boolean;
  r record;
  v_card public.jc_register_cards%rowtype;
  v_jc_key text;
  v_jc_no text;
  v_new_cards int := 0;
  v_new_mems int := 0;
begin
  -- Only run after the GP has done its initial baseline upload
  select exists(select 1 from public.jc_register_cards where gp_id = p_gp) into v_has_data;
  if not v_has_data then
    return jsonb_build_object('jc_new_cards', 0, 'jc_new_members', 0, 'skipped_no_baseline', true);
  end if;

  select jc_prefix into v_prefix from public.gram_panchayats where id = p_gp;

  for r in
    select distinct
      private.jc_base_key(x->>'c') as bkey,
      upper(btrim(x->>'c')) as jc_raw,
      btrim(regexp_replace(coalesce(x->>'n', ''), '\s+', ' ', 'g')) as raw_name,
      lower(btrim(regexp_replace(coalesce(x->>'n', ''), '\s+', ' ', 'g'))) as nnorm
    from jsonb_array_elements(p_rows) x
    where left(private.norm_card(x->>'c'), 13) = v_prefix
      and btrim(coalesce(x->>'n', '')) <> ''
      and private.norm_card(x->>'c') ~ '^WB-[0-9]{2}-[0-9]{3}-[0-9]{3}-[0-9]{3}/[0-9]+(-[A-Z])?$'
  loop
    select * into v_card
      from public.jc_register_cards c
     where c.gp_id = p_gp and private.jc_base_key(c.jc_key) = r.bkey
     limit 1;

    if not found then
      v_jc_key := left(r.jc_raw, 80);
      v_jc_no  := left(r.jc_raw, 80);
      insert into public.jc_register_cards (gp_id, job_card_no, jc_key, head_name)
      values (p_gp, v_jc_no, v_jc_key, left(r.raw_name, 120))
      on conflict (gp_id, jc_key) do nothing;
      if found then
        v_new_cards := v_new_cards + 1;
        insert into public.jc_register_events (gp_id, event_type, job_card_no, member_name, detail, event_date, sync_run_id)
        values (p_gp, 'new_jc', v_jc_no, left(r.raw_name, 120), 'From ABPS Sync (pending details)', current_date, v_run);
      end if;

      insert into public.jc_register_members (
        gp_id, job_card_no, jc_key, member_name, name_norm, entry_kind, details_pending
      ) values (
        p_gp, v_jc_no, v_jc_key, left(r.raw_name, 120), r.nnorm, 'new_jc', true
      ) on conflict do nothing;
      if found then
        v_new_mems := v_new_mems + 1;
      end if;
    else
      if not exists (
        select 1 from public.jc_register_members m
         where m.gp_id = p_gp
           and private.jc_base_key(m.jc_key) = r.bkey
           and m.name_norm = r.nnorm
      ) then
        insert into public.jc_register_members (
          gp_id, job_card_no, jc_key, member_name, name_norm, entry_kind, details_pending
        ) values (
          p_gp, v_card.job_card_no, v_card.jc_key, left(r.raw_name, 120), r.nnorm, 'add_applicant', true
        ) on conflict do nothing;
        if found then
          v_new_mems := v_new_mems + 1;
          insert into public.jc_register_events (gp_id, event_type, job_card_no, member_name, detail, event_date, sync_run_id)
          values (p_gp, 'add_applicant', v_card.job_card_no, left(r.raw_name, 120), 'From ABPS Sync (pending details)', current_date, v_run);
        end if;
      end if;
    end if;
  end loop;

  return jsonb_build_object('jc_new_cards', v_new_cards, 'jc_new_members', v_new_mems);
end $$;
revoke all on function private.jc_register_from_abps(smallint, jsonb, uuid) from public, anon, authenticated;

-- ---------- 5) kdesk_sync_flags: v226 + ABPS→Register auto-detect ----------
create or replace function public.kdesk_sync_flags(p_rows jsonb, p_run uuid default null)
 returns jsonb
 language plpgsql security definer
 set search_path to ''
 set statement_timeout to '60s'
as $function$
declare
  v_gp smallint := private.require_kdesk();
  v_prefix text; v_in integer; v_matched integer; v_changed integer; v_changes jsonb;
  v_run_gp smallint; v_run_st text; v_back integer := 0; v_new integer := 0;
  v_jc jsonb := '{}'::jsonb;
begin
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 or jsonb_array_length(p_rows) > 6000 then
    raise exception 'BAD_INPUT' using errcode = '22023';
  end if;
  if p_run is not null then
    insert into public.kdesk_sync_runs (run_id, gp_id) values (p_run, v_gp) on conflict (run_id) do nothing;
    select gp_id, status into v_run_gp, v_run_st from public.kdesk_sync_runs where run_id = p_run;
    if v_run_gp <> v_gp or v_run_st <> 'running' then raise exception 'BAD_RUN' using errcode = '22023'; end if;
  end if;
  select jc_prefix into v_prefix from public.gram_panchayats where id = v_gp;
  v_in := jsonb_array_length(p_rows);

  create temp table if not exists kd_sync_in2 (card text, app integer, name text, raw_name text, s boolean, u boolean, b boolean, e boolean, matched boolean) on commit drop;
  truncate kd_sync_in2;
  insert into kd_sync_in2
  select private.norm_card(x->>'c'),
         case when (x->>'a') ~ '^[0-9]{1,4}$' then (x->>'a')::integer end,
         lower(btrim(regexp_replace(coalesce(x->>'n', ''), '\s+', ' ', 'g'))),
         btrim(regexp_replace(coalesce(x->>'n', ''), '\s+', ' ', 'g')),
         (x->>'s') = '1', (x->>'u') = '1', (x->>'b') = '1', (x->>'e') = '1', false
  from jsonb_array_elements(p_rows) x
  where left(private.norm_card(x->>'c'), 13) = v_prefix;
  analyze kd_sync_in2;

  create temp table if not exists kd_sync_m (worker_id bigint primary key, s boolean, u boolean, b boolean, e boolean) on commit drop;
  truncate kd_sync_m;
  insert into kd_sync_m
  select distinct on (w.id) w.id, i.s, i.u, i.b, i.e
  from kd_sync_in2 i
  join public.workers w on w.gp_id = v_gp and private.norm_card(w.job_card_no) = i.card
   and ((i.app is not null and w.applicant_no = i.app)
     or (i.app is null and i.name <> '' and lower(btrim(regexp_replace(coalesce(w.applicant_name, ''), '\s+', ' ', 'g'))) = i.name
         and (select count(*) from kd_sync_in2 j where j.card = i.card and j.app is null and j.name = i.name) = 1))
  order by w.id;
  get diagnostics v_matched = row_count;

  with ch as (
    update public.workers w
       set aadhaar_seeded = m.s, authentication_done = m.u, abps = m.b, ekyc = m.e, updated_at = now()
      from kd_sync_m m
     where w.id = m.worker_id
       and (w.aadhaar_seeded, w.authentication_done, w.abps, w.ekyc) is distinct from (m.s, m.u, m.b, m.e)
    returning w.id, w.job_card_no, w.applicant_no, m.b, m.e)
  select count(*), coalesce(jsonb_agg(jsonb_build_object('jc', job_card_no, 'app', applicant_no, 'abps', b, 'ekyc', e)), '[]'::jsonb)
    into v_changed, v_changes from ch;

  if p_run is not null then
    insert into private.kdesk_sync_seen (run_id, worker_id) select p_run, worker_id from kd_sync_m on conflict do nothing;
    update public.workers w set active = true, inactive_reason = null, inactive_at = null, updated_at = now()
      from kd_sync_m m
     where w.id = m.worker_id and not w.active and w.inactive_reason = 'portal_missing';
    get diagnostics v_back = row_count;
    update public.kdesk_sync_runs set rows_in = rows_in + v_in, matched = matched + v_matched, restored = restored + v_back
     where run_id = p_run;
  end if;

  with nw as (
    insert into public.portal_new_workers as t (gp_id, job_card_no, applicant_no, applicant_name, aadhaar_seeded, authentication_done, abps, ekyc)
    select distinct on (i.card, i.app) v_gp, i.card, i.app, left(i.raw_name, 150), i.s, i.u, i.b, i.e
      from kd_sync_in2 i
     where i.app between 1 and 9999 and i.raw_name <> ''
       and i.card ~ '^WB-[0-9]{2}-[0-9]{3}-[0-9]{3}-[0-9]{3}/[0-9]+(-[A-Z])?$'
       and not exists (select 1 from public.workers w
                        where w.gp_id = v_gp and w.applicant_no = i.app and private.norm_card(w.job_card_no) = i.card)
     order by i.card, i.app
    on conflict (gp_id, job_card_no, applicant_no) do update
       set applicant_name = excluded.applicant_name, aadhaar_seeded = excluded.aadhaar_seeded,
           authentication_done = excluded.authentication_done, abps = excluded.abps, ekyc = excluded.ekyc,
           last_seen = now()
     where t.status = 'new'
    returning 1)
  select count(*) into v_new from nw;

  -- v285: mirror missing Job Cards / applicants into Job Card Register (safe-wrapped)
  begin
    v_jc := private.jc_register_from_abps(v_gp, p_rows, p_run);
  exception when others then
    v_jc := jsonb_build_object('jc_error', sqlerrm);
  end;

  insert into public.audit_logs (actor_id, gp_id, action, entity, details)
  values (auth.uid(), v_gp, 'flags_synced_kdesk', 'workers',
          jsonb_build_object('rows_in', v_in, 'matched', v_matched, 'changed', v_changed, 'run', p_run, 'restored', v_back, 'new_found', v_new,
                             'jc_new_cards', coalesce((v_jc->>'jc_new_cards')::int, 0),
                             'jc_new_members', coalesce((v_jc->>'jc_new_members')::int, 0),
                             'changes', (select coalesce(jsonb_agg(c), '[]'::jsonb) from (select c from jsonb_array_elements(v_changes) c limit 2000) t)));
  return jsonb_build_object(
    'rows_in', v_in, 'matched', v_matched, 'changed', v_changed,
    'restored', v_back, 'new_found', v_new,
    'jc_new_cards', coalesce((v_jc->>'jc_new_cards')::int, 0),
    'jc_new_members', coalesce((v_jc->>'jc_new_members')::int, 0)
  );
end $function$;
revoke all on function public.kdesk_sync_flags(jsonb, uuid) from public, anon;
grant execute on function public.kdesk_sync_flags(jsonb, uuid) to authenticated;

-- ---------- 6) Lookup helper: include details_pending & mobile_pushed_at ----------
create or replace function private.jc_register_lookup_rows(p_gp smallint, p_q text)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_q text := btrim(coalesce(p_q, '')); v_mob text; v_keys text[];
begin
  if char_length(v_q) < 2 then return '[]'::jsonb; end if;
  v_mob := private.jc_clean_mobile(v_q);
  select array_agg(k) into v_keys from (
    select distinct jc_key as k
      from (
        select c.jc_key from public.jc_register_cards c
         where c.gp_id = p_gp and (c.jc_key ilike '%' || upper(v_q) || '%' or coalesce(c.head_name, '') ilike '%' || v_q || '%')
        union
        select m.jc_key from public.jc_register_members m
         where m.gp_id = p_gp and (
           m.name_norm ilike '%' || lower(v_q) || '%'
           or (v_mob is not null and m.mobile_no = v_mob)
         )
      ) u
    order by jc_key
    limit 20
  ) s;
  if v_keys is null or array_length(v_keys, 1) is null then return '[]'::jsonb; end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'job_card_no', c.job_card_no,
      'head_name', c.head_name,
      'caste', c.caste,
      'issue_date', c.issue_date,
      'verified_date', c.verified_date,
      'is_deleted', c.is_deleted,
      'deleted_date', c.deleted_date,
      'last_seen_at', c.last_seen_at,
      'members', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', m.id,
          'name', m.member_name,
          'father_name', m.father_name,
          'gender', m.gender,
          'age', m.age,
          'applied_date', m.applied_date,
          'issue_date', m.issue_date,
          'is_deleted', m.is_deleted,
          'deleted_date', m.deleted_date,
          'deleted_reason', m.deleted_reason,
          'disabled', m.disabled,
          'minority', m.minority,
          'mobile_no', m.mobile_no,
          'mobile_belongs_to', m.mobile_belongs_to,
          'mobile_src', m.mobile_src,
          'details_pending', m.details_pending,
          'entry_kind', case when m.entry_kind = 'baseline' then null else m.entry_kind end
        ) order by m.is_deleted asc, m.id asc)
        from public.jc_register_members m
        where m.gp_id = c.gp_id and m.jc_key = c.jc_key
      ), '[]'::jsonb)
    ) order by c.jc_key)
    from public.jc_register_cards c
    where c.gp_id = p_gp and c.jc_key = any(v_keys)
  ), '[]'::jsonb);
end $$;

-- ---------- 7) Admin Summary: pending details + mobile breakdown ----------
create or replace function public.admin_jc_register_summary(p_gp_id smallint)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  perform private.require_admin_gp(p_gp_id);
  return jsonb_build_object(
    'cards', (select count(*) from public.jc_register_cards where gp_id = p_gp_id),
    'cards_active', (select count(*) from public.jc_register_cards where gp_id = p_gp_id and not is_deleted),
    'members_active', (select count(*) from public.jc_register_members where gp_id = p_gp_id and not is_deleted),
    'members_deleted', (select count(*) from public.jc_register_members where gp_id = p_gp_id and is_deleted),
    'with_mobile', (select count(*) from public.jc_register_members where gp_id = p_gp_id and not is_deleted and mobile_no is not null),
    'pending_details', (select count(*) from public.jc_register_members where gp_id = p_gp_id and not is_deleted and details_pending),
    'mobile_mis', (select count(*) from public.jc_register_members where gp_id = p_gp_id and not is_deleted and mobile_no is not null and mobile_src = 'mis'),
    'mobile_gramsetu', (select count(*) from public.jc_register_members where gp_id = p_gp_id and not is_deleted and mobile_no is not null and mobile_src in ('admin', 'viewer')),
    'mobile_pending_push', (select count(*) from public.jc_register_members where gp_id = p_gp_id and not is_deleted and mobile_no is not null and mobile_src in ('admin', 'viewer') and (mobile_pushed_at is null or mobile_updated_at > mobile_pushed_at)),
    'caste', coalesce((
      select jsonb_object_agg(coalesce(c.caste, 'UNKNOWN'), q.cnt)
      from (select jc_key, count(*) as cnt from public.jc_register_members where gp_id = p_gp_id and not is_deleted group by jc_key) q
      left join public.jc_register_cards c on c.gp_id = p_gp_id and c.jc_key = q.jc_key
    ), '{}'::jsonb),
    'last_sync', (select max(last_seen_at) from public.jc_register_cards where gp_id = p_gp_id),
    'events', coalesce((
      select jsonb_object_agg(event_type, cnt)
      from (select event_type, count(*) as cnt from public.jc_register_events where gp_id = p_gp_id group by event_type) e
    ), '{}'::jsonb)
  );
end $$;

-- ---------- 8) MIS Mobile Sync (UpdAppMobileNo.aspx → Gram Setu) ----------
create or replace function public.kdesk_jc_mobile_sync(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_gp smallint := private.require_kdesk();
  v_in int := 0; v_filled int := 0; v_same int := 0;
  v_kept int := 0; v_conflicts int := 0; v_unmatched int := 0; v_skip int := 0;
  r jsonb;
  v_jc text; v_bkey text; v_name text; v_nnorm text; v_mob text; v_rel text;
  v_m public.jc_register_members%rowtype;
begin
  if jsonb_typeof(coalesce(p_rows, '[]'::jsonb)) <> 'array' then
    raise exception 'BAD_INPUT' using errcode = '22023';
  end if;
  v_in := jsonb_array_length(p_rows);
  if v_in > 2500 then
    raise exception 'TOO_MANY_ROWS' using errcode = '22023';
  end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    v_jc := btrim(coalesce(r->>'jc', ''));
    v_name := btrim(regexp_replace(coalesce(r->>'name', ''), '\s+', ' ', 'g'));
    v_mob := private.jc_clean_mobile(r->>'mobile');
    v_rel := private.jc_clean_relation(r->>'rel');
    if v_jc = '' or v_name = '' or v_mob is null then
      v_skip := v_skip + 1;
      continue;
    end if;
    v_bkey := private.jc_base_key(v_jc);
    v_nnorm := lower(v_name);

    select * into v_m
      from public.jc_register_members m
     where m.gp_id = v_gp
       and not m.is_deleted
       and private.jc_base_key(m.jc_key) = v_bkey
       and m.name_norm = v_nnorm
     order by m.id
     limit 1;

    if not found then
      v_unmatched := v_unmatched + 1;
      continue;
    end if;

    if v_m.mobile_no is not null then
      if v_m.mobile_src in ('admin', 'viewer') then
        v_kept := v_kept + 1;
      else
        if v_m.mobile_belongs_to is null and v_rel is not null then
          update public.jc_register_members
             set mobile_belongs_to = v_rel, updated_at = now()
           where id = v_m.id;
        end if;
        v_same := v_same + 1;
      end if;
      continue;
    end if;

    -- Block cross-JC duplicate mobile numbers
    if exists (
      select 1 from public.jc_register_members o
       where o.gp_id = v_gp
         and not o.is_deleted
         and o.mobile_no = v_mob
         and private.jc_base_key(o.jc_key) <> v_bkey
    ) then
      v_conflicts := v_conflicts + 1;
      continue;
    end if;

    update public.jc_register_members
       set mobile_no         = v_mob,
           mobile_belongs_to = coalesce(v_rel, mobile_belongs_to),
           mobile_src        = 'mis',
           mobile_updated_at = now(),
           mobile_pushed_at  = now(),
           updated_at        = now()
     where id = v_m.id;
    v_filled := v_filled + 1;
  end loop;

  return jsonb_build_object(
    'ok', true, 'in', v_in, 'filled', v_filled, 'same', v_same,
    'kept_gramsetu', v_kept, 'conflicts', v_conflicts,
    'unmatched', v_unmatched, 'skipped', v_skip
  );
end $$;
revoke all on function public.kdesk_jc_mobile_sync(jsonb) from public, anon;
grant execute on function public.kdesk_jc_mobile_sync(jsonb) to authenticated;

-- ---------- 9) Pending Gram Setu mobiles → K-Desk pre-fill on portal ----------
create or replace function public.kdesk_jc_mobile_pending(p_limit int default 500)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_gp smallint := private.require_kdesk();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', m.id,
      'jc', m.job_card_no,
      'jc_base', private.jc_base_key(m.jc_key),
      'name', m.member_name,
      'mobile', m.mobile_no,
      'rel', m.mobile_belongs_to,
      'rel_code', case m.mobile_belongs_to
        when 'Self' then '1'
        when 'Spouse' then '2'
        when 'Relative' then '3'
        when 'Others' then '4'
        else '0'
      end
    ) order by m.job_card_no, m.id)
    from (
      select * from public.jc_register_members
       where gp_id = v_gp
         and not is_deleted
         and mobile_no is not null
         and mobile_src in ('admin', 'viewer')
         and (mobile_pushed_at is null or mobile_updated_at > mobile_pushed_at)
       order by mobile_updated_at asc
       limit greatest(1, least(coalesce(p_limit, 500), 2000))
    ) m
  ), '[]'::jsonb);
end $$;
revoke all on function public.kdesk_jc_mobile_pending(int) from public, anon;
grant execute on function public.kdesk_jc_mobile_pending(int) to authenticated;

create or replace function public.kdesk_jc_mobile_mark_pushed(p_ids bigint[])
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_gp smallint := private.require_kdesk(); v_n int := 0;
begin
  if coalesce(cardinality(p_ids), 0) = 0 then
    return jsonb_build_object('ok', true, 'marked', 0);
  end if;
  update public.jc_register_members
     set mobile_pushed_at = now()
   where gp_id = v_gp and id = any(p_ids);
  get diagnostics v_n = row_count;
  return jsonb_build_object('ok', true, 'marked', v_n);
end $$;
revoke all on function public.kdesk_jc_mobile_mark_pushed(bigint[]) from public, anon;
grant execute on function public.kdesk_jc_mobile_mark_pushed(bigint[]) to authenticated;

select private.schema_mark(285, 'ABPS Sync to Job Card Register + MIS Mobile Sync RPCs');

commit;

notify pgrst, 'reload schema';
