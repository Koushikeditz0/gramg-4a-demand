-- v250 (2026-12-03): Super Admin login can stay open on up to 5 devices at once.
-- Everyone else (Supervisor, GP Admin, K-Desk, Report viewer) keeps the old limit of 2.
-- Same rule as before: a new login over the limit logs out the OLDEST device.
-- Only change from the old register_session: "offset 2" -> "offset v_max" (5 for super_admin, else 2).
create or replace function public.register_session(p_user_agent text default null)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare
  v_uid      uuid := auth.uid();
  v_sid      uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  v_existing public.device_sessions%rowtype;
  v_revoked  uuid[];
  v_active   integer;
  v_max      integer;
begin
  if v_uid is null or v_sid is null then
    raise exception 'NOT_LOGGED_IN' using errcode = '28000';
  end if;
  -- The token must belong to a session Supabase Auth still knows about.
  if not exists (select 1 from auth.sessions s where s.id = v_sid and s.user_id = v_uid) then
    raise exception 'SESSION_REVOKED' using errcode = '28000';
  end if;
  select case when p.role = 'super_admin' then 5 else 2 end into v_max
    from public.profiles p where p.user_id = v_uid and p.active;
  if not found then
    raise exception 'USER_DISABLED' using errcode = '28000';
  end if;

  -- Serialise concurrent logins of the same user (race-free oldest-first revocation).
  perform pg_advisory_xact_lock(hashtextextended('device_sessions:' || v_uid::text, 0));

  select * into v_existing from public.device_sessions where session_id = v_sid;
  if found and v_existing.revoked_at is not null then
    raise exception 'SESSION_REVOKED' using errcode = '28000';
  end if;

  insert into public.device_sessions (session_id, user_id, user_agent, created_at, last_seen_at)
  values (v_sid, v_uid, left(p_user_agent, 300), clock_timestamp(), clock_timestamp())
  on conflict (session_id) do update
    set last_seen_at = clock_timestamp(),
        user_agent   = coalesce(excluded.user_agent, public.device_sessions.user_agent);

  -- Keep the v_max newest logins; revoke everything older.
  with stale as (
    select d.session_id
    from public.device_sessions d
    where d.user_id = v_uid and d.revoked_at is null
    order by d.created_at desc, d.session_id desc
    offset v_max
  ), upd as (
    update public.device_sessions d
       set revoked_at = clock_timestamp(), revoked_reason = 'device_limit'
      from stale
     where d.session_id = stale.session_id
    returning d.session_id
  )
  select coalesce(array_agg(upd.session_id), '{}') into v_revoked from upd;

  -- Also end them in Supabase Auth, so their refresh tokens stop working.
  delete from auth.sessions s where s.id = any(v_revoked);

  select count(*) into v_active
  from public.device_sessions d where d.user_id = v_uid and d.revoked_at is null;

  if cardinality(v_revoked) > 0 then
    insert into public.audit_logs (actor_id, action, entity, details)
    values (v_uid, 'session_revoked_device_limit', 'device_sessions',
            jsonb_build_object('revoked', v_revoked, 'new_session', v_sid));
  end if;

  return jsonb_build_object('session_id', v_sid, 'revoked', to_jsonb(v_revoked), 'active_count', v_active, 'max_devices', v_max);
end $function$;

select private.schema_mark(250, 'Super Admin login on up to 5 devices (others stay 2)');
