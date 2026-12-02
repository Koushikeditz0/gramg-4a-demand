-- =====================================================================
-- Gram Setu — K-Desk Generate Wage List "📦 IAY Bulk" map (v248, 2026-12-01)
--
-- K-Desk 1.39.0 can tick 10 IAY works at once so one wage list covers 10 works.
-- When the portal holds the batch back for an account, its table shows only job
-- cards. To bypass just that work and refill the batch, K-Desk needs the IAY
-- Tracker's work code → job card of its GP. It also gets an ABPS flag per work
-- (same rule as the v245 Hold suspects) so works with a non-ABPS worker can go
-- alone and a Hold never stops the other 9 beneficiaries' payment.
--   a = 'ok' | 'none' (no worker on the card has ABPS) | 'main' | 'plus' | 'check' | 'no_worker'
-- Read only. Only work code, job card and the flag go out (no names, no Aadhaar,
-- no account). Needs v245 (private.nm). Safe to run again.
-- =====================================================================

create or replace function public.kdesk_iay_work_map()
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_gp smallint := private.require_kdesk(); v_pre text;
begin
  select g.jc_prefix into v_pre from public.gram_panchayats g where g.id = v_gp;
  return jsonb_build_object('works', coalesce((
    select jsonb_agg(jsonb_build_object('c', w.work_code, 'j', w.jcn,
             'a', case when c.n = 0 then 'no_worker' when c.n_abps = 0 then 'none' when c.main_no > 0 then 'main'
                       when c.plus_no > 0 then 'plus' when c.named = 0 and c.n_abps < c.n then 'check' else 'ok' end))
      from (select iw.work_code, trim(iw.jcn) jcn,
                   nullif(private.nm(split_part(coalesce(iw.ben_name, ''), '(', 1)), '') main,
                   array(select private.nm(t) from regexp_matches(coalesce(iw.ben_name, ''), '\(\+([^)]*)\)', 'g') m,
                                unnest(string_to_array(m[1], ',')) t) plus
              from public.iay_works iw
             where iw.jc_prefix = v_pre and coalesce(iw.jcn, '') <> '') w
      cross join lateral (
        select count(*)::int n,
               count(*) filter (where k.abps is true)::int n_abps,
               count(*) filter (where k.nm = w.main or k.nm = any(w.plus))::int named,
               count(*) filter (where k.nm = w.main and k.abps is not true)::int main_no,
               count(*) filter (where k.nm = any(w.plus) and k.abps is not true)::int plus_no
          from (select x.abps, private.nm(x.applicant_name) nm
                  from public.workers x where x.gp_id = v_gp and x.job_card_no = w.jcn) k) c), '[]'::jsonb),
    'at', now());
end $$;

revoke all on function public.kdesk_iay_work_map() from public, anon;
grant execute on function public.kdesk_iay_work_map() to authenticated;

select private.schema_mark(248, 'K-Desk Generate WL: IAY Bulk map (work code → job card + ABPS flag)');
