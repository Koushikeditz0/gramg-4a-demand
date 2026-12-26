-- =====================================================================
-- Gram Setu — Wage List: works tried but held back for accounts (v274, 2026-12-26)
--
-- K-Desk 2.28.0 sends, after each Generate Wagelist try, the works the portal
-- held back for accounts (with the workers) and the works that went through.
-- Admin → Pipeline → Wage list generation pending shows "tried" on the work,
-- and "account updated" when that worker's account changed after the try.
-- No full account number is stored: last 4 digits only.
-- Supabase dashboard → SQL Editor → paste all → Run. Safe to run again.
-- =====================================================================
begin;

create table if not exists public.kdesk_wl_blocked (
  gp_id     smallint not null references public.gram_panchayats(id),
  code      text not null,
  jc        text not null default '',     -- '' = work-level mark only (no worker known)
  ap        integer not null default 0,
  name      text not null default '',
  noac      boolean not null default false,
  ac4       text not null default '',
  worker_id bigint,
  tried_at  timestamptz not null default now(),
  tries     integer not null default 1,
  primary key (gp_id, code, jc, ap)
);
alter table public.kdesk_wl_blocked enable row level security;   -- no policy: only the functions below
revoke all on public.kdesk_wl_blocked from anon, authenticated;

-- p_items = [{code, result: 'held'|'generated', people: [{jc, ap, name, noac, ac4}]}]
create or replace function public.kdesk_wl_blocked_save(p_items jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_gp smallint := private.require_kdesk();
  it jsonb; p jsonb; v_code text; v_jc text; v_ap int; v_nm text; v_w bigint; v_tries int; v_n int := 0;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) > 200
     or length(p_items::text) > 200000 then
    raise exception 'BAD_INPUT' using errcode = '22023';
  end if;
  for it in select * from jsonb_array_elements(p_items) loop
    v_code := left(upper(coalesce(it->>'code', '')), 80);
    continue when v_code = '' or coalesce(it->>'result', '') not in ('held', 'generated');
    select coalesce(max(tries), 0) into v_tries from public.kdesk_wl_blocked where gp_id = v_gp and code = v_code;
    delete from public.kdesk_wl_blocked where gp_id = v_gp and code = v_code;   -- the newest try replaces the old list
    continue when it->>'result' = 'generated';
    for p in select * from jsonb_array_elements(case when jsonb_typeof(it->'people') = 'array' then it->'people' else '[]'::jsonb end) limit 100 loop
      v_jc := left(upper(coalesce(p->>'jc', '')), 40);
      v_ap := case when coalesce(p->>'ap', '') ~ '^[0-9]{1,4}$' then (p->>'ap')::int else 0 end;
      v_nm := left(coalesce(p->>'name', ''), 100);
      continue when v_jc = '';
      v_w := null;
      select w.id into v_w from public.workers w
       where w.gp_id = v_gp and private.base_card(w.job_card_no) = private.base_card(v_jc)
         and (w.applicant_no = v_ap or lower(regexp_replace(w.applicant_name, '[^A-Za-z]+', '', 'g'))
                                     = lower(regexp_replace(v_nm, '[^A-Za-z]+', '', 'g')))
       order by (w.applicant_no = v_ap) desc, w.active desc limit 1;
      insert into public.kdesk_wl_blocked (gp_id, code, jc, ap, name, noac, ac4, worker_id, tries)
      values (v_gp, v_code, v_jc, v_ap, v_nm, coalesce((p->>'noac')::boolean, false),
              right(regexp_replace(coalesce(p->>'ac4', ''), '[^0-9]', '', 'g'), 4), v_w, v_tries + 1)
      on conflict (gp_id, code, jc, ap) do nothing;
    end loop;
    insert into public.kdesk_wl_blocked (gp_id, code, tries)
    select v_gp, v_code, v_tries + 1
     where not exists (select 1 from public.kdesk_wl_blocked b where b.gp_id = v_gp and b.code = v_code);
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'held', v_n);
end $$;

-- updated = Gram Setu got a changed account after the try, or K-Desk's Bank queue put one on the portal after it
create or replace function public.admin_wl_blocked(p_gp_id smallint)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object('code', x.code, 'at', x.at, 'tries', x.tries, 'people', x.people))
    from (
      select b.code, max(b.tried_at) as at, max(b.tries) as tries,
             coalesce(jsonb_agg(jsonb_build_object(
               'jc', b.jc, 'ap', b.ap, 'name', b.name, 'noac', b.noac, 'ac4', b.ac4,
               'has', coalesce(a.account_no, '') <> '',
               'updated', coalesce(a.updated_at > b.tried_at, false) or exists (
                   select 1 from public.account_photos f
                    where f.worker_id = b.worker_id and f.portal_status = 'ok' and f.portal_at > b.tried_at)
             ) order by b.jc, b.ap) filter (where b.jc <> ''), '[]'::jsonb) as people
        from public.kdesk_wl_blocked b
        left join public.worker_accounts a on a.worker_id = b.worker_id
       where b.gp_id = p_gp_id
       group by b.code) x), '[]'::jsonb);
end $$;

revoke all on function public.kdesk_wl_blocked_save(jsonb), public.admin_wl_blocked(smallint) from public, anon;
grant execute on function public.kdesk_wl_blocked_save(jsonb), public.admin_wl_blocked(smallint) to authenticated;

-- earlier Admin job results: work-level marks only (the workers were not kept)
insert into public.kdesk_wl_blocked (gp_id, code, tried_at)
select j.gp_id, upper(r->>'code'), max(j.updated_at)
  from public.kdesk_wl_jobs j, jsonb_array_elements(j.results) r
 where r->>'result' = 'held' and coalesce(r->>'code', '') <> ''
 group by 1, 2
on conflict (gp_id, code, jc, ap) do nothing;

select private.schema_mark(274, 'Wage List: works held back for accounts');
commit;
