-- =====================================================================
-- Gram Setu — Send pending wage list: a note on each wage list day (v277, 2026-12-27)
--
-- Admin → Pipeline → Send pending wage list: 📝 Note on a day. One note per
-- GP + wage list date, seen by every admin of that GP. Empty note removes it.
-- Supabase dashboard → SQL Editor → paste all → Run. Safe to run again.
-- =====================================================================
begin;

create table if not exists public.wl_date_notes (
  gp_id      smallint not null references public.gram_panchayats(id),
  wl_date    date not null,
  note       text not null,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (gp_id, wl_date)
);
alter table public.wl_date_notes enable row level security;   -- no policy: only the functions below
revoke all on public.wl_date_notes from anon, authenticated;

create or replace function public.admin_wl_date_notes(p_gp_id smallint)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id);
begin
  return coalesce((select jsonb_agg(jsonb_build_object('date', wl_date, 'note', note, 'at', updated_at))
                     from public.wl_date_notes where gp_id = p_gp_id), '[]'::jsonb);
end $$;

create or replace function public.admin_wl_date_note_save(p_gp_id smallint, p_date date, p_note text)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_uid uuid := private.require_admin_gp(p_gp_id);
  v_note text := btrim(coalesce(p_note, ''), E' \n\r\t');
begin
  if p_date is null or length(v_note) > 500 then raise exception 'BAD_INPUT' using errcode = '22023'; end if;
  if v_note = '' then
    delete from public.wl_date_notes where gp_id = p_gp_id and wl_date = p_date;
  else
    insert into public.wl_date_notes (gp_id, wl_date, note, updated_by) values (p_gp_id, p_date, v_note, v_uid)
    on conflict (gp_id, wl_date) do update set note = excluded.note, updated_by = excluded.updated_by, updated_at = now();
  end if;
  return jsonb_build_object('ok', true, 'note', v_note);
end $$;

revoke all on function public.admin_wl_date_notes(smallint), public.admin_wl_date_note_save(smallint, date, text) from public, anon;
grant execute on function public.admin_wl_date_notes(smallint), public.admin_wl_date_note_save(smallint, date, text) to authenticated;

select private.schema_mark(277, 'Send pending wage list: note on a wage list day');
commit;

notify pgrst, 'reload schema';
