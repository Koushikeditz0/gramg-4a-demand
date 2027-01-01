-- =====================================================================
-- Data Repair Script — GP 3 (Boro Soulmari) bad baseline run
-- Bad run_id: 6e4ad8aa-d23c-414c-91e0-54f4760dfd21
--
-- IMPORTANT:
--   1. DO NOT run Step 2 until you have reviewed Step 1 SELECT counts
--      and approved the exact numbers.
--   2. Expected: ~12,867 members updated to entry_kind = 'baseline',
--      and ~14,554 events deleted.
--   3. Does NOT touch other runs, other GPs, or any mobile number columns.
-- =====================================================================

-- ---------- STEP 1: READ-ONLY PREVIEW COUNTS (run first!) ----------
select 'members_to_fix' as check_name, count(*) as row_count
  from public.jc_register_members
 where gp_id = 3
   and first_seen_at >= '2026-12-31 16:39:00+00'::timestamptz
   and first_seen_at <  '2026-12-31 16:40:00+00'::timestamptz
   and entry_kind in ('new_jc', 'add_applicant')
union all
select 'events_to_delete' as check_name, count(*) as row_count
  from public.jc_register_events
 where gp_id = 3
   and sync_run_id = '6e4ad8aa-d23c-414c-91e0-54f4760dfd21'::uuid
union all
select 'other_gp3_events_kept' as check_name, count(*) as row_count
  from public.jc_register_events
 where gp_id = 3
   and (sync_run_id is distinct from '6e4ad8aa-d23c-414c-91e0-54f4760dfd21'::uuid)
union all
select 'gp3_members_with_mobile' as check_name, count(*) as row_count
  from public.jc_register_members
 where gp_id = 3
   and mobile_no is not null;

-- Optional breakdown by entry_kind / event_type for sanity check
select entry_kind, count(*)
  from public.jc_register_members
 where gp_id = 3
   and first_seen_at >= '2026-12-31 16:39:00+00'::timestamptz
   and first_seen_at <  '2026-12-31 16:40:00+00'::timestamptz
 group by entry_kind
 order by entry_kind;

select event_type, count(*), min(created_at), max(created_at)
  from public.jc_register_events
 where gp_id = 3
   and sync_run_id = '6e4ad8aa-d23c-414c-91e0-54f4760dfd21'::uuid
 group by event_type
 order by event_type;

-- ---------- STEP 2: BACKUP + REPAIR (run ONLY after approval) ----------
begin;

-- Backup affected members into private schema
create table if not exists private.backup_jc_members_gp3_6e4ad8aa as
select *
  from public.jc_register_members
 where gp_id = 3
   and first_seen_at >= '2026-12-31 16:39:00+00'::timestamptz
   and first_seen_at <  '2026-12-31 16:40:00+00'::timestamptz
   and entry_kind in ('new_jc', 'add_applicant');

revoke all on table private.backup_jc_members_gp3_6e4ad8aa from public, anon, authenticated;

-- Backup affected events into private schema
create table if not exists private.backup_jc_events_gp3_6e4ad8aa as
select *
  from public.jc_register_events
 where gp_id = 3
   and sync_run_id = '6e4ad8aa-d23c-414c-91e0-54f4760dfd21'::uuid;

revoke all on table private.backup_jc_events_gp3_6e4ad8aa from public, anon, authenticated;

-- Update ONLY entry_kind on backed-up GP 3 members (mobile columns untouched)
update public.jc_register_members m
   set entry_kind = 'baseline'
  from private.backup_jc_members_gp3_6e4ad8aa b
 where m.id = b.id
   and m.gp_id = 3
   and m.entry_kind in ('new_jc', 'add_applicant');

-- Delete ONLY events belonging to GP 3 and the bad run_id
delete from public.jc_register_events e
 using private.backup_jc_events_gp3_6e4ad8aa b
 where e.id = b.id
   and e.gp_id = 3
   and e.sync_run_id = '6e4ad8aa-d23c-414c-91e0-54f4760dfd21'::uuid;

-- Record the bad run in baseline_runs so it cannot re-log if referenced
insert into private.jc_register_baseline_runs (run_id, gp_id)
values ('6e4ad8aa-d23c-414c-91e0-54f4760dfd21'::uuid, 3)
on conflict (run_id) do nothing;

-- Post-repair verification counts
select 'backup_members_count' as check_name, count(*) as row_count
  from private.backup_jc_members_gp3_6e4ad8aa
union all
select 'backup_events_count' as check_name, count(*) as row_count
  from private.backup_jc_events_gp3_6e4ad8aa
union all
select 'remaining_bad_members' as check_name, count(*) as row_count
  from public.jc_register_members
 where gp_id = 3
   and first_seen_at >= '2026-12-31 16:39:00+00'::timestamptz
   and first_seen_at <  '2026-12-31 16:40:00+00'::timestamptz
   and entry_kind in ('new_jc', 'add_applicant')
union all
select 'remaining_bad_events' as check_name, count(*) as row_count
  from public.jc_register_events
 where gp_id = 3
   and sync_run_id = '6e4ad8aa-d23c-414c-91e0-54f4760dfd21'::uuid
union all
select 'gp3_members_with_mobile_after' as check_name, count(*) as row_count
  from public.jc_register_members
 where gp_id = 3
   and mobile_no is not null;

-- Change to ROLLBACK; for a dry run.
commit;
