-- v245 (2026-12-01): ⏸ Hold IAY wage lists of workers without ABPS (Koushik).
-- Payment should go only by Aadhaar (ABPS). Some IAY (PBA) beneficiaries without ABPS got work and their
-- wage lists are already generated. Those wage lists must NOT be sent for payment and must NOT be deleted
-- (deleting breaks the Admin wage list counts). No portal page is read for this: the list is worked out here.
--
-- Auto Hold list = IAY Tracker (iay_works: job card, beneficiary "NAME (+OTHER)", wage list no.)
--                  joined with the GP's workers (ABPS flag from ABPS Sync):
--   'none'      nobody on that job card has ABPS
--   'main'      the beneficiary named first has no ABPS
--   'plus'      a co-worker on the same work ("(+name)", also paid in that wage list) has no ABPS
-- Rule (Koushik 2026-12-01): only the people who WORKED count (the IAY Tracker names: beneficiary + "(+co-workers)",
-- taken from the employment list of that work). Family members who did not work are never looked at. If any worker
-- of the wage list has no ABPS, the whole wage list is held (the portal pays a wage list all at once).
--   'check'     some on the job card have ABPS, but no name matched: look at it
--   'no_worker' job card not in Gram Setu's workers
-- Manual: Admin can Hold any wage list, or Release one from the auto list (wl_holds). 'auto' drops the manual choice.
-- K-Desk Send Wage List reads kdesk_wl_holds() before a run and never opens or sends a held wage list.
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
alter table public.wl_holds enable row level security;
revoke all on public.wl_holds from public, anon, authenticated;

-- one row per (wage list, IAY work) with its reason; 'ok' rows are left out
create or replace function private.wl_hold_auto(p_gp_id smallint)
returns table (wl text, jcn text, ben text, work_code text, reason text, names text)
language sql stable security definer set search_path to '' as $$
  with g as (select id, jc_prefix from public.gram_panchayats where id = p_gp_id),
  w as (
    select iw.work_code, iw.jcn, iw.ben_name, upper(trim(x)) wl,
           nullif(regexp_replace(upper(split_part(coalesce(iw.ben_name, ''), '(', 1)), '[^A-Z]', '', 'g'), '') main,
           array(select regexp_replace(upper(m[1]), '[^A-Z]', '', 'g')
                   from regexp_matches(coalesce(iw.ben_name, ''), '\(\+([^)]*)\)', 'g') m) plus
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
          from (select x.applicant_name, x.applicant_no, x.abps, regexp_replace(upper(x.applicant_name), '[^A-Z]', '', 'g') nm
                  from public.workers x where x.gp_id = g.id and x.job_card_no = w.jcn) k) a)
  select c.wl, c.jcn, c.ben_name, c.work_code,
         case when c.n = 0 then 'no_worker' when c.n_abps = 0 then 'none' when c.main_no > 0 then 'main'
              when c.plus_no > 0 then 'plus' else 'check' end,
         coalesce(c.no_names, c.all_no)
    from c
   where c.n = 0 or c.n_abps = 0 or c.main_no > 0 or c.plus_no > 0 or (c.named = 0 and c.n_abps < c.n)
$$;
revoke all on function private.wl_hold_auto(smallint) from public, anon, authenticated;

-- Admin: auto rows + manual choices, with "is it on the Send page now" from K-Desk's last Send page read
create or replace function public.admin_wl_holds(p_gp_id smallint)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id); v_send jsonb; v_send_at timestamptz; v_items jsonb;
begin
  select coalesce(jsonb_agg(distinct upper(i->>'wl')), '[]'::jsonb), max(s.seen_at) into v_send, v_send_at
    from public.pipeline_snaps s cross join lateral jsonb_array_elements(coalesce(s.items, '[]'::jsonb)) i
   where s.gp_id = p_gp_id and s.kind = 'send_pay';
  with a as (
    select wl, min(jcn) jcn, min(ben) ben, string_agg(distinct work_code, ', ') work_code,
           (array_agg(reason order by array_position(array['none', 'main', 'no_worker', 'check', 'plus'], reason)))[1] reason,
           string_agg(distinct names, '; ') names
      from private.wl_hold_auto(p_gp_id) group by wl),
  m as (select h.*, u.username from public.wl_holds h left join public.profiles u on u.user_id = h.by_user where h.gp_id = p_gp_id),
  r as (
    select coalesce(a.wl, m.wl_no) wl, a.jcn, a.ben, a.work_code, a.reason, a.names,
           m.action manual, m.note, m.username by_name, m.at,
           case when m.action = 'release' then false when m.action = 'hold' then true else a.wl is not null end held
      from a full join m on m.wl_no = a.wl)
  select coalesce(jsonb_agg(jsonb_build_object('wl', r.wl, 'jcn', r.jcn, 'ben', r.ben, 'code', r.work_code, 'reason', r.reason,
            'names', r.names, 'manual', r.manual, 'note', r.note, 'by', r.by_name, 'at', r.at, 'held', r.held,
            'in_send', case when v_send_at is null then null else v_send ? r.wl end)
          order by r.held desc, r.wl), '[]'::jsonb)
    into v_items from r;
  return jsonb_build_object('items', v_items, 'send_at', v_send_at);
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

-- K-Desk (Send Wage List for Payment): the wage lists of this login's GP that must not be sent
create or replace function public.kdesk_wl_holds()
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_gp smallint := private.require_kdesk();
begin
  return jsonb_build_object('wls', coalesce((
    select jsonb_agg(jsonb_build_object('wl', x.wl, 'reason', x.reason, 'names', x.names) order by x.wl)
      from (
        select a.wl, min(a.reason) reason, string_agg(distinct a.names, '; ') names
          from private.wl_hold_auto(v_gp) a
         where not exists (select 1 from public.wl_holds h where h.gp_id = v_gp and h.wl_no = a.wl and h.action = 'release')
         group by a.wl
        union all
        select h.wl_no, 'manual', h.note from public.wl_holds h
         where h.gp_id = v_gp and h.action = 'hold'
           and not exists (select 1 from private.wl_hold_auto(v_gp) a where a.wl = h.wl_no)) x), '[]'::jsonb),
    'at', now());
end $$;

revoke all on function public.admin_wl_holds(smallint) from public, anon;
revoke all on function public.admin_wl_hold_set(smallint, text, text, text) from public, anon;
revoke all on function public.kdesk_wl_holds() from public, anon;
grant execute on function public.admin_wl_holds(smallint) to authenticated;
grant execute on function public.admin_wl_hold_set(smallint, text, text, text) to authenticated;
grant execute on function public.kdesk_wl_holds() to authenticated;

select private.schema_mark(245, 'Hold IAY wage lists without ABPS (Admin + K-Desk Send)');

commit;

notify pgrst, 'reload schema';
