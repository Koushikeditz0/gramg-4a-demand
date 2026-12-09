-- =====================================================================
-- v256 · Setu Talk round 2 (2026-12-09)
--
-- 1. Phone notifications (Web Push) when the app is closed
--    * Each phone / browser that allows notifications is saved in
--      push_subscriptions (endpoint + its two public keys; nothing secret).
--    * After a message is sent, the app asks the gramg-photo Worker
--      (POST /push) to notify. The Worker asks chat_push_targets() with the
--      sender's own login token + the PUSH_KEY that only the Worker knows,
--      and sends the notifications (signed with the VAPID private key that
--      only the Worker knows).
--    * Who gets one: Admin's message → every supervisor of the GP.
--      Supervisor's message → the GP Admin + Super Admin, and the
--      supervisors who switched on "all messages".
--    * Keys: Admin panel → Setu Talk → "Set up phone notifications" makes them
--      in the browser (Super Admin, once). The database keeps only the VAPID
--      public key and a hash of PUSH_KEY. The two secrets are pasted into the
--      Worker settings by hand.
-- 2. Reply: a message can answer another one (reply_to).
-- 3. "Seen by": Admin's messages show how many supervisors have read them.
--
-- Needs v255. Supabase dashboard → SQL Editor → paste all → Run. Safe to run twice.
-- =====================================================================
begin;

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------- tables
create table if not exists public.push_subscriptions (
  endpoint    text primary key check (endpoint ~ '^https://' and length(endpoint) < 1000),
  user_id     uuid not null,
  gp_id       smallint,                                    -- null = Super Admin
  p256dh      text not null check (length(p256dh) between 40 and 200),
  auth        text not null check (length(auth) between 10 and 100),
  all_msgs    boolean not null default false,              -- supervisor: also other supervisors' messages
  created_at  timestamptz not null default now(),
  last_ok_at  timestamptz
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);
create index if not exists push_subscriptions_gp_idx on public.push_subscriptions (gp_id);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;

create table if not exists public.push_config (
  id            integer primary key default 1 check (id = 1),
  vapid_public  text not null,
  key_hash      text not null,                             -- sha256 of PUSH_KEY (hex)
  set_at        timestamptz not null default now(),
  set_by        uuid not null
);
alter table public.push_config enable row level security;
revoke all on public.push_config from anon, authenticated;

alter table public.chat_messages add column if not exists reply_to bigint references public.chat_messages(id) on delete set null;
alter table public.chat_messages add column if not exists pushed_upto integer not null default 0;   -- how many targets were notified

-- ---------------------------------------------------------------- message json (adds reply + seen)
create or replace function private.chat_json(m public.chat_messages, p_admin boolean)
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object(
    'id', m.id, 'uid', m.user_id, 'name', private.sr_name(m.user_id), 'admin', m.by_admin,
    'body', case when p_admin or (m.deleted_at is null and not m.hidden) then m.body end,
    'img', case when (p_admin or (m.deleted_at is null and not m.hidden)) and m.image_purged_at is null then m.image_path end,
    'img_gone', m.image_path is not null and m.image_purged_at is not null,
    'kb', m.image_kb, 'pin', m.pinned, 'at', m.created_at,
    'del', m.deleted_at is not null, 'hidden', m.hidden,
    'mine', m.user_id = auth.uid(),
    'reply', case when m.reply_to is not null then (
       select jsonb_build_object('id', r.id, 'name', private.sr_name(r.user_id), 'admin', r.by_admin,
                                 'body', case when r.deleted_at is null and not r.hidden then left(coalesce(r.body, case when r.image_path is not null then '📷' end, ''), 120) end)
         from public.chat_messages r where r.id = m.reply_to) end,
    'seen', case when m.by_admin then (
       select count(*) from public.chat_member_state s
         join public.profiles p on p.user_id = s.user_id and p.role = 'gp_user' and p.active and p.gp_id = m.gp_id
        where s.gp_id = m.gp_id and s.last_read_id >= m.id) end)
  || case when p_admin then jsonb_build_object(
       'del_by', case when m.deleted_by is not null then private.sr_name(m.deleted_by) end,
       'del_at', m.deleted_at,
       'reports', (select count(*) from public.chat_reports r where r.message_id = m.id),
       'members', case when m.by_admin then (select count(*) from public.profiles p where p.role = 'gp_user' and p.active and p.gp_id = m.gp_id) end)
     else '{}'::jsonb end
$$;

-- reply must point to a message of the same GP
create or replace function private.chat_reply_ok(p_reply bigint, p_gp smallint)
returns bigint language sql stable security definer set search_path to '' as $$
  select c.id from public.chat_messages c where c.id = p_reply and c.gp_id = p_gp and c.deleted_at is null
$$;

-- ---------------------------------------------------------------- send with reply (new signatures)
drop function if exists public.chat_send(text, text, integer);
create or replace function public.chat_send(p_body text, p_image_path text default null, p_image_kb integer default null, p_reply_to bigint default null)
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
  insert into public.chat_messages (gp_id, user_id, by_admin, body, image_path, image_kb, reply_to)
  values (v_gp, auth.uid(), false, v_body, p_image_path, least(greatest(coalesce(p_image_kb, 0), 0), 2000), private.chat_reply_ok(p_reply_to, v_gp))
  returning * into m;
  return private.chat_json(m, false);
end $$;

-- now returns {sent, ids} so the page can ask for notifications of each message
drop function if exists public.admin_chat_send(smallint[], text, text, integer, boolean);
create or replace function public.admin_chat_send(p_gp_ids smallint[], p_body text, p_image_path text default null,
                                                  p_image_kb integer default null, p_pin boolean default false, p_reply_to bigint default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_gp smallint; v_body text := private.chat_clean(p_body); v_first smallint; v_id bigint; v_ids bigint[] := '{}';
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
    insert into public.chat_messages (gp_id, user_id, by_admin, body, image_path, image_kb, pinned, reply_to)
    values (v_gp, auth.uid(), true, v_body, p_image_path, least(greatest(coalesce(p_image_kb, 0), 0), 2000), coalesce(p_pin, false),
            private.chat_reply_ok(p_reply_to, v_gp))
    returning id into v_id;
    v_ids := v_ids || v_id;
  end loop;
  return jsonb_build_object('sent', coalesce(array_length(v_ids, 1), 0), 'ids', to_jsonb(v_ids));
end $$;

-- supervisors of the GP who have not read this Admin message yet
create or replace function public.admin_chat_unseen(p_id bigint)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare m public.chat_messages;
begin
  select * into m from public.chat_messages c where c.id = p_id;
  perform private.require_admin_gp(coalesce(m.gp_id, -1)::smallint);
  return jsonb_build_object(
    'seen', coalesce((select jsonb_agg(coalesce(nullif(p.full_name, ''), p.username) order by 1) from public.profiles p
                       join public.chat_member_state s on s.gp_id = m.gp_id and s.user_id = p.user_id and s.last_read_id >= m.id
                      where p.role = 'gp_user' and p.active and p.gp_id = m.gp_id), '[]'::jsonb),
    'unseen', coalesce((select jsonb_agg(coalesce(nullif(p.full_name, ''), p.username) order by 1) from public.profiles p
                        left join public.chat_member_state s on s.gp_id = m.gp_id and s.user_id = p.user_id
                       where p.role = 'gp_user' and p.active and p.gp_id = m.gp_id and coalesce(s.last_read_id, 0) < m.id), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------- push: setup + subscribe
create or replace function public.push_public_key()
returns text language sql stable security definer set search_path to '' as $$
  select c.vapid_public from public.push_config c where c.id = 1
$$;

-- Super Admin, once (or again to change the keys: old phones must allow again)
create or replace function public.admin_push_setup(p_vapid_public text, p_key_hash text)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if private.admin_scope() is not null or not private.sr_is_super() then raise exception 'NOT_AUTHORIZED' using errcode = '42501'; end if;
  if p_vapid_public !~ '^[A-Za-z0-9_-]{80,100}$' or p_key_hash !~ '^[0-9a-f]{64}$' then raise exception 'BAD_INPUT' using errcode = '22023'; end if;
  insert into public.push_config as c (id, vapid_public, key_hash, set_at, set_by) values (1, p_vapid_public, p_key_hash, now(), auth.uid())
  on conflict (id) do update set vapid_public = excluded.vapid_public, key_hash = excluded.key_hash, set_at = now(), set_by = auth.uid();
  delete from public.push_subscriptions where true;                  -- old subscriptions were made with the old key
end $$;

create or replace function public.admin_push_status()
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_scope smallint := private.admin_scope();
begin
  return jsonb_build_object(
    'ready', exists (select 1 from public.push_config c where c.id = 1),
    'set_at', (select c.set_at from public.push_config c where c.id = 1),
    'super', private.sr_is_super(),
    'phones', (select count(*) from public.push_subscriptions s where v_scope is null or s.gp_id = v_scope),
    'mine', (select count(*) from public.push_subscriptions s where s.user_id = auth.uid()));
end $$;

-- this phone / browser allows notifications (any logged-in Gram Setu user of a GP, or the Super Admin)
create or replace function public.push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_all boolean default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_p public.profiles%rowtype;
begin
  if auth.uid() is null or not private.session_ok() then raise exception 'NOT_LOGGED_IN' using errcode = '28000'; end if;
  select * into v_p from public.profiles p where p.user_id = auth.uid() and p.active;
  if not found or v_p.role not in ('gp_user', 'gp_admin', 'super_admin') then raise exception 'NOT_AUTHORIZED' using errcode = '42501'; end if;
  if (select count(*) from public.push_subscriptions s where s.user_id = auth.uid() and s.endpoint <> p_endpoint) >= 5 then
    delete from public.push_subscriptions s where s.endpoint in (
      select x.endpoint from public.push_subscriptions x where x.user_id = auth.uid() order by x.created_at limit 1);
  end if;
  insert into public.push_subscriptions as s (endpoint, user_id, gp_id, p256dh, auth, all_msgs)
  values (p_endpoint, auth.uid(), case when v_p.role = 'super_admin' then null else v_p.gp_id end, p_p256dh, p_auth, coalesce(p_all, false))
  on conflict (endpoint) do update set user_id = excluded.user_id, gp_id = excluded.gp_id, p256dh = excluded.p256dh, auth = excluded.auth,
    all_msgs = coalesce(p_all, s.all_msgs);
  return jsonb_build_object('all', (select s.all_msgs from public.push_subscriptions s where s.endpoint = p_endpoint));
end $$;

create or replace function public.push_unsubscribe(p_endpoint text)
returns void language sql security definer set search_path to '' as $$
  delete from public.push_subscriptions s where s.endpoint = p_endpoint and s.user_id = auth.uid()
$$;

create or replace function public.push_mine(p_endpoint text)
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('on', s.endpoint is not null, 'all', coalesce(s.all_msgs, false))
    from (select 1) x left join public.push_subscriptions s on s.endpoint = p_endpoint and s.user_id = auth.uid()
$$;

-- ---------------------------------------------------------------- push: what the Worker asks
create or replace function private.push_key_ok(p_key text)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (select 1 from public.push_config c where c.id = 1
                   and c.key_hash = encode(extensions.digest(coalesce(p_key, ''), 'sha256'), 'hex'))
$$;

-- Called by the Worker with the SENDER's token: the next batch of phones to notify for one message.
-- Each phone gets one notification per message (pushed_upto moves forward); only within 10 minutes.
create or replace function public.chat_push_targets(p_message_id bigint, p_key text, p_offset integer default 0, p_limit integer default 40)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare m public.chat_messages; v_list jsonb; v_n int; v_total int;
begin
  if not private.push_key_ok(p_key) then raise exception 'NOT_AUTHORIZED' using errcode = '42501'; end if;
  select * into m from public.chat_messages c where c.id = p_message_id for update;
  if not found or m.user_id <> auth.uid() or m.created_at < now() - interval '10 minutes' or m.deleted_at is not null then
    return jsonb_build_object('targets', '[]'::jsonb, 'more', false);
  end if;
  if coalesce(p_offset, 0) <> m.pushed_upto then return jsonb_build_object('targets', '[]'::jsonb, 'more', false); end if;
  p_limit := least(greatest(coalesce(p_limit, 40), 1), 45);
  with t as (
    select s.endpoint, s.p256dh, s.auth
      from public.push_subscriptions s
      join public.profiles p on p.user_id = s.user_id and p.active
      left join public.chat_member_state st on st.gp_id = m.gp_id and st.user_id = s.user_id
     where s.user_id <> m.user_id
       and coalesce(st.banned, false) = false
       and (case when m.by_admin
                 then p.role = 'gp_user' and p.gp_id = m.gp_id
                 else (p.role = 'gp_admin' and p.gp_id = m.gp_id) or p.role = 'super_admin'
                      or (p.role = 'gp_user' and p.gp_id = m.gp_id and s.all_msgs) end)
     order by s.endpoint)
  select count(*)::int,
         coalesce(jsonb_agg(jsonb_build_object('endpoint', x.endpoint, 'p256dh', x.p256dh, 'auth', x.auth))
                  filter (where x.rn > m.pushed_upto and x.rn <= m.pushed_upto + p_limit), '[]'::jsonb)
    into v_total, v_list
    from (select t.*, row_number() over (order by t.endpoint) rn from t) x;
  v_n := jsonb_array_length(v_list);
  update public.chat_messages c set pushed_upto = m.pushed_upto + v_n where c.id = m.id;
  return jsonb_build_object(
    'targets', v_list, 'more', m.pushed_upto + v_n < v_total, 'next', m.pushed_upto + v_n,
    'title', 'Setu Talk · ' || coalesce(private.sr_name(m.user_id), '') || case when m.by_admin then ' (Admin)' else '' end,
    'body', coalesce(left(m.body, 140), '📷 ছবি'),
    'url', case when m.by_admin then './?talk=1' else './admin.html#talk' end,
    'tag', 'setu-talk-' || m.gp_id);
end $$;

-- the Worker reports phones that no longer exist (HTTP 404 / 410) and the ones that worked
create or replace function public.push_report(p_key text, p_gone text[], p_ok text[])
returns void language plpgsql security definer set search_path to '' as $$
begin
  if not private.push_key_ok(p_key) then raise exception 'NOT_AUTHORIZED' using errcode = '42501'; end if;
  delete from public.push_subscriptions s where s.endpoint = any (coalesce(p_gone, '{}'));
  update public.push_subscriptions s set last_ok_at = now() where s.endpoint = any (coalesce(p_ok, '{}'));
end $$;

-- ---------------------------------------------------------------- rights
revoke all on function private.chat_reply_ok(bigint, smallint), private.push_key_ok(text) from public, anon, authenticated;
revoke all on function public.chat_send(text, text, integer, bigint), public.admin_chat_send(smallint[], text, text, integer, boolean, bigint),
  public.admin_chat_unseen(bigint), public.push_public_key(), public.admin_push_setup(text, text), public.admin_push_status(),
  public.push_subscribe(text, text, text, boolean), public.push_unsubscribe(text), public.push_mine(text),
  public.chat_push_targets(bigint, text, integer, integer), public.push_report(text, text[], text[])
  from public, anon;
grant execute on function public.chat_send(text, text, integer, bigint), public.admin_chat_send(smallint[], text, text, integer, boolean, bigint),
  public.admin_chat_unseen(bigint), public.push_public_key(), public.admin_push_setup(text, text), public.admin_push_status(),
  public.push_subscribe(text, text, text, boolean), public.push_unsubscribe(text), public.push_mine(text),
  public.chat_push_targets(bigint, text, integer, integer), public.push_report(text, text[], text[])
  to authenticated;

select private.schema_mark(256, 'Setu Talk: phone notifications (Web Push), reply, seen by');

commit;

notify pgrst, 'reload schema';
