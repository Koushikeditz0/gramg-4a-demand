-- v245 (2026-12-01): ⏸ Hold IAY wage lists that pay a worker without ABPS (Koushik).
-- Payment should go only by Aadhaar (ABPS). Some IAY (PBA) workers without ABPS got work and their wage lists are
-- generated. A wage list that pays anyone without ABPS must NOT be sent and must NOT be deleted (deleting breaks the
-- Admin wage list counts). The portal pays a wage list all at once, so one such worker holds the whole wage list.
--
-- 1) Suspects (worked out here, no portal page read): IAY Tracker works (job card, "BENEFICIARY (+co-workers)" = the
--    employment list of the work, wage list nos.) joined with the GP's workers (ABPS flag from ABPS Sync).
--    Reasons: 'none' nobody on the job card has ABPS · 'main' beneficiary has none · 'plus' a co-worker has none ·
--    'check' names did not match · 'no_worker' job card not in Gram Setu. Family members who did not work are ignored.
-- 2) Check on the portal (K-Desk v1.37.0, View Wagelist "✔ Hold যাচাই"): the employment list is not the attendance.
--    Someone marked absent is NOT in the wage list. K-Desk reads only the suspect wage lists and saves who is really in
--    each one (job card + name + amount) in wl_hold_checks. Then:
--      everyone in the wage list has ABPS  → not held (verdict 'ok')
--      someone in it has no ABPS           → held  (verdict 'hold', with those names)
--      not checked yet                     → held  (verdict 'unverified'), to be safe
--    The verdict is worked out live, so a worker who gets ABPS later releases the wage list by itself.
-- 3) Admin: manual Hold / Release / Auto per wage list (wl_holds), and a note + "informed" tick per person (wl_hold_people)
--    for the NPCI follow-up.
-- 4) K-Desk Send Wage List reads kdesk_wl_holds() before a run and never opens or sends a held wage list.
-- Nothing is deleted. Safe to run again.
begin;

create table if not exists public.wl_holds (
  gp_id smallint not null references public.gram_panchayats(id),
  wl_no text not null,
  action text not null check (action in ('hold', 'release')),
  note text,
  by_user uuid,
  at timestamptz not null default now(),
  primary key (gp_id, wl_no)
);
create table if not exists public.wl_hold_checks (
  gp_id smallint not null references public.gram_panchayats(id),
  wl_no text not null,
  workers jsonb not null default '[]'::jsonb,   -- [{ jc, name, amt }] as read from View Wagelist (no Aadhaar, no account)
  checked_at timestamptz not null default now(),
  by_user uuid,
  primary key (gp_id, wl_no)
);
create table if not exists public.wl_hold_people (
  gp_id smallint not null references public.gram_panchayats(id),
  person_key text not null,                     -- JOB CARD|NAME (upper, letters only)
  informed boolean not null default false,
  note text,
  by_user uuid,
  at timestamptz not null default now(),
  primary key (gp_id, person_key)
);
alter table public.wl_holds enable row level security;
alter table public.wl_hold_checks enable row level security;
alter table public.wl_hold_people enable row level security;
revoke all on public.wl_holds, public.wl_hold_checks, public.wl_hold_people from public, anon, authenticated;

create or replace function private.nm(p text) returns text language sql immutable set search_path to '' as $$
  select regexp_replace(upper(coalesce(p, '')), '[^A-Z]', '', 'g')
$$;

drop function if exists private.wl_hold_auto(smallint);

-- 1) suspects: one row per (wage list, IAY work)
create or replace function private.wl_hold_suspects(p_gp_id smallint)
returns table (wl text, jcn text, ben text, work_code text, village text, reason text, names text)
language sql stable security definer set search_path to '' as $$
  with g as (select id, jc_prefix from public.gram_panchayats where id = p_gp_id),
  w as (
    select iw.work_code, iw.jcn, iw.ben_name, iw.village, upper(trim(x)) wl,
           nullif(private.nm(split_part(coalesce(iw.ben_name, ''), '(', 1)), '') main,
           array(select private.nm(t) from regexp_matches(coalesce(iw.ben_name, ''), '\(\+([^)]*)\)', 'g') m,
                        unnest(string_to_array(m[1], ',')) t) plus
      from public.iay_works iw
      join g on iw.jc_prefix = g.jc_prefix
      cross join lateral unnest(string_to_array(iw.wl_no, ',')) x
     where coalesce(iw.wl_no, '') <> '' and trim(x) <> ''),
  c as (
    select w.*, a.*
      from w cross join g
      cross join lateral (
        select count(*)::int n,
               count(*) filter (where k.abps is true)::int n_abps,
               count(*) filter (where k.nm = w.main or k.nm = any(w.plus))::int named,
               count(*) filter (where k.nm = w.main and k.abps is not true)::int main_no,
               count(*) filter (where k.nm = any(w.plus) and k.abps is not true)::int plus_no,
               string_agg(k.applicant_name, ', ' order by k.applicant_no)
                 filter (where (k.nm = w.main or k.nm = any(w.plus)) and k.abps is not true) no_names,
               string_agg(k.applicant_name, ', ' order by k.applicant_no) filter (where k.abps is not true) all_no
          from (select x.applicant_name, x.applicant_no, x.abps, private.nm(x.applicant_name) nm
                  from public.workers x where x.gp_id = g.id and x.job_card_no = w.jcn) k) a)
  select c.wl, c.jcn, c.ben_name, c.work_code, c.village,
         case when c.n = 0 then 'no_worker' when c.n_abps = 0 then 'none' when c.main_no > 0 then 'main'
              when c.plus_no > 0 then 'plus' else 'check' end,
         coalesce(c.no_names, c.all_no)
    from c
   where c.n = 0 or c.n_abps = 0 or c.main_no > 0 or c.plus_no > 0 or (c.named = 0 and c.n_abps < c.n)
$$;

-- 2) state of every suspect wage list: suspect reason + portal check (who is really in it, live ABPS)
create or replace function private.wl_hold_state(p_gp_id smallint)
returns table (wl text, jcn text, ben text, work_code text, village text, reason text, names text,
               verdict text, checked_at timestamptz, people jsonb, no_people jsonb)
language sql stable security definer set search_path to '' as $$
  with s as (
    select x.wl, min(x.jcn) jcn, min(x.ben) ben, string_agg(distinct x.work_code, ', ') work_code, min(x.village) village,
           (array_agg(x.reason order by array_position(array['none', 'main', 'plus', 'no_worker', 'check'], x.reason)))[1] reason,
           string_agg(distinct x.names, '; ') names
      from private.wl_hold_suspects(p_gp_id) x group by x.wl),
  cw as (
    select c.wl_no, c.checked_at, e.ord, e.x->>'jc' jc, e.x->>'name' nm, e.x->>'amt' amt, k.n_match, k.abps
      from public.wl_hold_checks c
      cross join lateral jsonb_array_elements(c.workers) with ordinality e(x, ord)
      cross join lateral (
        select count(*)::int n_match, bool_or(w.abps is true) abps
          from public.workers w
         where w.gp_id = p_gp_id and w.job_card_no = e.x->>'jc' and private.nm(w.applicant_name) = private.nm(e.x->>'name')) k
     where c.gp_id = p_gp_id),
  cv as (
    select cw.wl_no, max(cw.checked_at) checked_at,
           count(*) filter (where cw.abps is not true)::int n_no,
           jsonb_agg(jsonb_build_object('jc', cw.jc, 'name', cw.nm, 'amt', cw.amt, 'abps', coalesce(cw.abps, false), 'found', cw.n_match > 0) order by cw.ord) people,
           coalesce(jsonb_agg(jsonb_build_object('jc', cw.jc, 'name', cw.nm, 'amt', cw.amt, 'found', cw.n_match > 0) order by cw.ord)
                      filter (where cw.abps is not true), '[]'::jsonb) no_people
      from cw group by cw.wl_no),
  ck as (select c.wl_no, c.checked_at from public.wl_hold_checks c where c.gp_id = p_gp_id)
  select s.wl, s.jcn, s.ben, s.work_code, s.village, s.reason, s.names,
         case when ck.wl_no is null then 'unverified' when coalesce(cv.n_no, 0) = 0 then 'ok' else 'hold' end,
         ck.checked_at, coalesce(cv.people, '[]'::jsonb),
         case when ck.wl_no is null
              then (select coalesce(jsonb_agg(jsonb_build_object('jc', s.jcn, 'name', trim(t), 'amt', null, 'found', true)), '[]'::jsonb)
                      from unnest(string_to_array(coalesce(s.names, ''), ',')) t where trim(t) <> '')
              else coalesce(cv.no_people, '[]'::jsonb) end
    from s
    left join ck on ck.wl_no = s.wl
    left join cv on cv.wl_no = s.wl
$$;
revoke all on function private.nm(text), private.wl_hold_suspects(smallint), private.wl_hold_state(smallint) from public, anon, authenticated;

-- Admin: every suspect / manual wage list with its state, people and notes
create or replace function public.admin_wl_holds(p_gp_id smallint)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id); v_send jsonb; v_send_at timestamptz; v_items jsonb; v_notes jsonb;
begin
  select coalesce(jsonb_agg(distinct upper(i->>'wl')), '[]'::jsonb), max(s.seen_at) into v_send, v_send_at
    from public.pipeline_snaps s cross join lateral jsonb_array_elements(coalesce(s.items, '[]'::jsonb)) i
   where s.gp_id = p_gp_id and s.kind = 'send_pay';
  with a as (select * from private.wl_hold_state(p_gp_id)),
  m as (select h.*, u.username from public.wl_holds h left join public.profiles u on u.user_id = h.by_user where h.gp_id = p_gp_id),
  r as (
    select coalesce(a.wl, m.wl_no) wl, a.jcn, a.ben, a.work_code, a.village, a.reason, a.names, a.verdict, a.checked_at,
           a.people, a.no_people, m.action manual, m.note, m.username by_name, m.at,
           case when m.action = 'release' then false when m.action = 'hold' then true
                else a.wl is not null and a.verdict <> 'ok' end held
      from a full join m on m.wl_no = a.wl)
  select coalesce(jsonb_agg(jsonb_build_object('wl', r.wl, 'jcn', r.jcn, 'ben', r.ben, 'code', r.work_code, 'village', r.village,
            'reason', r.reason, 'names', r.names, 'verdict', r.verdict, 'checked_at', r.checked_at, 'people', r.people, 'no_people', r.no_people,
            'manual', r.manual, 'note', r.note, 'by', r.by_name, 'at', r.at, 'held', r.held,
            'in_send', case when v_send_at is null then null else v_send ? r.wl end)
          order by r.held desc, r.wl), '[]'::jsonb)
    into v_items from r;
  select coalesce(jsonb_object_agg(p.person_key, jsonb_build_object('informed', p.informed, 'note', p.note, 'at', p.at, 'by', u.username)), '{}'::jsonb)
    into v_notes from public.wl_hold_people p left join public.profiles u on u.user_id = p.by_user where p.gp_id = p_gp_id;
  return jsonb_build_object('items', v_items, 'notes', v_notes, 'send_at', v_send_at);
end $$;

-- Admin: 'hold' | 'release' | 'auto' (drop the manual choice) for one wage list
create or replace function public.admin_wl_hold_set(p_gp_id smallint, p_wl text, p_action text, p_note text default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id); v_wl text := upper(trim(coalesce(p_wl, '')));
begin
  if v_wl !~ '^[0-9]{10}WL[0-9]+$' or p_action not in ('hold', 'release', 'auto') then
    raise exception 'BAD_INPUT' using errcode = '22023';
  end if;
  if p_action = 'auto' then
    delete from public.wl_holds where gp_id = p_gp_id and wl_no = v_wl;
  else
    insert into public.wl_holds (gp_id, wl_no, action, note, by_user, at)
    values (p_gp_id, v_wl, p_action, nullif(left(trim(coalesce(p_note, '')), 300), ''), v_uid, now())
    on conflict (gp_id, wl_no) do update set action = excluded.action, note = excluded.note, by_user = excluded.by_user, at = now();
  end if;
  insert into public.audit_logs (actor_id, gp_id, action, entity, entity_id, details)
  values (v_uid, p_gp_id, 'wl_hold_' || p_action, 'wl_holds', v_wl, jsonb_build_object('note', p_note));
  return jsonb_build_object('wl', v_wl, 'action', p_action);
end $$;

-- Admin: "informed" tick + note for one person without ABPS (key = JOB CARD|NAME)
create or replace function public.admin_wl_hold_person_set(p_gp_id smallint, p_key text, p_informed boolean, p_note text default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id); v_key text := upper(trim(coalesce(p_key, '')));
begin
  if v_key !~ '^[A-Z0-9/-]+\|[A-Z]+$' then raise exception 'BAD_INPUT' using errcode = '22023'; end if;
  insert into public.wl_hold_people (gp_id, person_key, informed, note, by_user, at)
  values (p_gp_id, v_key, coalesce(p_informed, false), nullif(left(trim(coalesce(p_note, '')), 300), ''), v_uid, now())
  on conflict (gp_id, person_key) do update set informed = excluded.informed, note = excluded.note, by_user = excluded.by_user, at = now();
  return jsonb_build_object('key', v_key, 'informed', coalesce(p_informed, false));
end $$;

-- K-Desk (View Wagelist "✔ Hold যাচাই"): the suspect wage lists to read on the portal
create or replace function public.kdesk_wl_hold_suspects()
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_gp smallint := private.require_kdesk();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('wl', s.wl, 'verdict', s.verdict, 'checked_at', s.checked_at) order by s.wl)
                     from private.wl_hold_state(v_gp) s), '[]'::jsonb);
end $$;

-- K-Desk: who is really in each suspect wage list. p_rows = [{ wl, workers: [{ jc, name, amt }] }]
create or replace function public.kdesk_wl_hold_check_save(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_gp smallint := private.require_kdesk(); v_n int := 0; r jsonb;
begin
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 500 then raise exception 'BAD_INPUT' using errcode = '22023'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    continue when upper(coalesce(r->>'wl', '')) !~ '^[0-9]{10}WL[0-9]+$' or jsonb_typeof(r->'workers') <> 'array';
    insert into public.wl_hold_checks (gp_id, wl_no, workers, checked_at, by_user)
    values (v_gp, upper(r->>'wl'),
            coalesce((select jsonb_agg(jsonb_build_object('jc', upper(left(trim(coalesce(x->>'jc', '')), 40)), 'name', left(trim(coalesce(x->>'name', '')), 80),
                                                          'amt', left(trim(coalesce(x->>'amt', '')), 15)))
                        from jsonb_array_elements(r->'workers') x where coalesce(x->>'jc', '') <> ''), '[]'::jsonb),
            now(), auth.uid())
    on conflict (gp_id, wl_no) do update set workers = excluded.workers, checked_at = now(), by_user = excluded.by_user;
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('saved', v_n, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('wl', s.wl, 'verdict', s.verdict, 'no_people', s.no_people))
      from private.wl_hold_state(v_gp) s
     where s.wl in (select upper(x->>'wl') from jsonb_array_elements(p_rows) x)), '[]'::jsonb));
end $$;

-- K-Desk (Send Wage List for Payment): the wage lists of this login's GP that must not be sent
create or replace function public.kdesk_wl_holds()
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_gp smallint := private.require_kdesk();
begin
  return jsonb_build_object('wls', coalesce((
    select jsonb_agg(jsonb_build_object('wl', x.wl, 'reason', x.reason, 'names', x.names) order by x.wl)
      from (
        select s.wl, case when s.verdict = 'hold' then 'verified' else s.reason end reason,
               case when s.verdict = 'hold' then (select string_agg(p->>'name', ', ') from jsonb_array_elements(s.no_people) p) else s.names end names
          from private.wl_hold_state(v_gp) s
         where s.verdict <> 'ok'
           and not exists (select 1 from public.wl_holds h where h.gp_id = v_gp and h.wl_no = s.wl and h.action = 'release')
        union
        select h.wl_no, 'manual', h.note from public.wl_holds h where h.gp_id = v_gp and h.action = 'hold') x), '[]'::jsonb),
    'at', now());
end $$;

revoke all on function public.admin_wl_holds(smallint) from public, anon;
revoke all on function public.admin_wl_hold_set(smallint, text, text, text) from public, anon;
revoke all on function public.admin_wl_hold_person_set(smallint, text, boolean, text) from public, anon;
revoke all on function public.kdesk_wl_hold_suspects() from public, anon;
revoke all on function public.kdesk_wl_hold_check_save(jsonb) from public, anon;
revoke all on function public.kdesk_wl_holds() from public, anon;
grant execute on function public.admin_wl_holds(smallint) to authenticated;
grant execute on function public.admin_wl_hold_set(smallint, text, text, text) to authenticated;
grant execute on function public.admin_wl_hold_person_set(smallint, text, boolean, text) to authenticated;
grant execute on function public.kdesk_wl_hold_suspects() to authenticated;
grant execute on function public.kdesk_wl_hold_check_save(jsonb) to authenticated;
grant execute on function public.kdesk_wl_holds() to authenticated;

select private.schema_mark(245, 'Hold IAY wage lists without ABPS + portal check (Admin + K-Desk)');

commit;

notify pgrst, 'reload schema';
