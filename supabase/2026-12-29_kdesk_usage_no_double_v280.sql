-- =====================================================================
-- Gram Setu — K-Desk usage: no double counting (v280, 2026-12-29)
--
-- The same runs were counted twice: once as "GP not known" and again under the
-- GP, and (one PC used for two GPs) under both GPs. This keeps a backup of the
-- table, removes the copies (the first one stays) and stops new ones.
-- Needs v263. Safe to run again.
-- =====================================================================
begin;

create table if not exists public.kdesk_usage_daily_bak_v280 as select * from public.kdesk_usage_daily;
alter table public.kdesk_usage_daily_bak_v280 enable row level security;
revoke all on public.kdesk_usage_daily_bak_v280 from public, anon, authenticated;

-- "GP not known" copies of rows that also sit under a GP
delete from public.kdesk_usage_daily q
 where q.gp_code = '?' and exists (select 1 from public.kdesk_usage_daily x where x.device_id = q.device_id and x.day = q.day
       and x.feature = q.feature and x.gp_code <> '?' and x.ok >= q.ok and x.bad >= q.bad);

-- identical rows under two GPs: keep the one that arrived first
delete from public.kdesk_usage_daily q
 where q.gp_code <> '?' and q.feature not in ('Other GP try', 'Locked 6 h') and (q.ok > 0 or q.bad > 0)
   and exists (select 1 from public.kdesk_usage_daily x where x.device_id = q.device_id and x.day = q.day and x.feature = q.feature
       and x.gp_code <> '?' and x.gp_code <> q.gp_code and x.runs = q.runs and x.ok = q.ok and x.bad = q.bad
       and (x.updated_at, x.gp_code) < (q.updated_at, q.gp_code));

create or replace function public.kdesk_usage_push(p_device text, p_ver text, p_lic jsonb, p_rows jsonb, p_gps jsonb default '[]'::jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare v_dev text := upper(btrim(coalesce(p_device, ''))); v_n integer := 0; r jsonb; v_day date; v_g text; v_f text; v_r integer; v_o integer; v_b integer;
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
    v_r := least(greatest(coalesce((r->>'r')::integer, 0), 0), 10000);
    v_o := least(greatest(coalesce((r->>'o')::integer, 0), 0), 100000);
    v_b := least(greatest(coalesce((r->>'b')::integer, 0), 0), 100000);
    -- v280: the same work sent again under another GP is not counted twice.
    if v_g = '?' then
      if exists (select 1 from public.kdesk_usage_daily x where x.device_id = v_dev and x.day = v_day and x.feature = v_f
                    and x.gp_code <> '?' and x.ok >= v_o and x.bad >= v_b) then continue; end if;
    elsif v_f not in ('Other GP try', 'Locked 6 h') then
      -- an identical row already sits under another GP that this send does not carry: keep that first one
      if exists (select 1 from public.kdesk_usage_daily x where x.device_id = v_dev and x.day = v_day and x.feature = v_f
                    and x.gp_code <> '?' and x.gp_code <> v_g and x.runs = v_r and x.ok = v_o and x.bad = v_b
                    and not exists (select 1 from jsonb_array_elements(p_rows) q
                                     where q->>'g' = x.gp_code and q->>'f' = x.feature and q->>'d' = r->>'d')) then continue; end if;
      delete from public.kdesk_usage_daily x where x.device_id = v_dev and x.day = v_day and x.feature = v_f
                    and x.gp_code = '?' and x.ok <= v_o and x.bad <= v_b;
    end if;
    insert into public.kdesk_usage_daily as u (day, gp_code, device_id, feature, runs, ok, bad)
    values (v_day, v_g, v_dev, v_f, v_r, v_o, v_b)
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

select private.schema_mark(280, 'K-Desk usage: no double counting');

commit;
