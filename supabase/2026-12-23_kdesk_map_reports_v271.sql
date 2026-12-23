-- =====================================================================
-- Gram Setu — K-Desk portal field ID reports (v271, 2026-12-23)
--
-- K-Desk 2.23.0 calls kdesk_map_report() when Health Check finds that a
-- portal field moved or is missing. Only page key, field key, state, the
-- portal element ID and the K-Desk version are stored (no Job Card, no name).
-- The same problem is one row with a hit count. At most 500 rows.
-- Read in Supabase -> Table Editor -> kdesk_map_reports.
-- Safe to run again.
-- =====================================================================

begin;

create table if not exists public.kdesk_map_reports (
  page     text not null,
  field    text not null,
  state    text not null,
  now_id   text not null default '',
  ver      text not null,
  hits     integer not null default 1,
  first_at timestamptz not null default now(),
  last_at  timestamptz not null default now(),
  primary key (page, field, state, now_id, ver)
);
alter table public.kdesk_map_reports enable row level security;   -- no policy: only the function below writes
revoke all on public.kdesk_map_reports from anon, authenticated;

create or replace function public.kdesk_map_report(p_ver text, p_page text, p_items jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare r jsonb; v_field text; v_state text; v_now text; v_n integer := 0;
begin
  if coalesce(p_ver, '') !~ '^[0-9]{1,3}(\.[0-9]{1,3}){1,3}$' or coalesce(p_page, '') !~ '^[a-z0-9_]{1,30}$'
     or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) > 20 then
    raise exception 'BAD_INPUT' using errcode = '22023';
  end if;
  for r in select * from jsonb_array_elements(p_items) loop
    v_field := coalesce(r->>'field', ''); v_state := coalesce(r->>'state', '');
    -- element IDs only: anything else (spaces, slashes, long text) is dropped
    v_now := coalesce(r->>'now', '');
    if v_now !~ '^[A-Za-z0-9_$, ]{0,200}$' then v_now := ''; end if;
    continue when v_field !~ '^(row\.)?[A-Za-z0-9_]{1,30}$' or v_state not in ('moved', 'many', 'none');
    update public.kdesk_map_reports set hits = hits + 1, last_at = now()
     where page = p_page and field = v_field and state = v_state and now_id = v_now and ver = p_ver;
    if not found then
      continue when (select count(*) from public.kdesk_map_reports) >= 500;
      insert into public.kdesk_map_reports (page, field, state, now_id, ver)
      values (p_page, v_field, v_state, v_now, p_ver) on conflict do nothing;
    end if;
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'n', v_n);
end $$;
revoke all on function public.kdesk_map_report(text, text, jsonb) from public;
grant execute on function public.kdesk_map_report(text, text, jsonb) to anon, authenticated;

select private.schema_mark(271, 'K-Desk portal field ID reports');

commit;

notify pgrst, 'reload schema';
