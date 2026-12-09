-- =====================================================================
-- v255 · Setu Talk: group chat of each GP (2026-12-09)
--
-- One group per Gram Panchayat: every active supervisor (gp_user) of the
-- GP + its GP Admin + the Super Admin. Work talk only: text, links
-- (tutorial videos) and photos (tutorial screenshots).
--
-- Admin controls (Admin panel → Team & Access → Setu Talk):
--   * delete any message (soft: supervisors see "Admin মুছে দিয়েছেন",
--     Admin can still see it and bring it back)
--   * pin a message (shown on top of the chat)
--   * mute a supervisor (1 hour / 24 hours / 7 days) or ban (cannot read either)
--   * switches per GP: group on/off · Admin only · supervisors may send photos
--   * Super Admin can send one message to many GPs at once
--
-- Limits (checked here, not only in the app):
--   * text ≤ 1000 characters, never an Aadhaar number (private.sr_no_aadhaar, v234)
--   * supervisor: 1 message per 5 seconds, 30 per hour, 10 photos per day
--   * photo = JPEG in Cloudflare R2 through the gramg-photo Worker (≤ 600 KB),
--     path <gp>/<uploader>/r2c<...>.jpg; supervisor photos are removed from R2
--     after 90 days, photos of deleted messages after 7 days (Admin page does it)
--   * a message reported by 3 supervisors is hidden until the Admin looks at it
--
-- All tables are closed (RLS on, no policies): everything goes through the
-- functions below, like the rest of Gram Setu. The app asks for new
-- messages every few seconds while the chat is open.
--
-- Needs v234 (private.sr_no_aadhaar, private.sr_name).
-- Supabase dashboard → SQL Editor → paste all → Run. Safe to run twice.
-- =====================================================================
begin;

-- ---------------------------------------------------------------- tables
create table if not exists public.chat_settings (
  gp_id          smallint primary key references public.gram_panchayats(id),
  enabled        boolean not null default true,
  admin_only     boolean not null default false,
  images_allowed boolean not null default true,
  updated_at     timestamptz not null default now(),
  updated_by     uuid
);
alter table public.chat_settings enable row level security;
revoke all on public.chat_settings from anon, authenticated;

create table if not exists public.chat_messages (
  id               bigint generated always as identity primary key,
  gp_id            smallint not null references public.gram_panchayats(id),
  user_id          uuid not null,
  by_admin         boolean not null default false,
  body             text check (body is null or char_length(body) between 1 and 1000),
  image_path       text,
  image_kb         integer,
  pinned           boolean not null default false,
  hidden           boolean not null default false,          -- 3 reports: hidden until the Admin decides
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),       -- any later change (delete, pin, hide) → app refreshes it
  deleted_at       timestamptz,
  deleted_by       uuid,
  image_purged_at  timestamptz,
  constraint chat_messages_has_content check (body is not null or image_path is not null)
);
create index if not exists chat_messages_gp_idx on public.chat_messages (gp_id, id desc);
create index if not exists chat_messages_upd_idx on public.chat_messages (gp_id, updated_at);
create index if not exists chat_messages_user_idx on public.chat_messages (user_id, created_at desc);
create index if not exists chat_messages_img_idx on public.chat_messages (image_path) where image_path is not null;
alter table public.chat_messages enable row level security;
revoke all on public.chat_messages from anon, authenticated;

create table if not exists public.chat_member_state (
  gp_id         smallint not null references public.gram_panchayats(id),
  user_id       uuid not null,
  muted_until   timestamptz,
  banned        boolean not null default false,
  last_read_id  bigint not null default 0,
  last_seen_at  timestamptz,
  updated_at    timestamptz not null default now(),
  primary key (gp_id, user_id)
);
alter table public.chat_member_state enable row level security;
revoke all on public.chat_member_state from anon, authenticated;

create table if not exists public.chat_reports (
  message_id  bigint not null references public.chat_messages(id) on delete cascade,
  user_id     uuid not null,
  created_at  timestamptz not null default now(),
  primary key (message_id, user_id)
);
alter table public.chat_reports enable row level security;
revoke all on public.chat_reports from anon, authenticated;

-- ---------------------------------------------------------------- helpers
create or replace function private.chat_settings_of(p_gp smallint)
returns public.chat_settings language plpgsql stable security definer set search_path to '' as $$
declare s public.chat_settings;
begin
  select * into s from public.chat_settings c where c.gp_id = p_gp;
  if not found then s.gp_id := p_gp; s.enabled := true; s.admin_only := false; s.images_allowed := true; end if;
  return s;
end $$;

create or replace function private.chat_settings_json(p_gp smallint)
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('enabled', s.enabled, 'admin_only', s.admin_only, 'images', s.images_allowed)
    from private.chat_settings_of(p_gp) s
$$;

-- one message for the app. p_admin = the caller is an Admin (sees deleted / hidden text, reports)
create or replace function private.chat_json(m public.chat_messages, p_admin boolean)
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object(
    'id', m.id, 'uid', m.user_id, 'name', private.sr_name(m.user_id), 'admin', m.by_admin,
    'body', case when p_admin or (m.deleted_at is null and not m.hidden) then m.body end,
    'img', case when (p_admin or (m.deleted_at is null and not m.hidden)) and m.image_purged_at is null then m.image_path end,
    'img_gone', m.image_path is not null and m.image_purged_at is not null,
    'kb', m.image_kb, 'pin', m.pinned, 'at', m.created_at,
    'del', m.deleted_at is not null, 'hidden', m.hidden,
    'mine', m.user_id = auth.uid())
  || case when p_admin then jsonb_build_object(
       'del_by', case when m.deleted_by is not null then private.sr_name(m.deleted_by) end,
       'del_at', m.deleted_at,
       'reports', (select count(*) from public.chat_reports r where r.message_id = m.id))
     else '{}'::jsonb end
$$;

-- supervisor's own mute / ban
create or replace function private.chat_me(p_gp smallint)
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object(
    'muted_until', case when s.muted_until > now() then s.muted_until end,
    'banned', coalesce(s.banned, false),
    'last_read', coalesce(s.last_read_id, 0))
  from (select 1) x left join public.chat_member_state s on s.gp_id = p_gp and s.user_id = auth.uid()
$$;

create or replace function private.chat_clean(p_body text)
returns text language plpgsql immutable set search_path to '' as $$
declare v text := nullif(btrim(regexp_replace(coalesce(p_body, ''), '\r\n?', E'\n', 'g')), '');
begin
  if v is null then return null; end if;
  v := regexp_replace(v, E'\n{3,}', E'\n\n', 'g');
  if char_length(v) > 1000 then raise exception 'TOO_LONG' using errcode = '22023'; end if;
  perform private.sr_no_aadhaar(v);
  return v;
end $$;

-- the photo must be the caller's own upload in R2: <gp>/<caller>/r2c<...>.jpg
create or replace function private.chat_check_image(p_path text, p_gp smallint)
returns void language plpgsql stable set search_path to '' as $$
begin
  if p_path is null then return; end if;
  if p_path !~ ('^' || p_gp::text || '/' || auth.uid()::text || '/r2c[A-Za-z0-9_-]{1,76}\.jpg$') then
    raise exception 'BAD_IMAGE' using errcode = '22023';
  end if;
end $$;

-- the feed of one GP: newest p_limit messages (p_after = 0) or only what is new / changed
create or replace function private.chat_feed_of(p_gp smallint, p_after bigint, p_since timestamptz, p_admin boolean, p_limit integer)
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object(
    'now', now(),
    'settings', private.chat_settings_json(p_gp),
    'msgs', coalesce((
      select jsonb_agg(private.chat_json(m, p_admin) order by m.id)
        from (select * from public.chat_messages c
               where c.gp_id = p_gp
                 and (case when coalesce(p_after, 0) = 0 then true
                           else c.id > p_after or (p_since is not null and c.updated_at > p_since) end)
               order by c.id desc limit greatest(1, least(coalesce(p_limit, 60), 200))) m), '[]'::jsonb),
    'pinned', coalesce((
      select jsonb_agg(private.chat_json(m, p_admin) order by m.id desc)
        from (select * from public.chat_messages c
               where c.gp_id = p_gp and c.pinned and c.deleted_at is null and not c.hidden
               order by c.id desc limit 3) m), '[]'::jsonb))
$$;

-- ---------------------------------------------------------------- supervisor
create or replace function private.chat_require_member()
returns smallint language plpgsql stable security definer set search_path to '' as $$
declare v_gp smallint := private.require_gp_user();
begin
  if exists (select 1 from public.chat_member_state s where s.gp_id = v_gp and s.user_id = auth.uid() and s.banned) then
    raise exception 'CHAT_BANNED' using errcode = '42501';
  end if;
  return v_gp;
end $$;

-- p_after = id of the newest message the phone has (0 = first open), p_since = "now" of the last answer
create or replace function public.chat_feed(p_after bigint default 0, p_since timestamptz default null, p_older_than bigint default null)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_gp smallint := private.require_gp_user(); v_me jsonb := private.chat_me(v_gp);
begin
  if (v_me ->> 'banned')::boolean then
    return jsonb_build_object('now', now(), 'me', v_me, 'settings', private.chat_settings_json(v_gp), 'msgs', '[]'::jsonb, 'pinned', '[]'::jsonb);
  end if;
  if p_older_than is not null then   -- "আগের মেসেজ" button
    return jsonb_build_object('now', now(), 'me', v_me, 'older', coalesce((
      select jsonb_agg(private.chat_json(m, false) order by m.id)
        from (select * from public.chat_messages c where c.gp_id = v_gp and c.id < p_older_than order by c.id desc limit 60) m), '[]'::jsonb));
  end if;
  return private.chat_feed_of(v_gp, p_after, p_since, false, 60) || jsonb_build_object('me', v_me, 'gp', v_gp);
end $$;

-- Home card: is the group on, unread count, newest message (Admin's first)
create or replace function public.chat_home()
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_gp smallint := private.require_gp_user(); v_me jsonb := private.chat_me(v_gp); v_last bigint;
begin
  v_last := (v_me ->> 'last_read')::bigint;
  if (v_me ->> 'banned')::boolean then return jsonb_build_object('enabled', false, 'banned', true); end if;
  return jsonb_build_object(
    'enabled', (private.chat_settings_json(v_gp) ->> 'enabled')::boolean,
    'unread', (select count(*) from public.chat_messages c
                where c.gp_id = v_gp and c.id > v_last and c.deleted_at is null and not c.hidden and c.user_id <> auth.uid()),
    'last', (select private.chat_json(c, false) from public.chat_messages c
              where c.gp_id = v_gp and c.deleted_at is null and not c.hidden
              order by (c.by_admin and c.id > v_last) desc, c.id desc limit 1));
end $$;

create or replace function public.chat_send(p_body text, p_image_path text default null, p_image_kb integer default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_gp smallint := private.chat_require_member(); s public.chat_settings; v_me jsonb; v_body text; m public.chat_messages;
begin
  s := private.chat_settings_of(v_gp);
  if not s.enabled then raise exception 'CHAT_OFF' using errcode = '42501'; end if;
  if s.admin_only then raise exception 'ADMIN_ONLY' using errcode = '42501'; end if;
  v_me := private.chat_me(v_gp);
  if v_me ->> 'muted_until' is not null then raise exception 'MUTED' using errcode = '42501', hint = v_me ->> 'muted_until'; end if;
  v_body := private.chat_clean(p_body);
  p_image_path := nullif(btrim(coalesce(p_image_path, '')), '');
  if v_body is null and p_image_path is null then raise exception 'EMPTY' using errcode = '22023'; end if;
  if p_image_path is not null then
    if not s.images_allowed then raise exception 'NO_IMAGES' using errcode = '42501'; end if;
    perform private.chat_check_image(p_image_path, v_gp);
    if (select count(*) from public.chat_messages c where c.user_id = auth.uid() and c.image_path is not null
          and c.created_at > now() - interval '24 hours') >= 10 then
      raise exception 'IMAGE_LIMIT' using errcode = '54000';
    end if;
  end if;
  if exists (select 1 from public.chat_messages c where c.user_id = auth.uid() and c.created_at > now() - interval '5 seconds') then
    raise exception 'TOO_FAST' using errcode = '54000';
  end if;
  if (select count(*) from public.chat_messages c where c.user_id = auth.uid() and c.created_at > now() - interval '1 hour') >= 30 then
    raise exception 'HOUR_LIMIT' using errcode = '54000';
  end if;
  insert into public.chat_messages (gp_id, user_id, by_admin, body, image_path, image_kb)
  values (v_gp, auth.uid(), false, v_body, p_image_path, least(greatest(coalesce(p_image_kb, 0), 0), 2000))
  returning * into m;
  return private.chat_json(m, false);
end $$;

-- the supervisor has read up to this message
create or replace function public.chat_read(p_last_id bigint)
returns void language plpgsql security definer set search_path to '' as $$
declare v_gp smallint := private.require_gp_user();
begin
  insert into public.chat_member_state as s (gp_id, user_id, last_read_id, last_seen_at)
  values (v_gp, auth.uid(), greatest(coalesce(p_last_id, 0), 0), now())
  on conflict (gp_id, user_id) do update
    set last_read_id = greatest(s.last_read_id, excluded.last_read_id), last_seen_at = now();
end $$;

-- "Admin-কে জানাও": 3 different supervisors → hidden until the Admin decides
create or replace function public.chat_report(p_id bigint)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_gp smallint := private.chat_require_member(); v_n int;
begin
  if not exists (select 1 from public.chat_messages c where c.id = p_id and c.gp_id = v_gp and c.deleted_at is null
                   and not c.by_admin and c.user_id <> auth.uid()) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  insert into public.chat_reports (message_id, user_id) values (p_id, auth.uid()) on conflict do nothing;
  select count(*) into v_n from public.chat_reports r where r.message_id = p_id;
  if v_n >= 3 then
    update public.chat_messages c set hidden = true, updated_at = now() where c.id = p_id and not c.hidden;
  end if;
  return jsonb_build_object('reports', v_n, 'hidden', v_n >= 3);
end $$;

-- ---------------------------------------------------------------- Admin
create or replace function public.admin_chat_feed(p_gp_id smallint, p_after bigint default 0, p_since timestamptz default null, p_older_than bigint default null)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id);
begin
  if p_older_than is not null then
    return jsonb_build_object('now', now(), 'older', coalesce((
      select jsonb_agg(private.chat_json(m, true) order by m.id)
        from (select * from public.chat_messages c where c.gp_id = p_gp_id and c.id < p_older_than order by c.id desc limit 100) m), '[]'::jsonb));
  end if;
  return private.chat_feed_of(p_gp_id, p_after, p_since, true, 100)
      || jsonb_build_object('super', private.sr_is_super());
end $$;

-- send to one GP, or (Super Admin) to many GPs at once. The photo was uploaded once under the first GP.
create or replace function public.admin_chat_send(p_gp_ids smallint[], p_body text, p_image_path text default null,
                                                  p_image_kb integer default null, p_pin boolean default false)
returns integer language plpgsql security definer set search_path to '' as $$
declare v_gp smallint; v_body text := private.chat_clean(p_body); v_n int := 0; v_first smallint;
begin
  p_gp_ids := array(select distinct x from unnest(coalesce(p_gp_ids, '{}')) x where x is not null);
  if coalesce(array_length(p_gp_ids, 1), 0) = 0 then raise exception 'BAD_INPUT' using errcode = '22023'; end if;
  if array_length(p_gp_ids, 1) > 1 and not private.sr_is_super() then raise exception 'NOT_AUTHORIZED' using errcode = '42501'; end if;
  p_image_path := nullif(btrim(coalesce(p_image_path, '')), '');
  if v_body is null and p_image_path is null then raise exception 'EMPTY' using errcode = '22023'; end if;
  if p_image_path is not null then
    v_first := split_part(p_image_path, '/', 1)::smallint;
    if not (v_first = any (p_gp_ids)) then raise exception 'BAD_IMAGE' using errcode = '22023'; end if;
    perform private.chat_check_image(p_image_path, v_first);
  end if;
  foreach v_gp in array p_gp_ids loop
    perform private.require_admin_gp(v_gp);
    insert into public.chat_messages (gp_id, user_id, by_admin, body, image_path, image_kb, pinned)
    values (v_gp, auth.uid(), true, v_body, p_image_path, least(greatest(coalesce(p_image_kb, 0), 0), 2000), coalesce(p_pin, false));
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

-- delete (p_undo = false) or bring back (p_undo = true); also clears "hidden" after reports
create or replace function public.admin_chat_delete(p_id bigint, p_undo boolean default false)
returns void language plpgsql security definer set search_path to '' as $$
declare v_gp smallint;
begin
  select c.gp_id into v_gp from public.chat_messages c where c.id = p_id;
  perform private.require_admin_gp(coalesce(v_gp, -1)::smallint);
  if coalesce(p_undo, false) then
    update public.chat_messages c set deleted_at = null, deleted_by = null, hidden = false, updated_at = now() where c.id = p_id;
    delete from public.chat_reports r where r.message_id = p_id;
  else
    update public.chat_messages c set deleted_at = now(), deleted_by = auth.uid(), pinned = false, updated_at = now()
     where c.id = p_id and c.deleted_at is null;
  end if;
end $$;

create or replace function public.admin_chat_pin(p_id bigint, p_on boolean)
returns void language plpgsql security definer set search_path to '' as $$
declare v_gp smallint;
begin
  select c.gp_id into v_gp from public.chat_messages c where c.id = p_id;
  perform private.require_admin_gp(coalesce(v_gp, -1)::smallint);
  update public.chat_messages c set pinned = coalesce(p_on, false), updated_at = now() where c.id = p_id and c.deleted_at is null;
end $$;

-- mute_1h · mute_24h · mute_7d · unmute · ban · unban (only supervisors of this GP)
create or replace function public.admin_chat_member(p_gp_id smallint, p_user_id uuid, p_action text)
returns void language plpgsql security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id); v_until timestamptz;
begin
  if not exists (select 1 from public.profiles p where p.user_id = p_user_id and p.gp_id = p_gp_id and p.role = 'gp_user') then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  insert into public.chat_member_state (gp_id, user_id) values (p_gp_id, p_user_id) on conflict do nothing;
  v_until := case p_action when 'mute_1h' then now() + interval '1 hour' when 'mute_24h' then now() + interval '24 hours'
                           when 'mute_7d' then now() + interval '7 days' end;
  if p_action like 'mute\_%' then
    update public.chat_member_state s set muted_until = v_until, updated_at = now() where s.gp_id = p_gp_id and s.user_id = p_user_id;
  elsif p_action = 'unmute' then
    update public.chat_member_state s set muted_until = null, updated_at = now() where s.gp_id = p_gp_id and s.user_id = p_user_id;
  elsif p_action = 'ban' then
    update public.chat_member_state s set banned = true, updated_at = now() where s.gp_id = p_gp_id and s.user_id = p_user_id;
  elsif p_action = 'unban' then
    update public.chat_member_state s set banned = false, muted_until = null, updated_at = now() where s.gp_id = p_gp_id and s.user_id = p_user_id;
  else
    raise exception 'BAD_INPUT' using errcode = '22023';
  end if;
end $$;

create or replace function public.admin_chat_settings(p_gp_id smallint, p_enabled boolean, p_admin_only boolean, p_images boolean)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id);
begin
  insert into public.chat_settings as s (gp_id, enabled, admin_only, images_allowed, updated_at, updated_by)
  values (p_gp_id, coalesce(p_enabled, true), coalesce(p_admin_only, false), coalesce(p_images, true), now(), v_uid)
  on conflict (gp_id) do update
    set enabled = excluded.enabled, admin_only = excluded.admin_only, images_allowed = excluded.images_allowed,
        updated_at = now(), updated_by = v_uid;
  return private.chat_settings_json(p_gp_id);
end $$;

-- supervisors of the GP with their state, last seen, messages in 30 days; plus space used
create or replace function public.admin_chat_members(p_gp_id smallint)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id);
begin
  return jsonb_build_object(
    'members', coalesce((select jsonb_agg(jsonb_build_object(
        'user_id', p.user_id, 'name', coalesce(nullif(p.full_name, ''), p.username), 'username', p.username,
        'muted_until', case when s.muted_until > now() then s.muted_until end,
        'banned', coalesce(s.banned, false), 'last_seen', s.last_seen_at,
        'msgs30', (select count(*) from public.chat_messages c where c.gp_id = p_gp_id and c.user_id = p.user_id
                     and c.created_at > now() - interval '30 days'))
        order by coalesce(s.banned, false) desc, (s.muted_until > now()) desc nulls last, coalesce(nullif(p.full_name, ''), p.username))
      from public.profiles p
      left join public.chat_member_state s on s.gp_id = p_gp_id and s.user_id = p.user_id
      where p.role = 'gp_user' and p.gp_id = p_gp_id and p.active), '[]'::jsonb),
    'month_msgs', (select count(*) from public.chat_messages c where c.gp_id = p_gp_id and c.created_at > date_trunc('month', now())),
    'month_imgs', (select count(*) from public.chat_messages c where c.gp_id = p_gp_id and c.image_path is not null and c.created_at > date_trunc('month', now())),
    'img_kb', (select coalesce(sum(c.image_kb), 0) from public.chat_messages c where c.gp_id = p_gp_id and c.image_path is not null and c.image_purged_at is null),
    'total_msgs', (select count(*) from public.chat_messages c where c.gp_id = p_gp_id),
    'db_bytes', pg_total_relation_size('public.chat_messages'));
end $$;

-- photos to remove from R2: supervisor photos older than 90 days, photos of messages deleted 7+ days ago.
-- A photo sent to many GPs is removed only when no message still needs it.
create or replace function public.admin_chat_old_images(p_gp_id smallint)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id);
begin
  return coalesce((select jsonb_agg(distinct c.image_path) from public.chat_messages c
    where c.gp_id = p_gp_id and c.image_path is not null and c.image_purged_at is null
      and ((not c.by_admin and c.created_at < now() - interval '90 days') or c.deleted_at < now() - interval '7 days')
      and not exists (select 1 from public.chat_messages o where o.image_path = c.image_path and o.image_purged_at is null
                        and o.deleted_at is null and (o.by_admin or o.created_at >= now() - interval '90 days'))), '[]'::jsonb);
end $$;

create or replace function public.admin_chat_images_purged(p_gp_id smallint, p_paths text[])
returns integer language plpgsql security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id); v_n int;
begin
  update public.chat_messages c set image_purged_at = now(), updated_at = now()
   where c.image_path = any (coalesce(p_paths, '{}')) and c.image_purged_at is null
     and exists (select 1 from public.chat_messages g where g.image_path = c.image_path and g.gp_id = p_gp_id);
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- ---------------------------------------------------------------- photos (R2 Worker asks account_photo_access)
-- Same as v214 for account / Aadhaar photos; new: chat photos (file name r2c...).
--   insert: own folder, a GP the caller belongs to (supervisor) or manages (Admin)
--   read:   anyone of a GP where a message shows the photo (Admin: also deleted ones)
--   delete: Admin of that GP only (the Worker asks with p_mode 'delete' since 2026-12-09;
--           an older Worker asks 'read' — still fine for account photos)
create or replace function private.photo_access(p_name text, p_mode text)
returns boolean language plpgsql stable security definer set search_path to '' as $$
declare v_parts text[] := string_to_array(coalesce(p_name, ''), '/'); v_p public.profiles%rowtype; v_gp smallint;
begin
  if auth.uid() is null or array_length(v_parts, 1) <> 3 or v_parts[1] !~ '^\d{1,5}$' then return false; end if;
  if not private.session_ok() then return false; end if;
  select * into v_p from public.profiles where user_id = auth.uid() and active;
  if not found then return false; end if;
  v_gp := v_parts[1]::smallint;

  if v_parts[3] ~ '^r2c' then                                  -- Setu Talk photo
    if p_mode = 'insert' then
      return v_parts[2] = auth.uid()::text and v_parts[3] ~ '^r2c[A-Za-z0-9_-]{1,76}\.jpg$'
         and (v_p.role = 'super_admin' or (v_p.role in ('gp_admin', 'gp_user') and v_p.gp_id = v_gp));
    end if;
    if v_p.role = 'super_admin' then return true; end if;
    if p_mode = 'delete' then return v_p.role = 'gp_admin' and v_p.gp_id = v_gp; end if;
    if v_p.role = 'gp_admin' then
      return exists (select 1 from public.chat_messages m where m.image_path = p_name and m.gp_id = v_p.gp_id);
    end if;
    return v_p.role = 'gp_user'
       and not exists (select 1 from public.chat_member_state s where s.gp_id = v_p.gp_id and s.user_id = auth.uid() and s.banned)
       and exists (select 1 from public.chat_messages m where m.image_path = p_name and m.gp_id = v_p.gp_id
                     and m.deleted_at is null and not m.hidden);
  end if;

  if p_mode = 'delete' then p_mode := 'read'; end if;
  if p_mode = 'insert' then
    return v_p.role = 'gp_user' and v_p.gp_id = v_gp and v_parts[2] = auth.uid()::text
       and v_parts[3] ~ '^[A-Za-z0-9_-]{1,80}\.jpg$';
  end if;
  if v_p.role = 'super_admin' then return true; end if;
  if v_p.role = 'gp_admin' and v_p.gp_id = v_gp then return true; end if;
  if v_parts[3] ~ '^r2a' then return false; end if;           -- Aadhaar photo: Admin only
  return v_p.role = 'gp_user' and v_p.gp_id = v_gp and v_parts[2] = auth.uid()::text;
end $$;

create or replace function public.account_photo_access(p_path text, p_mode text)
returns boolean language sql stable security definer set search_path to '' as $$
  select p_mode in ('insert', 'read', 'delete') and private.photo_access(p_path, p_mode)
$$;

-- ---------------------------------------------------------------- rights
revoke all on function private.chat_settings_of(smallint), private.chat_settings_json(smallint),
  private.chat_json(public.chat_messages, boolean), private.chat_me(smallint), private.chat_clean(text),
  private.chat_check_image(text, smallint), private.chat_feed_of(smallint, bigint, timestamptz, boolean, integer),
  private.chat_require_member()
  from public, anon, authenticated;

revoke all on function public.chat_feed(bigint, timestamptz, bigint), public.chat_home(), public.chat_send(text, text, integer),
  public.chat_read(bigint), public.chat_report(bigint),
  public.admin_chat_feed(smallint, bigint, timestamptz, bigint), public.admin_chat_send(smallint[], text, text, integer, boolean),
  public.admin_chat_delete(bigint, boolean), public.admin_chat_pin(bigint, boolean), public.admin_chat_member(smallint, uuid, text),
  public.admin_chat_settings(smallint, boolean, boolean, boolean), public.admin_chat_members(smallint),
  public.admin_chat_old_images(smallint), public.admin_chat_images_purged(smallint, text[]),
  public.account_photo_access(text, text)
  from public, anon;
grant execute on function public.chat_feed(bigint, timestamptz, bigint), public.chat_home(), public.chat_send(text, text, integer),
  public.chat_read(bigint), public.chat_report(bigint),
  public.admin_chat_feed(smallint, bigint, timestamptz, bigint), public.admin_chat_send(smallint[], text, text, integer, boolean),
  public.admin_chat_delete(bigint, boolean), public.admin_chat_pin(bigint, boolean), public.admin_chat_member(smallint, uuid, text),
  public.admin_chat_settings(smallint, boolean, boolean, boolean), public.admin_chat_members(smallint),
  public.admin_chat_old_images(smallint), public.admin_chat_images_purged(smallint, text[]),
  public.account_photo_access(text, text)
  to authenticated;

select private.schema_mark(255, 'Setu Talk: group chat per GP (messages, mute/ban, Admin only, photos)');

commit;

notify pgrst, 'reload schema';
