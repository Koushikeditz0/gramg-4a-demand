-- =====================================================================
-- Gram Setu v253 (2026-12-07): PBA (IAY) "All IAY works" — Remarks + ABPS
--  * New table iay_work_notes: one free-text remark per IAY work (e.g. the worker died
--    while the work was running). Read/write only through the functions below.
--      iay_work_note_save(p_work_code, p_note)   GP Admin: own GP only · empty note deletes it
--  * iay_works_full (v252) returns two more fields:
--      'rm' / 'rmat'  remark + when saved
--      'ab'           ABPS of the beneficiary from the worker list: Y / N / ? (name not found,
--                     Job Card mixed) / null (Job Card not in the worker list)
-- No existing data changes. Requires v252. Safe to run again.
-- =====================================================================

create table if not exists public.iay_work_notes (
  work_code  text primary key,
  jc_prefix  text not null check (jc_prefix ~ '^WB-[0-9]{2}-[0-9]{3}-[0-9]{3}$'),
  note       text not null check (char_length(note) <= 300),
  updated_by uuid,
  updated_at timestamptz not null default now()
);
alter table public.iay_work_notes enable row level security;
revoke all on public.iay_work_notes from anon, authenticated;

create or replace function public.iay_work_note_save(p_work_code text, p_note text default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_scope text := private.iay_scope();
  v_p text;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select w.jc_prefix into v_p from public.iay_works w where w.work_code = p_work_code;
  if v_p is null then raise exception 'NO_WORK'; end if;
  if v_scope is not null and v_scope <> v_p then raise exception 'NOT_AUTHORIZED' using errcode = '42501'; end if;
  if v_note is not null and char_length(v_note) > 300 then v_note := left(v_note, 300); end if;
  if v_note is null then
    delete from public.iay_work_notes where work_code = p_work_code;
    return jsonb_build_object('work_code', p_work_code, 'note', null, 'updated_at', null);
  end if;
  insert into public.iay_work_notes (work_code, jc_prefix, note, updated_by, updated_at)
  values (p_work_code, v_p, v_note, auth.uid(), now())
  on conflict (work_code) do update
    set note = excluded.note, jc_prefix = excluded.jc_prefix, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  return jsonb_build_object('work_code', p_work_code, 'note', v_note, 'updated_at', now());
end $$;

revoke all on function public.iay_work_note_save(text, text) from public, anon;
grant execute on function public.iay_work_note_save(text, text) to authenticated;

create or replace function public.iay_works_full(p_jc_prefix text default null)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare
  v_scope text := private.iay_scope();
  v_p text := coalesce(v_scope, p_jc_prefix);
begin
  if v_p is null then raise exception 'PICK_ONE_GP'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'wc', s.work_code, 'jcn', s.jcn, 'name', s.ben_name, 'reg', s.reg_no,
             'vill', coalesce(nullif(trim(w.village), ''), '—'), 'st', w.work_status,
             'n', s.n_eff, 'left', s.remaining, 'next', s.next_start, 'last', s.last_end,
             'mb', a.mb_no, 'pg', a.page_from,
             'md', w.mandays,
             'ab', ab.v,
             'rm', nt.note, 'rmat', nt.updated_at,
             'wl', w.wl_info, 'wlno', w.wl_no, 'wld', w.wl_date,
             'mrs', coalesce((select jsonb_agg(jsonb_build_object('q', r.seq, 'no', r.mr_no, 'f', r.start_date, 't', r.end_date, 's', r.status)
                                               order by r.start_date, r.mr_no)
                                from public.iay_mrs r where r.work_code = s.work_code), '[]'::jsonb))
           order by case when s.jcn ~ '^WB-\d{2}-\d{3}-\d{3}-\d{3}/\d+' then substring(s.jcn from 15 for 3)::int end,
                    case when s.jcn ~ '/\d+' then substring(s.jcn from '/(\d+)')::int end, s.jcn, s.work_code)
      from private.iay_state(v_p) s
      join public.iay_works w on w.work_code = s.work_code
      left join public.iay_mb_allot a on a.work_code = s.work_code
      left join public.iay_work_notes nt on nt.work_code = s.work_code
      -- ABPS of the beneficiary (first name in ben_name) in this GP's worker list:
      -- Y / N by name; name not found → Y if every member of the Job Card has ABPS, N if none, ? if mixed
      left join lateral (
        select case when count(*) = 0 then null
                    when count(*) filter (where k.nm = k.want) > 0 then
                         case when bool_or(k.abps is true) filter (where k.nm = k.want) then 'Y' else 'N' end
                    when bool_and(k.abps is true) then 'Y'
                    when bool_and(k.abps is not true) then 'N'
                    else '?' end v
          from (select x.abps, regexp_replace(upper(x.applicant_name), '[^A-Z]', '', 'g') nm,
                       regexp_replace(upper(split_part(coalesce(w.ben_name, s.ben_name, ''), '(', 1)), '[^A-Z]', '', 'g') want
                  from public.workers x
                 where x.job_card_no = coalesce(nullif(w.jcn, ''), s.jcn)
                   and x.gp_id = (select gp.id from public.gram_panchayats gp where gp.jc_prefix = v_p)) k) ab on true), '[]'::jsonb);
end $$;

revoke all on function public.iay_works_full(text) from public, anon;
grant execute on function public.iay_works_full(text) to authenticated;

select private.schema_mark(253, 'All IAY works: Remarks + ABPS Y/N');
select 'OK: v253 installed' as result;
