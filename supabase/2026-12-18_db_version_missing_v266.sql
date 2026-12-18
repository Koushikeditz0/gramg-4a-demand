-- =====================================================================
-- Gram Setu — DB version check also catches skipped SQL files (v266, 2026-12-18)
--
-- Until now the Admin "DB vNNN" badge only compared the highest version number,
-- so a file that was skipped in the middle went unnoticed (v258 was never run,
-- v253 was run but never written to schema_versions).
-- Now db_version() also returns 'missing': every number from 224 to the highest
-- one that is not in schema_versions. Admin shows a red warning when it is not empty.
-- Also writes the v253 row (its index and admin_pipeline change are already live).
-- Run v258 first. Safe to run again.
-- =====================================================================

begin;

create or replace function public.db_version()
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_max integer := (select max(version) from public.schema_versions);
begin
  perform private.admin_scope();          -- Super Admin or GP Admin only
  return jsonb_build_object(
    'version', v_max,
    'missing', coalesce((select jsonb_agg(g order by g)
                           from generate_series(224, coalesce(v_max, 224)) g
                          where not exists (select 1 from public.schema_versions s where s.version = g)), '[]'::jsonb),
    'recent', coalesce((select jsonb_agg(jsonb_build_object('v', s.version, 't', s.title, 'at', s.applied_at) order by s.version desc)
                        from (select * from public.schema_versions order by version desc limit 5) s), '[]'::jsonb)
  );
end $$;
revoke all on function public.db_version() from public, anon;
grant execute on function public.db_version() to authenticated;

-- v253 ran on 2026-12-07 (index iay_mrs_mrno_idx and admin_pipeline 4000-row change are live) but was never marked.
select private.schema_mark(253, 'Payment pipeline: wage list amounts from K-Desk View Wagelist (marked later on 2026-12-18)');
select private.schema_mark(266, 'db_version() also lists skipped SQL files');

commit;
