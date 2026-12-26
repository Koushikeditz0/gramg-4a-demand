-- =====================================================================
-- Gram Setu — Wage List: what K-Desk did with each sent work (v275, 2026-12-26)
--
-- Admin → Pipeline → Wage list generation pending shows, before the portal
-- report catches up, which works K-Desk made (with wage list no.), which
-- failed, and which still have no answer. Read only: it uses the results
-- K-Desk 2.24.0+ already sends for Admin jobs (kdesk_wl_jobs).
-- Supabase dashboard → SQL Editor → paste all → Run. Safe to run again.
-- =====================================================================
begin;

-- works = the newest job entry of each work + period (last 45 days); jobs = the last 6 jobs of the last 3 days
create or replace function public.admin_wl_results(p_gp_id smallint)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id);
begin
  return jsonb_build_object(
    'works', coalesce((
      select jsonb_agg(jsonb_build_object('code', x.code, 'from', x.f, 'to', x.t, 'job', x.id, 'at', x.at,
                         'result', x.result, 'wl', x.wl, 'msg', x.msg))
      from (
        select distinct on (upper(i->>'code'), i->>'from', i->>'to')
               upper(i->>'code') as code, to_date(i->>'from', 'DD/MM/YYYY') as f, to_date(i->>'to', 'DD/MM/YYYY') as t,
               j.id, case when r is null then j.created_at else j.updated_at end as at,
               coalesce(r->>'result', 'sent') as result, coalesce(r->>'wl', '') as wl, coalesce(r->>'msg', '') as msg
          from public.kdesk_wl_jobs j
          cross join lateral jsonb_array_elements(j.items) i
          left join lateral (select e as r from jsonb_array_elements(j.results) e
                              where upper(e->>'code') = upper(i->>'code') limit 1) res on true
         where j.gp_id = p_gp_id and j.created_at > now() - interval '45 days'
           and (res.r is not null or j.status = 'queued')
         -- a real answer is kept over a later job that only says "not in the list" or has no answer yet
         order by upper(i->>'code'), i->>'from', i->>'to',
                  (coalesce(r->>'result', '') = 'generated') desc, (j.status = 'queued' and r is null) desc, j.id desc
      ) x), '[]'::jsonb),
    'jobs', coalesce((
      select jsonb_agg(jsonb_build_object('id', y.id, 'at', y.created_at, 'total', y.total, 'open', y.status = 'queued',
                         'n', coalesce((select jsonb_object_agg(c.k, c.n) from (
                                 select e->>'result' as k, count(*) as n from jsonb_array_elements(y.results) e group by 1) c
                               where c.k is not null), '{}'::jsonb)) order by y.id desc)
      from (select * from public.kdesk_wl_jobs
             where gp_id = p_gp_id and status <> 'cancelled' and created_at > now() - interval '3 days'
             order by id desc limit 6) y), '[]'::jsonb));
end $$;

revoke all on function public.admin_wl_results(smallint) from public, anon;
grant execute on function public.admin_wl_results(smallint) to authenticated;

select private.schema_mark(275, 'Wage List: K-Desk result on each sent work');
commit;

notify pgrst, 'reload schema';
