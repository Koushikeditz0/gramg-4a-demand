-- =====================================================================
-- Gram Setu — Wage List: a note on each working period (v276, 2026-12-27)
--
-- Admin → Pipeline → Wage list generation pending: 📝 Note on a period, e.g.
-- "PBA · 1st page · 4 workers MR not made". One note per GP + From + To,
-- seen by every admin of that GP. Saving an empty note removes it.
-- Supabase dashboard → SQL Editor → paste all → Run. Safe to run again.
-- =====================================================================
begin;

create table if not exists public.wl_period_notes (
  gp_id      smallint not null references public.gram_panchayats(id),
  date_from  date not null,
  date_to    date not null,
  note       text not null,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (gp_id, date_from, date_to)
);
alter table public.wl_period_notes enable row level security;   -- no policy: only the functions below
revoke all on public.wl_period_notes from anon, authenticated;

create or replace function public.admin_wl_notes(p_gp_id smallint)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id);
begin
  return coalesce((select jsonb_agg(jsonb_build_object('from', date_from, 'to', date_to, 'note', note, 'at', updated_at))
                     from public.wl_period_notes where gp_id = p_gp_id), '[]'::jsonb);
end $$;

create or replace function public.admin_wl_note_save(p_gp_id smallint, p_from date, p_to date, p_note text)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_uid uuid := private.require_admin_gp(p_gp_id);
  v_note text := btrim(coalesce(p_note, ''), E' \n\r\t');
begin
  if p_from is null or p_to is null or length(v_note) > 500 then raise exception 'BAD_INPUT' using errcode = '22023'; end if;
  if v_note = '' then
    delete from public.wl_period_notes where gp_id = p_gp_id and date_from = p_from and date_to = p_to;
  else
    insert into public.wl_period_notes (gp_id, date_from, date_to, note, updated_by)
    values (p_gp_id, p_from, p_to, v_note, v_uid)
    on conflict (gp_id, date_from, date_to) do update set note = excluded.note, updated_by = excluded.updated_by, updated_at = now();
  end if;
  return jsonb_build_object('ok', true, 'note', v_note);
end $$;

revoke all on function public.admin_wl_notes(smallint), public.admin_wl_note_save(smallint, date, date, text) from public, anon;
grant execute on function public.admin_wl_notes(smallint), public.admin_wl_note_save(smallint, date, date, text) to authenticated;

select private.schema_mark(276, 'Wage List: note on a working period');
commit;

notify pgrst, 'reload schema';
