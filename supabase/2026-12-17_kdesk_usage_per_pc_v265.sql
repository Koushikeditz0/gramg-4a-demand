-- v265 (2026-12-17): K-Desk usage → per GP, entries split by PC / key (Koushik: one GP can have 2 keys/PCs,
-- e.g. Matalhat: "this key did so many entries, that key so many"). admin_kdesk_usage also returns 'bydev'
-- (GP × PC × tool, with the latest send time). Needs v263 + v264. Safe to re-run.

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
              select gp_code, max(updated_at) at from public.kdesk_usage_daily
               where feature not in ('Other GP try', 'Locked 6 h') group by 1) t),
    'devices', (select coalesce(jsonb_agg(jsonb_build_object('id', d.device_id, 'name', d.licensee, 'type', d.lic_type, 'ver', d.version,
                                  'seen', d.last_seen, 'gps', x.gps)), '[]'::jsonb)
                  from public.kdesk_usage_devices d
                  left join lateral (select jsonb_agg(distinct u.gp_code) gps from public.kdesk_usage_daily u
                                      where u.device_id = d.device_id and u.day > current_date - 60
                                        and u.feature not in ('Other GP try', 'Locked 6 h')) x on true),
    'tries', (select coalesce(jsonb_agg(jsonb_build_object('d', u.day, 'g', u.gp_code, 'dev', u.device_id, 'n', u.ok, 'lock', u.feature = 'Locked 6 h',
                                'at', u.updated_at, 'name', d.licensee, 'type', d.lic_type, 'lgps', d.lic_gps, 'unlocked', k.unlock_at) order by u.updated_at desc), '[]'::jsonb)
                from public.kdesk_usage_daily u left join public.kdesk_usage_devices d on d.device_id = u.device_id
                left join public.kdesk_unlocks k on k.device_id = u.device_id
               where u.day between v_from and v_to and u.feature in ('Other GP try', 'Locked 6 h')),
    'bydev', (select coalesce(jsonb_agg(jsonb_build_object('g', gp_code, 'dev', device_id, 'f', feature, 'o', o, 'b', b, 'r', r, 'at', at)), '[]'::jsonb) from (
              select gp_code, device_id, feature, sum(ok) o, sum(bad) b, sum(runs) r, max(updated_at) at from public.kdesk_usage_daily
               where day between v_from and v_to and feature not in ('Other GP try', 'Locked 6 h') group by 1, 2, 3) t),
    'tries7', (select coalesce(sum(ok), 0) from public.kdesk_usage_daily where feature = 'Other GP try' and day > current_date - 7),
    'names', (select coalesce(jsonb_object_agg(gp_code, jsonb_build_object('n', name, 'b', block)), '{}'::jsonb) from public.kdesk_usage_gps),
    'gs', (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'n', g.name, 'jc', g.jc_prefix)), '[]'::jsonb) from public.gram_panchayats g));
end $function$;
revoke all on function public.admin_kdesk_usage(date, date) from public, anon;
grant execute on function public.admin_kdesk_usage(date, date) to authenticated;

select private.schema_mark(265, 'K-Desk usage: entries per GP split by PC / key');
