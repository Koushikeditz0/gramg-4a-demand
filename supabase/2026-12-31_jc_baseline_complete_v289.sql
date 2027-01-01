-- =====================================================================
-- Gram Setu SQL v289 — Explicit Baseline Completion for Job Card Register
--
-- Cause fixed:
--   First upload runs in 1,000-row chunks. If it fails midway and is retried
--   with a new run_id, the table already has rows, so subsequent chunks were
--   wrongly treated as new_jc / add_applicant.
--
-- Changes:
--   1. Adds gram_panchayats.jc_register_baseline_completed_at (timestamptz).
--   2. A GP stays in baseline mode until kdesk_jc_register_finish or
--      admin_jc_register_finish is called after the LAST chunk succeeds.
--   3. private.jc_register_from_abps now requires a completed baseline.
--   4. Marks GP 2 and GP 3 as already baseline-complete.
--   5. Adds missing private.schema_mark entries for 281, 282, 283, 284 (and 289).
--
-- Safe to run after v288. Safe to run again.
-- =====================================================================

begin;

-- ---------- 1) Completion column on gram_panchayats ----------
alter table public.gram_panchayats
  add column if not exists jc_register_baseline_completed_at timestamptz;

-- Ensure baseline run table exists (created in v284)
create table if not exists private.jc_register_baseline_runs (
  run_id     uuid primary key,
  gp_id      smallint not null,
  created_at timestamptz not null default now()
);
revoke all on private.jc_register_baseline_runs from public, anon, authenticated;

-- Mark GP 2 and GP 3 as already complete
update public.gram_panchayats
   set jc_register_baseline_completed_at = coalesce(jc_register_baseline_completed_at, now())
 where id in (2, 3);

-- ---------- 2) Baseline finish helper + RPCs ----------
create or replace function private.jc_register_baseline_finish_impl(
  p_gp smallint,
  p_run_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
set statement_timeout to '60s'
as $$
declare
  v_already boolean := false;
  v_at timestamptz;
begin
  select jc_register_baseline_completed_at is not null, jc_register_baseline_completed_at
    into v_already, v_at
    from public.gram_panchayats
   where id = p_gp;

  if not found then
    raise exception 'NOT_FOUND' using errcode = '22023';
  end if;

  if p_run_id is not null then
    insert into private.jc_register_baseline_runs (run_id, gp_id)
    values (p_run_id, p_gp)
    on conflict (run_id) do nothing;
  end if;

  if not coalesce(v_already, false) then
    update public.gram_panchayats
       set jc_register_baseline_completed_at = now()
     where id = p_gp
    returning jc_register_baseline_completed_at into v_at;
  end if;

  return jsonb_build_object(
    'ok', true,
    'gp_id', p_gp,
    'completed_at', v_at,
    'already_done', coalesce(v_already, false)
  );
end $$;

create or replace function public.kdesk_jc_register_finish(p_run_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path to ''
set statement_timeout to '60s'
as $$
begin
  return private.jc_register_baseline_finish_impl(private.require_kdesk(), p_run_id);
end $$;

create or replace function public.admin_jc_register_finish(p_gp_id smallint, p_run_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path to ''
set statement_timeout to '60s'
as $$
begin
  perform private.require_admin_gp(p_gp_id);
  return private.jc_register_baseline_finish_impl(p_gp_id, p_run_id);
end $$;

revoke all on function private.jc_register_baseline_finish_impl(smallint, uuid) from public, anon, authenticated;
revoke all on function public.kdesk_jc_register_finish(uuid), public.admin_jc_register_finish(smallint, uuid) from public, anon;
grant execute on function public.kdesk_jc_register_finish(uuid), public.admin_jc_register_finish(smallint, uuid) to authenticated;

-- ---------- 3) Register Sync impl: stay baseline until explicitly finished ----------
create or replace function private.jc_register_sync_impl(
  p_gp smallint,
  p_rows jsonb,
  p_run_id uuid default null,
  p_is_baseline boolean default false
)
returns jsonb language plpgsql security definer set search_path to '' set statement_timeout to '60s' as $$
declare
  v_gp smallint := p_gp;
  v_run uuid := coalesce(p_run_id, gen_random_uuid());
  v_baseline_done boolean := false;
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

  -- v289: a GP stays in baseline mode across retries and new run_ids until a
  -- baseline upload is explicitly marked complete via kdesk/admin_jc_register_finish.
  select (g.jc_register_baseline_completed_at is not null)
    into v_baseline_done
    from public.gram_panchayats g
   where g.id = v_gp;
  v_baseline_done := coalesce(v_baseline_done, false);

  if p_is_baseline or not v_baseline_done
     or exists (select 1 from private.jc_register_baseline_runs b where b.run_id = v_run and b.gp_id = v_gp) then
    p_is_baseline := true;
    insert into private.jc_register_baseline_runs (run_id, gp_id) values (v_run, v_gp) on conflict do nothing;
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
revoke all on function private.jc_register_sync_impl(smallint, jsonb, uuid, boolean) from public, anon, authenticated;

-- ---------- 4) ABPS → Register helper: require completed baseline ----------
create or replace function private.jc_register_from_abps(
  p_gp smallint,
  p_rows jsonb,
  p_run uuid default null
)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_prefix text;
  v_run uuid := coalesce(p_run, gen_random_uuid());
  v_baseline_done boolean := false;
  r record;
  v_card public.jc_register_cards%rowtype;
  v_jc_key text;
  v_jc_no text;
  v_new_cards int := 0;
  v_new_mems int := 0;
begin
  -- Only run after the GP's initial baseline upload has been explicitly marked complete
  select (g.jc_register_baseline_completed_at is not null)
    into v_baseline_done
    from public.gram_panchayats g
   where g.id = p_gp;
  if not coalesce(v_baseline_done, false) then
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

-- ---------- 5) Missing schema_mark entries for 281–284 + 289 ----------
select private.schema_mark(281, 'Supervisor sansad badges');
select private.schema_mark(282, 'Job Card Register tables and RPCs');
select private.schema_mark(283, 'Admin direct upload for Job Card Register (.html/.csv)');
select private.schema_mark(284, 'Job Card Register baseline run tracking fix');
select private.schema_mark(289, 'Explicit baseline completion gate for Job Card Register & ABPS sync');

commit;

notify pgrst, 'reload schema';
