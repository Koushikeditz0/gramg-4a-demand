-- v264 (2026-12-17): K-Desk usage page → "Tried on other GP" box (needs v263).
-- K-Desk 2.17.0 counts each time it is opened on a GP outside the PC's licence ("Other GP try") and each
-- 6-hour lock ("Locked 6 h"), and sends them with the normal usage counts (same table, no new table).
-- admin_kdesk_usage now also returns 'tries': per day × GP × PC, with the PC's licence name/type.
-- On the 3rd try within 24 h K-Desk locks that PC for 6 h. Only the Super Admin can unlock it earlier:
-- admin_kdesk_unlock(device) → kdesk_unlocks; K-Desk asks kdesk_unlock_status(device) while locked.
-- Safe to re-run.

create table if not exists public.kdesk_unlocks (
  device_id  text primary key,
  unlock_at  timestamptz not null default now(),
  by_user    uuid
);
alter table public.kdesk_unlocks enable row level security;
revoke all on public.kdesk_unlocks from public, anon, authenticated;

create or replace function public.admin_kdesk_unlock(p_device text)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare v_uid uuid := private.require_super_admin(); v_dev text := upper(btrim(coalesce(p_device, '')));
begin
  if v_dev !~ '^K[A-Z]-[A-Z0-9]{4,6}-[A-Z0-9]{4,6}$' then raise exception 'BAD_DEVICE' using errcode = '22023'; end if;
  insert into public.kdesk_unlocks (device_id, unlock_at, by_user) values (v_dev, now(), v_uid)
  on conflict (device_id) do update set unlock_at = now(), by_user = v_uid;
  return jsonb_build_object('ok', true, 'at', now());
end $function$;
revoke all on function public.admin_kdesk_unlock(text) from public, anon;
grant execute on function public.admin_kdesk_unlock(text) to authenticated;

-- epoch ms of the Super Admin's last unlock for this PC, only if it is newer than the PC's last reported lock
create or replace function public.kdesk_unlock_status(p_device text)
returns bigint language sql stable security definer set search_path to '' as $function$
  select (extract(epoch from k.unlock_at) * 1000)::bigint
    from public.kdesk_unlocks k
   where k.device_id = upper(btrim(coalesce(p_device, '')))
     and k.unlock_at > coalesce((select max(u.updated_at) from public.kdesk_usage_daily u
                                  where u.device_id = k.device_id and u.feature = 'Locked 6 h'), '-infinity'::timestamptz) - interval '1 day'
     and k.unlock_at > now() - interval '1 day';
$function$;
revoke all on function public.kdesk_unlock_status(text) from public;
grant execute on function public.kdesk_unlock_status(text) to anon, authenticated;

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
    'tries7', (select coalesce(sum(ok), 0) from public.kdesk_usage_daily where feature = 'Other GP try' and day > current_date - 7),
    'names', (select coalesce(jsonb_object_agg(gp_code, jsonb_build_object('n', name, 'b', block)), '{}'::jsonb) from public.kdesk_usage_gps),
    'gs', (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'n', g.name, 'jc', g.jc_prefix)), '[]'::jsonb) from public.gram_panchayats g));
end $function$;
revoke all on function public.admin_kdesk_usage(date, date) from public, anon;
grant execute on function public.admin_kdesk_usage(date, date) to authenticated;

select private.schema_mark(264, 'K-Desk usage: tries on a GP outside the licence + Super Admin unlock');
