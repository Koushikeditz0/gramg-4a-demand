-- =====================================================================
-- Gram Setu — no workers-per-Supervisor limit (v270, 2026-12-22)
--
-- Before: submit_list() needed 1 Supervisor per 20 workers (at least 1),
-- while the Supervisor app already asked for only 1.
-- Now: at least 1 Supervisor, whatever the number of workers.
-- To go back:  select greatest(1, coalesce(p_workers, 0) / 20)
-- Safe to run again.
-- =====================================================================

begin;

create or replace function private.required_supervisors(p_workers integer)
returns integer language sql immutable set search_path = ''
as $$ select 1 $$;

select private.schema_mark(270, 'No workers-per-Supervisor limit (at least 1)');

commit;
