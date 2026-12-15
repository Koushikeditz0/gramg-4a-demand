-- v258 (2026-12-13, rule changed to 8+ days on 2026-12-15 before it was run): IAY Tracker counts an MR of more than 7 days as a phase (was 14+).
-- Koushik's rule for PBA (State Scheme House) phases: every MR of more than 7 days is one phase; a shorter MR
-- (2, 3, 6, 7 days…) is added to the previous phase (e.g. 9 + 3 days = one phase, 15 + 2 + 16 + 16 days = 3 phases).
-- The Tampermonkey IAY report v2.0 and the Raspberry Pi sync now send that phase number as iay_mrs.seq.
-- Here only private.iay_state changes: n_eff (phases done or issued, used by Dashboard "MRs/6", done6,
-- next MR date and K-Desk demand days) now counts MRs of 8+ days instead of 14+. Zero-attendance MRs stay out.
-- Safe to run again.

create or replace function private.iay_state(p_prefix text)
 returns table(work_code text, jc_prefix text, gp_name text, reg_no text, ben_name text, jcn text, village text,
               n_all integer, n_eff integer, last_end date, next_start date, remaining integer)
 language sql
 stable security definer
 set search_path to ''
as $function$
  with m as (
    select r.work_code,
           count(*)::int as n_all,
           (count(*) filter (where r.end_date - r.start_date + 1 >= 8 and coalesce(r.status, '') <> 'Zero'))::int as n_eff,
           max(r.end_date) as last_end
      from public.iay_mrs r
      join public.iay_works w2 on w2.work_code = r.work_code
     where p_prefix is null or w2.jc_prefix = p_prefix
     group by r.work_code)
  select w.work_code, w.jc_prefix, w.gp_name, w.reg_no, w.ben_name, w.jcn, w.village,
         coalesce(m.n_all, 0), coalesce(m.n_eff, 0), m.last_end,
         case when coalesce(m.n_eff, 0) < 6 and m.last_end is not null then m.last_end + 1 end,
         greatest(6 - coalesce(m.n_eff, 0), 0)
    from public.iay_works w
    left join m on m.work_code = w.work_code
   where (p_prefix is null or w.jc_prefix = p_prefix)
     and coalesce(w.work_status, '') <> 'Completed'
$function$;

select private.schema_mark(258, 'IAY: an MR of 8+ days counts as a phase (was 14+)');
