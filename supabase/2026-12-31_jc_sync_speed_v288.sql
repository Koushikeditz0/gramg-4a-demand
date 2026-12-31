-- =====================================================================
-- Gram Setu SQL v288 — Fix Job Card Register Sync timeout for new GPs
-- Problem: For a new GP (e.g. Boro Soulmari, 14,873 applicants), chunk 3
-- (2000/14873) hit "canceling statement due to statement timeout" because:
--   1. The fallback lookup private.jc_base_key(jc_key) had NO expression
--      index, causing a full scan + regex per row on every new Job Card.
--   2. jc_register_sync_impl / kdesk_jc_register_sync / admin_jc_register_sync
--      used Supabase's default 8s statement_timeout.
-- Fix:
--   1. Add expression indexes on (gp_id, private.jc_base_key(jc_key)) for
--      both jc_register_cards and jc_register_members (also speeds up
--      ABPS→Register sync and MIS Mobile Sync).
--   2. Set statement_timeout = '60s' on the sync functions.
-- Safe to run after v285/v287. Safe to run again.
-- =====================================================================

-- 1) Expression indexes (turns full-table regex scan into instant index lookup)
create index if not exists jc_register_cards_gp_bkey
  on public.jc_register_cards (gp_id, private.jc_base_key(jc_key));

create index if not exists jc_register_members_gp_bkey_name
  on public.jc_register_members (gp_id, private.jc_base_key(jc_key), name_norm);

-- 2) Raise statement_timeout to 60s on sync RPCs + internal impl
alter function private.jc_register_sync_impl(smallint, jsonb, uuid, boolean)
  set statement_timeout = '60s';

alter function public.kdesk_jc_register_sync(jsonb, uuid, boolean)
  set statement_timeout = '60s';

alter function public.admin_jc_register_sync(smallint, jsonb, uuid, boolean)
  set statement_timeout = '60s';

alter function public.kdesk_jc_mobile_sync(jsonb)
  set statement_timeout = '60s';

analyze public.jc_register_cards;
analyze public.jc_register_members;

select private.schema_mark(288, 'Expression indexes + 60s statement_timeout for JC Register & Mobile Sync');

notify pgrst, 'reload schema';
