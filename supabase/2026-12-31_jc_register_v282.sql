-- =====================================================================
-- Gram Setu SQL v282 — Job Card Register (Registration Application Register)
-- Based on the actual 14-column portal report:
--   S.No | Head | Caste | Name (*=deleted) | Father/Husband | Gender | Age |
--   Applied Date | Job Card No | Issue Date | Remarks (Deleted w.e.f. ...) |
--   Disabled | Minority | Verified Date
--
-- Security & Privacy:
--   • NO bank account / IFSC / Aadhaar / photo stored here.
--   • Viewers (report_jc_register_lookup): lookup ONLY (by JC No / name / mobile),
--     includes mobile_no, AND may edit mobile_no (report_jc_set_mobile, src='viewer').
--     Viewers NEVER see New JC / Add Applicant / Deleted summary counts or jc_register_events.
--   • Admin / GP Admin: full summary, Changes Log, and Mobile Edit (src='admin').
--   • Mobile rule: per member; same mobile allowed across members of the SAME
--     Job Card; BLOCKED across DIFFERENT Job Cards (active members only).
--     When a member is deleted, mobile_no is automatically cleared (NULL).
--   • MIS mobile numbers only fill blank rows — never overwrite 'admin' or 'viewer' numbers.
--
-- Run once in Supabase → SQL Editor. Safe to run again.
-- =====================================================================

-- ---------- 1) Cards (one row per Job Card / household) ----------
create table if not exists public.jc_register_cards (
  gp_id          smallint not null references public.gram_panchayats(id),
  job_card_no    text not null check (char_length(job_card_no) between 3 and 80),
  jc_key         text not null,
  head_name      text,
  caste          text,
  issue_date     date,
  verified_date  date,
  is_deleted     boolean not null default false,
  deleted_date   date,
  deleted_reason text,
  first_seen_at  timestamptz not null default now(),
  last_seen_at   timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  primary key (gp_id, jc_key)
);
create index if not exists jc_register_cards_gp_issue on public.jc_register_cards (gp_id, issue_date desc);
create index if not exists jc_register_cards_gp_caste on public.jc_register_cards (gp_id, caste);
alter table public.jc_register_cards enable row level security;
revoke all on public.jc_register_cards from anon, authenticated;

-- ---------- 2) Members (one row per applicant in a Job Card) ----------
create table if not exists public.jc_register_members (
  id                bigint generated always as identity primary key,
  gp_id             smallint not null references public.gram_panchayats(id),
  job_card_no       text not null,
  jc_key            text not null,
  member_name       text not null,
  name_norm         text not null,
  father_name       text,
  gender            text,
  age               smallint,
  applied_date      date,
  issue_date        date,
  remarks           text,
  is_deleted        boolean not null default false,
  deleted_date      date,
  deleted_reason    text,
  disabled          boolean not null default false,
  minority          boolean not null default false,
  verified_date     date,
  mobile_no         text check (mobile_no is null or mobile_no ~ '^[6-9][0-9]{9}$'),
  mobile_belongs_to text check (mobile_belongs_to is null or mobile_belongs_to in ('Self', 'Spouse', 'Relative', 'Others')),
  mobile_src        text check (mobile_src is null or mobile_src in ('mis', 'admin', 'viewer')),
  mobile_updated_at timestamptz,
  mobile_updated_by uuid,
  entry_kind        text not null default 'baseline' check (entry_kind in ('baseline', 'new_jc', 'add_applicant')),
  first_seen_at     timestamptz not null default now(),
  last_seen_at      timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create unique index if not exists jc_register_members_uq
  on public.jc_register_members (gp_id, jc_key, name_norm, coalesce(gender, ''));
create index if not exists jc_register_members_gp_jc on public.jc_register_members (gp_id, jc_key);
create index if not exists jc_register_members_gp_mob on public.jc_register_members (gp_id, mobile_no) where mobile_no is not null and not is_deleted;
create index if not exists jc_register_members_gp_name on public.jc_register_members (gp_id, name_norm);
alter table public.jc_register_members enable row level security;
revoke all on public.jc_register_members from anon, authenticated;

-- ---------- 3) Change Events (ADMIN ONLY — never exposed to Viewers) ----------
create table if not exists public.jc_register_events (
  id           bigint generated always as identity primary key,
  gp_id        smallint not null references public.gram_panchayats(id),
  event_type   text not null check (event_type in ('new_jc', 'add_applicant', 'deleted_member', 'restored_member', 'caste_changed')),
  job_card_no  text not null,
  member_name  text,
  detail       text,
  event_date   date,
  sync_run_id  uuid,
  created_at   timestamptz not null default now()
);
create index if not exists jc_register_events_gp_time on public.jc_register_events (gp_id, created_at desc);
create index if not exists jc_register_events_gp_type on public.jc_register_events (gp_id, event_type, created_at desc);
alter table public.jc_register_events enable row level security;
revoke all on public.jc_register_events from anon, authenticated;

-- ---------- helpers ----------
create or replace function private.jc_parse_dmy(p text)
returns date language plpgsql immutable set search_path to '' as $$
declare m text[];
begin
  p := btrim(coalesce(p, ''));
  if p = '' then return null; end if;
  m := regexp_match(p, '^(\d{1,2})/(\d{1,2})/(\d{4})$');
  if m is not null then
    return make_date(m[3]::int, m[2]::int, m[1]::int);
  end if;
  if p ~ '^\d{4}-\d{2}-\d{2}$' then
    return p::date;
  end if;
  return null;
exception when others then
  return null;
end $$;

create or replace function private.jc_clean_mobile(p text)
returns text language plpgsql immutable set search_path to '' as $$
declare d text;
begin
  d := regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g');
  if length(d) = 12 and d like '91%' then d := substr(d, 3); end if;
  if length(d) = 11 and d like '0%' then d := substr(d, 2); end if;
  if d ~ '^[6-9][0-9]{9}$' then return d; end if;
  return null;
end $$;

create or replace function private.jc_clean_relation(p text)
returns text language plpgsql immutable set search_path to '' as $$
declare v text := lower(btrim(coalesce(p, '')));
begin
  return case v
    when '1' then 'Self'
    when 'self' then 'Self'
    when '2' then 'Spouse'
    when 'spouse' then 'Spouse'
    when '3' then 'Relative'
    when 'relative' then 'Relative'
    when '4' then 'Others'
    when 'others' then 'Others'
    when 'other' then 'Others'
    else null
  end;
end $$;

-- ---------- 4) K-Desk chunked sync (send ~1,000 rows per call) ----------
-- p_rows = [{jc, head, caste, name, father, gender, age, applied, issued, remarks,
--            deleted, del_date, del_reason, disabled, minority, verified, mobile, mobile_belongs_to}]
create or replace function public.kdesk_jc_register_sync(
  p_rows jsonb,
  p_run_id uuid default null,
  p_is_baseline boolean default false
)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_gp smallint := private.require_kdesk();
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

  select exists(select 1 from public.jc_register_cards where gp_id = v_gp) into v_has_data;
  if p_is_baseline or not v_has_data then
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

-- ---------- 5) Shared lookup helper (used by both Viewer & Admin) ----------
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

-- Viewer lookup (READ-ONLY; NO counts, NO changes log!)
create or replace function public.report_jc_register_lookup(p_gp smallint, p_q text)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  perform private.require_report_gp(p_gp);
  return private.jc_register_lookup_rows(p_gp, p_q);
end $$;

-- Admin lookup
create or replace function public.admin_jc_register_lookup(p_gp_id smallint, p_q text)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  perform private.require_admin_gp(p_gp_id);
  return private.jc_register_lookup_rows(p_gp_id, p_q);
end $$;

-- ---------- 6) Admin-only Summary & Changes Log ----------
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
    'caste', coalesce((
      select jsonb_object_agg(coalesce(caste, 'UNKNOWN'), cnt)
      from (select caste, count(*) as cnt from public.jc_register_members where gp_id = p_gp_id group by caste) q
    ), '{}'::jsonb),
    'last_sync', (select max(last_seen_at) from public.jc_register_cards where gp_id = p_gp_id),
    'events', coalesce((
      select jsonb_object_agg(event_type, cnt)
      from (select event_type, count(*) as cnt from public.jc_register_events where gp_id = p_gp_id group by event_type) e
    ), '{}'::jsonb)
  );
end $$;

create or replace function public.admin_jc_register_changes(p_gp_id smallint, p_type text default 'all', p_limit int default 100)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  perform private.require_admin_gp(p_gp_id);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', e.id, 'event_type', e.event_type, 'job_card_no', e.job_card_no,
      'member_name', e.member_name, 'detail', e.detail, 'event_date', e.event_date,
      'created_at', e.created_at
    ) order by e.created_at desc, e.id desc)
    from (
      select * from public.jc_register_events
       where gp_id = p_gp_id
         and (coalesce(p_type, 'all') = 'all' or event_type = p_type)
       order by created_at desc, id desc
       limit greatest(1, least(coalesce(p_limit, 100), 500))
    ) e
  ), '[]'::jsonb);
end $$;

-- ---------- 7) Mobile Number Save (Admin + Viewer; 1 number = 1 Job Card; same family OK) ----------
create or replace function private.jc_set_mobile_impl(
  p_member_id bigint,
  p_mobile text,
  p_apply_family boolean,
  p_uid uuid,
  p_src text,
  p_belongs_to text default null
)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_m public.jc_register_members%rowtype;
  v_clean text;
  v_rel text;
  v_conflict text;
  v_n int := 0;
begin
  select * into v_m from public.jc_register_members where id = p_member_id;
  if not found then raise exception 'NOT_FOUND' using errcode = '22023'; end if;

  if btrim(coalesce(p_mobile, '')) = '' then
    v_clean := null;
    v_rel := null;
  else
    v_clean := private.jc_clean_mobile(p_mobile);
    if v_clean is null then
      raise exception 'INVALID_MOBILE' using errcode = '22023';
    end if;
    if v_m.is_deleted then
      raise exception 'MEMBER_DELETED' using errcode = '22023';
    end if;
    if btrim(coalesce(p_belongs_to, '')) <> '' then
      v_rel := private.jc_clean_relation(p_belongs_to);
      if v_rel is null then
        raise exception 'INVALID_RELATION' using errcode = '22023';
      end if;
    else
      v_rel := null;
    end if;
    -- Enforce: 1 mobile number = 1 Job Card (active members only)
    select m.job_card_no into v_conflict
      from public.jc_register_members m
     where m.gp_id = v_m.gp_id
       and not m.is_deleted
       and m.mobile_no = v_clean
       and m.jc_key <> v_m.jc_key
     limit 1;
    if v_conflict is not null then
      raise exception 'MOBILE_IN_OTHER_JC' using errcode = '23505', detail = v_conflict, hint = 'Already used in ' || v_conflict;
    end if;
  end if;

  if p_apply_family then
    update public.jc_register_members
       set mobile_no = v_clean,
           mobile_belongs_to = case when v_clean is null then null else coalesce(v_rel, mobile_belongs_to) end,
           mobile_src = case when v_clean is null then null else p_src end,
           mobile_updated_at = now(),
           mobile_updated_by = p_uid,
           updated_at = now()
     where gp_id = v_m.gp_id and jc_key = v_m.jc_key and not is_deleted;
    get diagnostics v_n = row_count;
  else
    update public.jc_register_members
       set mobile_no = v_clean,
           mobile_belongs_to = case when v_clean is null then null else v_rel end,
           mobile_src = case when v_clean is null then null else p_src end,
           mobile_updated_at = now(),
           mobile_updated_by = p_uid,
           updated_at = now()
     where id = v_m.id;
    get diagnostics v_n = row_count;
  end if;

  insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
  values (p_uid, v_m.gp_id, 'jc_mobile_updated', 'jc_register_members', v_m.job_card_no,
          jsonb_build_object(
            'member', v_m.member_name,
            'old', v_m.mobile_no,
            'new', v_clean,
            'old_belongs_to', v_m.mobile_belongs_to,
            'new_belongs_to', v_rel,
            'family', p_apply_family,
            'rows', v_n,
            'src', p_src
          ));

  return jsonb_build_object(
    'ok', true,
    'mobile_no', v_clean,
    'mobile_belongs_to', v_rel,
    'rows', v_n,
    'mobile_src', case when v_clean is null then null else p_src end
  );
end $$;

create or replace function public.admin_jc_set_mobile(
  p_member_id bigint,
  p_mobile text,
  p_apply_family boolean default false,
  p_belongs_to text default null
)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_gp smallint; v_uid uuid;
begin
  select gp_id into v_gp from public.jc_register_members where id = p_member_id;
  if v_gp is null then raise exception 'NOT_FOUND' using errcode = '22023'; end if;
  v_uid := private.require_admin_gp(v_gp);
  return private.jc_set_mobile_impl(p_member_id, p_mobile, coalesce(p_apply_family, false), v_uid, 'admin', p_belongs_to);
end $$;

create or replace function public.report_jc_set_mobile(
  p_member_id bigint,
  p_mobile text,
  p_apply_family boolean default false,
  p_belongs_to text default null
)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_gp smallint; v_uid uuid; v_src text;
begin
  select gp_id into v_gp from public.jc_register_members where id = p_member_id;
  if v_gp is null then raise exception 'NOT_FOUND' using errcode = '22023'; end if;
  v_uid := private.require_report_gp(v_gp);
  v_src := case when private.report_is_admin() then 'admin' else 'viewer' end;
  return private.jc_set_mobile_impl(p_member_id, p_mobile, coalesce(p_apply_family, false), v_uid, v_src, p_belongs_to);
end $$;

-- ---------- 8) Grants ----------
revoke all on function private.jc_parse_dmy(text), private.jc_clean_mobile(text), private.jc_clean_relation(text), private.jc_register_lookup_rows(smallint, text), private.jc_set_mobile_impl(bigint, text, boolean, uuid, text, text) from public, anon, authenticated;
revoke all on function
  public.kdesk_jc_register_sync(jsonb, uuid, boolean),
  public.report_jc_register_lookup(smallint, text),
  public.report_jc_set_mobile(bigint, text, boolean, text),
  public.admin_jc_register_lookup(smallint, text),
  public.admin_jc_register_summary(smallint),
  public.admin_jc_register_changes(smallint, text, int),
  public.admin_jc_set_mobile(bigint, text, boolean, text)
from public, anon;
grant execute on function
  public.kdesk_jc_register_sync(jsonb, uuid, boolean),
  public.report_jc_register_lookup(smallint, text),
  public.report_jc_set_mobile(bigint, text, boolean, text),
  public.admin_jc_register_lookup(smallint, text),
  public.admin_jc_register_summary(smallint),
  public.admin_jc_register_changes(smallint, text, int),
  public.admin_jc_set_mobile(bigint, text, boolean, text)
to authenticated;
