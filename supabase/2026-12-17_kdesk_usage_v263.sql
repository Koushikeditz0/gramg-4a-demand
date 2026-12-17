-- v263 (2026-12-17): K-Desk usage per GP → Super Admin "K-Desk usage" page.
-- Koushik: see how many Demand / Allocation / other entries each GP did through K-Desk.
--  * K-Desk 2.16.0 keeps per-day totals on each PC (from its result Excel log) and sends them every 30 min
--    with kdesk_usage_push. Works WITHOUT a Gram Setu login (anon), so VLEs who never log in are counted too.
--  * Only counts: day, GP code (district-block-GP numbers, e.g. "8-5-14"), feature name, runs, ok, failed.
--    Plus the PC's K-Desk Device ID, licence name/type and version. No worker name, Job Card or account number.
--  * The PC sends WHOLE-DAY totals; the row keeps the larger value (greatest), so a resend never double counts
--    and an old run dropping out of the PC's 30-day log never lowers a number.
--  * Size: one row per day × GP × PC × feature ≈ 30k rows a year for 10 GPs (≈ 3-5 MB).
--  * admin_kdesk_usage(from, to) = Super Admin only.
-- Safe to re-run.

create table if not exists public.kdesk_usage_daily (
  day        date        not null,
  gp_code    text        not null,          -- "8-5-14" or "?" when the page GP was not known
  device_id  text        not null,
  feature    text        not null,
  runs       integer     not null default 0,
  ok         integer     not null default 0,
  bad        integer     not null default 0,
  updated_at timestamptz not null default now(),
  primary key (day, gp_code, device_id, feature)
);
create index if not exists kdesk_usage_daily_gp_day on public.kdesk_usage_daily (gp_code, day);
alter table public.kdesk_usage_daily enable row level security;   -- no policies: only the functions below read/write

create table if not exists public.kdesk_usage_devices (
  device_id  text        primary key,
  licensee   text,
  lic_type   text,          -- KH1..KH5 / trial
  lic_gps    text,          -- GP codes written in the key (KH4/KH5)
  version    text,
  first_seen timestamptz not null default now(),
  last_seen  timestamptz not null default now(),
  pushes     integer     not null default 0
);
alter table public.kdesk_usage_devices enable row level security;

create table if not exists public.kdesk_usage_gps (    -- GP names K-Desk learned from the portal header
  gp_code    text primary key,
  name       text,
  block      text,
  updated_at timestamptz not null default now()
);
alter table public.kdesk_usage_gps enable row level security;

revoke all on public.kdesk_usage_daily, public.kdesk_usage_devices, public.kdesk_usage_gps from public, anon, authenticated;

-- p_rows = [{d:"2026-12-17", g:"8-5-14", f:"Work Demand", r:3, o:120, b:2}, …]  (max 400)
-- p_gps  = [{g:"8-5-14", n:"Petla", b:"Coochbehar-II"}, …]                  (max 50)
create or replace function public.kdesk_usage_push(p_device text, p_ver text, p_lic jsonb, p_rows jsonb, p_gps jsonb default '[]'::jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare v_dev text := upper(btrim(coalesce(p_device, ''))); v_n integer := 0; r jsonb; v_day date; v_g text; v_f text;
begin
  if v_dev !~ '^K[A-Z]-[A-Z0-9]{4,6}-[A-Z0-9]{4,6}$' then raise exception 'BAD_DEVICE' using errcode = '22023'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 400 then raise exception 'BAD_INPUT' using errcode = '22023'; end if;

  insert into public.kdesk_usage_devices as d (device_id, licensee, lic_type, lic_gps, version, pushes)
  values (v_dev, left(p_lic->>'name', 80), left(p_lic->>'type', 10), left(p_lic->>'gps', 300), left(p_ver, 20), 1)
  on conflict (device_id) do update set licensee = coalesce(excluded.licensee, d.licensee), lic_type = coalesce(excluded.lic_type, d.lic_type),
    lic_gps = coalesce(excluded.lic_gps, d.lic_gps), version = coalesce(excluded.version, d.version), last_seen = now(), pushes = d.pushes + 1;

  for r in select * from jsonb_array_elements(p_rows) loop
    begin v_day := (r->>'d')::date; exception when others then continue; end;
    if v_day is null or v_day < current_date - 40 or v_day > current_date + 1 then continue; end if;
    v_g := coalesce(nullif(btrim(r->>'g'), ''), '?');
    if v_g <> '?' and v_g !~ '^\d{1,2}-\d{1,3}-\d{1,3}$' then continue; end if;
    v_f := left(nullif(btrim(r->>'f'), ''), 40);
    if v_f is null then continue; end if;
    insert into public.kdesk_usage_daily as u (day, gp_code, device_id, feature, runs, ok, bad)
    values (v_day, v_g, v_dev, v_f,
            least(greatest(coalesce((r->>'r')::integer, 0), 0), 10000),
            least(greatest(coalesce((r->>'o')::integer, 0), 0), 100000),
            least(greatest(coalesce((r->>'b')::integer, 0), 0), 100000))
    on conflict (day, gp_code, device_id, feature) do update
      set runs = greatest(u.runs, excluded.runs), ok = greatest(u.ok, excluded.ok), bad = greatest(u.bad, excluded.bad), updated_at = now();
    v_n := v_n + 1;
  end loop;

  if jsonb_typeof(p_gps) = 'array' then
    insert into public.kdesk_usage_gps as g (gp_code, name, block)
    select x->>'g', left(btrim(x->>'n'), 60), left(btrim(x->>'b'), 60)
      from (select x from jsonb_array_elements(p_gps) x limit 50) t
     where coalesce(x->>'g', '') ~ '^\d{1,2}-\d{1,3}-\d{1,3}$' and coalesce(btrim(x->>'n'), '') <> ''
    on conflict (gp_code) do update set name = excluded.name, block = coalesce(excluded.block, g.block), updated_at = now();
  end if;
  return jsonb_build_object('saved', v_n);
end $function$;
revoke all on function public.kdesk_usage_push(text, text, jsonb, jsonb, jsonb) from public;
grant execute on function public.kdesk_usage_push(text, text, jsonb, jsonb, jsonb) to anon, authenticated;

-- Super Admin page. GP code "8-5-14" ↔ gram_panchayats.jc_prefix "WB-08-005-014" (numbers compared).
create or replace function public.admin_kdesk_usage(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare v_uid uuid := private.require_super_admin(); v_from date := coalesce(p_from, current_date - 6); v_to date := coalesce(p_to, current_date);
begin
  if v_to - v_from > 400 then v_from := v_to - 400; end if;
  return jsonb_build_object(
    'from', v_from, 'to', v_to,
    'rows', (select coalesce(jsonb_agg(jsonb_build_object('g', gp_code, 'f', feature, 'r', r, 'o', o, 'b', b)), '[]'::jsonb) from (
              select gp_code, feature, sum(runs) r, sum(ok) o, sum(bad) b from public.kdesk_usage_daily
               where day between v_from and v_to group by 1, 2) t),
    'days', (select coalesce(jsonb_agg(jsonb_build_object('d', day, 'g', gp_code, 'f', feature, 'o', o, 'r', r)), '[]'::jsonb) from (
              select day, gp_code, feature, sum(ok) o, sum(runs) r from public.kdesk_usage_daily
               where day between v_from and v_to group by 1, 2, 3) t),
    'last', (select coalesce(jsonb_object_agg(gp_code, at), '{}'::jsonb) from (
              select gp_code, max(updated_at) at from public.kdesk_usage_daily group by 1) t),
    'devices', (select coalesce(jsonb_agg(jsonb_build_object('id', d.device_id, 'name', d.licensee, 'type', d.lic_type, 'ver', d.version,
                                  'seen', d.last_seen, 'gps', x.gps)), '[]'::jsonb)
                  from public.kdesk_usage_devices d
                  left join lateral (select jsonb_agg(distinct u.gp_code) gps from public.kdesk_usage_daily u
                                      where u.device_id = d.device_id and u.day > current_date - 60) x on true),
    'names', (select coalesce(jsonb_object_agg(gp_code, jsonb_build_object('n', name, 'b', block)), '{}'::jsonb) from public.kdesk_usage_gps),
    'gs', (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'n', g.name, 'jc', g.jc_prefix)), '[]'::jsonb) from public.gram_panchayats g));
end $function$;
revoke all on function public.admin_kdesk_usage(date, date) from public, anon;
grant execute on function public.admin_kdesk_usage(date, date) to authenticated;

select private.schema_mark(263, 'K-Desk usage per GP (counts only) for Super Admin');
