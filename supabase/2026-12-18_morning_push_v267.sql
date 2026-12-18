-- =====================================================================
-- v267 · Morning push for GP Admins: MR fill (2026-12-18)
--
-- Every morning at 8:00 (India time) each GP Admin's phone gets one notification with the
-- MR fill number of their GP, the same number as the Today page's ③ "MR to fill":
--   "Gram Setu · Petla · MR fill 5টা বাকি" / "PBA 3 · Non-PBA 2 · সবচেয়ে পুরোনোটা 3 দিন দেরি"
-- Only counts, never a name or work code. Nothing is sent to a GP with no MR to fill
-- (Koushik, 2026-12-18: push only for MR fill, PBA and Non-PBA apart).
--
-- * Uses the Setu Talk notification set-up (v256): the same phones (push_subscriptions), the
--   same keys. The gramg-photo Worker's Cron Trigger ("30 2 * * *" = 02:30 UTC = 08:00 IST)
--   asks push_morning_targets() with PUSH_KEY and sends.
-- * Each phone gets it at most once a day (morning_day). A GP Admin turns it off or on in
--   Admin panel → Setu Talk → "Morning MR fill" (on by default once notifications are on).
--
-- Needs v256 and v261. Supabase dashboard → SQL Editor → paste all → Run. Safe to run twice.
-- =====================================================================
begin;

alter table public.push_subscriptions add column if not exists morning boolean not null default true;
alter table public.push_subscriptions add column if not exists morning_day date;

-- ---------------------------------------------------------------- the Today page's MR fill number of one GP
-- Same rule as the Today page (admin-pipeline.js summary → admin-shell.js buildFlow ③) and
-- admin_pipeline_mrs (v261): MR-wise report rows in fill_pending / fill_today, minus the MRs that
-- K-Desk Payment only already saved; with no MR-wise report yet, the IAY Tracker's PBA count.
drop function if exists private.morning_counts(smallint);
create or replace function private.morning_fill(p_gp smallint)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_t date := private.iay_today(); v_pre text; v_kd text[]; v_fill int; v_pba int; v_fill_today int; v_oldest date;
begin
  select g.jc_prefix into v_pre from public.gram_panchayats g where g.id = p_gp;
  if exists (select 1 from public.pipeline_mr_syncs s where s.gp_id = p_gp) then
    select coalesce(array_agg(distinct upper(split_part(e.k, '|', 1)) || '|' || ltrim(split_part(e.k, '|', 2), '0')), '{}')
      into v_kd
      from public.iay_jobs j, jsonb_each(j.results) e(k, v)
     where j.jc_prefix = v_pre and j.kind = 'pay' and j.created_at > now() - interval '60 days' and e.v->>'s' = 'done';
    select count(*), count(*) filter (where x.work_code ~* '/IAY/'), count(*) filter (where x.s0 = 'fill_today'), min(x.date_to)
      into v_fill, v_pba, v_fill_today, v_oldest
      from (select m.work_code, m.date_to, z.s0
              from public.pipeline_mrs m cross join lateral (select private.mr_stage(m, v_t) as s0) z
             where m.gp_id = p_gp and z.s0 in ('fill_pending', 'fill_today')
               and not ((upper(m.work_code) || '|' || ltrim(m.mr_no, '0')) = any (v_kd))) x;
  else
    select count(*) filter (where m.end_date <= v_t and coalesce(m.status, '') not in ('Filled', 'WL Generated', 'Zero')),
           count(*) filter (where m.end_date = v_t and coalesce(m.status, '') not in ('Filled', 'WL Generated', 'Zero'))
      into v_fill, v_fill_today
      from public.iay_mrs m join public.iay_works w on w.work_code = m.work_code
     where w.jc_prefix = v_pre and coalesce(w.work_status, '') <> 'Completed';
    v_pba := v_fill;            -- the IAY Tracker has PBA works only
  end if;
  -- "period ended N days ago" exactly as the Today page reads it in the morning (period ends at 23:59 of date_to)
  -- PBA = work code with /IAY/ (the same test as the Pipeline page's PBA / Other switch)
  return jsonb_build_object('fill', coalesce(v_fill, 0), 'pba', coalesce(v_pba, 0), 'other', coalesce(v_fill, 0) - coalesce(v_pba, 0),
                            'fill_today', coalesce(v_fill_today, 0),
                            'late_days', case when v_oldest is not null and v_oldest < v_t then (v_t - v_oldest) - 1 end);
end $$;

-- ---------------------------------------------------------------- what the Worker's morning run asks
-- PUSH_KEY only (no login). Returns the next GPs whose GP Admin phones have not had today's
-- morning push and that have MRs to fill, with the MR fill number and the phones; those phones are marked as done for today at once,
-- so a second run on the same day sends nothing again.
create or replace function public.push_morning_targets(p_key text, p_limit integer default 40)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_t date := private.iay_today(); v_out jsonb := '[]'::jsonb; v_left int; r record; v_list jsonb; v_n int; v_c jsonb;
begin
  if not private.push_key_ok(p_key) then raise exception 'NOT_AUTHORIZED' using errcode = '42501'; end if;
  v_left := least(greatest(coalesce(p_limit, 40), 1), 45);
  for r in
    select g.id, g.name
      from public.gram_panchayats g
     where g.active
       and exists (select 1 from public.push_subscriptions s
                     join public.profiles p on p.user_id = s.user_id and p.active and p.role = 'gp_admin' and p.gp_id = g.id
                    where s.gp_id = g.id and s.morning and s.morning_day is distinct from v_t)
     order by g.id
  loop
    exit when v_left <= 0;
    v_c := private.morning_fill(r.id);
    with t as (
      select s.endpoint, s.p256dh, s.auth
        from public.push_subscriptions s
        join public.profiles p on p.user_id = s.user_id and p.active and p.role = 'gp_admin' and p.gp_id = r.id
       where s.gp_id = r.id and s.morning and s.morning_day is distinct from v_t
       order by s.endpoint limit v_left
       for update of s),
    m as (update public.push_subscriptions s set morning_day = v_t from t where s.endpoint = t.endpoint returning t.*)
    select count(*)::int, coalesce(jsonb_agg(jsonb_build_object('endpoint', m.endpoint, 'p256dh', m.p256dh, 'auth', m.auth)), '[]'::jsonb)
      into v_n, v_list from m;
    -- no MR to fill: the phones are marked as done for today, nothing is sent
    if (v_c->>'fill')::int > 0 then
      v_left := v_left - v_n;
      v_out := v_out || jsonb_build_array(jsonb_build_object('gp', r.id, 'name', r.name, 'fill', v_c, 'targets', v_list));
    end if;
  end loop;
  return jsonb_build_object('today', v_t, 'gps', v_out,
    'more', exists (select 1 from public.push_subscriptions s
                      join public.profiles p on p.user_id = s.user_id and p.active and p.role = 'gp_admin' and p.gp_id = s.gp_id
                      join public.gram_panchayats g on g.id = s.gp_id and g.active
                     where s.morning and s.morning_day is distinct from v_t));
end $$;

-- ---------------------------------------------------------------- this phone: morning MR fill push on / off
create or replace function public.push_morning_set(p_endpoint text, p_on boolean)
returns jsonb language plpgsql security definer set search_path to '' as $$
begin
  if auth.uid() is null or not private.session_ok() then raise exception 'NOT_LOGGED_IN' using errcode = '28000'; end if;
  update public.push_subscriptions s set morning = coalesce(p_on, true) where s.endpoint = p_endpoint and s.user_id = auth.uid();
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  return jsonb_build_object('morning', coalesce(p_on, true));
end $$;

-- push_mine also says whether the morning MR fill push is on for this phone
create or replace function public.push_mine(p_endpoint text)
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object('on', s.endpoint is not null, 'all', coalesce(s.all_msgs, false), 'morning', coalesce(s.morning, false))
    from (select 1) x left join public.push_subscriptions s on s.endpoint = p_endpoint and s.user_id = auth.uid()
$$;

-- ---------------------------------------------------------------- rights
revoke all on function private.morning_fill(smallint) from public, anon, authenticated;
revoke all on function public.push_morning_targets(text, integer), public.push_morning_set(text, boolean), public.push_mine(text) from public, anon;
-- the Worker's morning run has no login: it calls with the publishable key, guarded by PUSH_KEY
grant execute on function public.push_morning_targets(text, integer) to anon, authenticated;
grant execute on function public.push_report(text, text[], text[]) to anon;
grant execute on function public.push_morning_set(text, boolean), public.push_mine(text) to authenticated;

select private.schema_mark(267, 'Morning push: MR fill number to GP Admin phones at 8:00');

commit;

notify pgrst, 'reload schema';
