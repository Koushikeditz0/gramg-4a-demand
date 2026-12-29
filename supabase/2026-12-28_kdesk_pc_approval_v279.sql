-- =====================================================================
-- Gram Setu — K-Desk PC approval (v279, 2026-12-28)
--
-- A new PC without a key asks here before its Trial starts: Super Admin →
-- K-Desk usage → "PC approval" → Approve (3 days) or Block. Block works on
-- any PC, also one with a key. Only K-Desk versions that have this check are
-- affected. Sent by the PC: Device ID, version, "trial"/"key", GP code+name.
-- Supabase dashboard → SQL Editor → paste all → Run. Safe to run again.
-- =====================================================================
begin;

create table if not exists public.kdesk_pc_access (
  device_id  text primary key,
  status     text not null default 'pending' check (status in ('pending','approved','blocked')),
  kind       text not null default 'trial' check (kind in ('trial','key')),
  gp_code    text,
  gp_name    text,
  version    text,
  until      timestamptz,            -- Trial ends (set by Approve)
  first_seen timestamptz not null default now(),
  last_seen  timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid
);
alter table public.kdesk_pc_access enable row level security;   -- no policies: only the functions below
revoke all on public.kdesk_pc_access from public, anon, authenticated;

create or replace function public.kdesk_pc_check(p_device text, p_ver text, p_kind text, p_gp text default '', p_gp_name text default '')
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare v_dev text := upper(btrim(coalesce(p_device, ''))); v_kind text := case when p_kind = 'key' then 'key' else 'trial' end;
        v_gp text := nullif(left(btrim(coalesce(p_gp, '')), 20), ''); v_name text := nullif(left(btrim(coalesce(p_gp_name, '')), 60), '');
        r public.kdesk_pc_access;
begin
  if v_dev !~ '^K[A-Z]-[A-Z0-9]{4,6}-[A-Z0-9]{4,6}$' then raise exception 'BAD_DEVICE' using errcode = '22023'; end if;
  update public.kdesk_pc_access a set last_seen = now(), kind = v_kind, version = left(coalesce(p_ver, ''), 20),
         gp_code = coalesce(v_gp, a.gp_code), gp_name = coalesce(v_name, a.gp_name)
   where a.device_id = v_dev returning * into r;
  if r.device_id is null then
    -- cap: a flood of made-up Device IDs cannot grow the table for ever
    if (select count(*) from public.kdesk_pc_access where status = 'pending') < 500 then
      insert into public.kdesk_pc_access (device_id, kind, gp_code, gp_name, version)
      values (v_dev, v_kind, v_gp, v_name, left(coalesce(p_ver, ''), 20))
      on conflict (device_id) do nothing;
    end if;
    return jsonb_build_object('status', 'pending', 'until', null, 'now', (extract(epoch from now()) * 1000)::bigint);
  end if;
  return jsonb_build_object('status', r.status, 'until', (extract(epoch from r.until) * 1000)::bigint,
                            'now', (extract(epoch from now()) * 1000)::bigint);
end $function$;
revoke all on function public.kdesk_pc_check(text, text, text, text, text) from public;
grant execute on function public.kdesk_pc_check(text, text, text, text, text) to anon, authenticated;

create or replace function public.admin_kdesk_pcs()
returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare v_uid uuid := private.require_super_admin();
begin
  return coalesce((select jsonb_agg(to_jsonb(x) - 'decided_by' order by (x.status = 'pending' and x.kind = 'trial') desc, x.last_seen desc)
                     from (select * from public.kdesk_pc_access order by (status = 'pending' and kind = 'trial') desc, last_seen desc limit 300) x), '[]'::jsonb);
end $function$;
revoke all on function public.admin_kdesk_pcs() from public, anon;
grant execute on function public.admin_kdesk_pcs() to authenticated;

create or replace function public.admin_kdesk_pc_set(p_device text, p_action text)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare v_uid uuid := private.require_super_admin(); r public.kdesk_pc_access;
begin
  if p_action not in ('approve', 'block', 'unblock') then raise exception 'BAD_ACTION' using errcode = '22023'; end if;
  update public.kdesk_pc_access a set
         status = case p_action when 'approve' then 'approved' when 'block' then 'blocked' else 'pending' end,
         until  = case p_action when 'approve' then now() + interval '3 days' else null end,
         decided_at = now(), decided_by = v_uid
   where a.device_id = upper(btrim(coalesce(p_device, ''))) returning * into r;
  if r.device_id is null then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  return to_jsonb(r) - 'decided_by';
end $function$;
revoke all on function public.admin_kdesk_pc_set(text, text) from public, anon;
grant execute on function public.admin_kdesk_pc_set(text, text) to authenticated;

select private.schema_mark(279, 'K-Desk PC approval');

commit;
