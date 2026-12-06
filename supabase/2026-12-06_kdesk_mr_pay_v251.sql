-- v251 (2026-12-06): money of each muster roll from K-Desk "Payment only".
-- PBA MRs have no e-MB amount. When K-Desk's Payment only saves an MR on the portal it sends
-- work code + MR no + persondays + workers + amount here; Admin Payment pipeline shows that money
-- for "Wage list generation pending". No estimate: an MR without it shows "Payment only not done".
-- One small row per saved MR; rows older than 180 days are removed by the next send.

create table if not exists public.pipeline_mr_pay (
  gp_id      smallint not null references public.gram_panchayats(id),
  work_code  text not null,
  mr_no      text not null,
  persondays numeric(8, 1),
  workers    int,
  amount     numeric(12, 2) not null,
  saved_at   timestamptz not null default now(),
  primary key (gp_id, work_code, mr_no)
);
alter table public.pipeline_mr_pay enable row level security;
revoke all on public.pipeline_mr_pay from anon, authenticated;

-- K-Desk (role kdesk) → its own GP only; work code must belong to that GP (32 + district/block/GP code)
create or replace function public.kdesk_mr_pay(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_gp smallint := private.require_kdesk(); v_code8 text; r jsonb; v_n int := 0;
begin
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 2000 then raise exception 'BAD_INPUT' using errcode = '22023'; end if;
  select replace(substr(g.jc_prefix, 4), '-', '') into v_code8 from public.gram_panchayats g where g.id = v_gp;
  for r in select * from jsonb_array_elements(p_rows) loop
    if coalesce(r->>'code', '') !~ '^[0-9]{10}/' or substr(r->>'code', 3, 8) <> v_code8 then continue; end if;
    if coalesce(r->>'mr', '') !~ '^[0-9]{1,12}$' then continue; end if;
    if coalesce(r->>'amt', '') !~ '^[0-9]{1,9}(\.[0-9]{1,2})?$' or (r->>'amt')::numeric <= 0 then continue; end if;
    insert into public.pipeline_mr_pay as t (gp_id, work_code, mr_no, persondays, workers, amount, saved_at)
    values (v_gp, upper(left(r->>'code', 80)), (r->>'mr')::bigint::text,
            case when coalesce(r->>'pd', '') ~ '^[0-9]{1,5}(\.[0-9])?$' then (r->>'pd')::numeric end,
            case when coalesce(r->>'n', '') ~ '^[0-9]{1,4}$' then (r->>'n')::int end,
            (r->>'amt')::numeric, now())
    on conflict (gp_id, work_code, mr_no) do update
      set persondays = coalesce(excluded.persondays, t.persondays), workers = coalesce(excluded.workers, t.workers),
          amount = excluded.amount, saved_at = now();
    v_n := v_n + 1;
  end loop;
  delete from public.pipeline_mr_pay where gp_id = v_gp and saved_at < now() - interval '180 days';
  return jsonb_build_object('n', v_n);
end $$;
revoke all on function public.kdesk_mr_pay(jsonb) from public, anon;
grant execute on function public.kdesk_mr_pay(jsonb) to authenticated;

-- Admin: rows now carry pd + amt (money from Payment only) when K-Desk sent it
CREATE OR REPLACE FUNCTION public.admin_pipeline_mrs(p_gp_id smallint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_uid uuid := private.require_admin_gp(p_gp_id); v_t date := private.iay_today(); v_s public.pipeline_mr_syncs%rowtype;
begin
  select * into v_s from public.pipeline_mr_syncs where gp_id = p_gp_id;
  if not found then return null; end if;
  return jsonb_build_object(
    'at', v_s.at, 'source', v_s.source, 'n', v_s.n, 'today', v_t,
    -- MRs still to move (everything except running / zero / wage list done); v251: + pd, amt from K-Desk Payment only
    'rows', coalesce((select jsonb_agg(jsonb_build_object('code', m.work_code, 'name', left(m.work_name, 90), 'mr', m.mr_no,
                 'to', m.date_to, 's', private.mr_stage(m, v_t), 'tot', m.total, 'meas', m.meas_date,
                 'pd', y.persondays, 'amt', y.amount) order by m.date_to, m.work_code)
               from public.pipeline_mrs m
               left join public.pipeline_mr_pay y on y.gp_id = m.gp_id and y.work_code = m.work_code
                                                 and y.mr_no = case when m.mr_no ~ '^[0-9]{1,12}$' then m.mr_no::bigint::text else m.mr_no end
              where m.gp_id = p_gp_id and private.mr_stage(m, v_t) in ('fill_today', 'fill_pending', 'emb', 'verify', 'wl_pending')), '[]'::jsonb),
    'counts', coalesce((select jsonb_object_agg(s, jsonb_build_object('all', n_all, 'pba', n_pba))
               from (select private.mr_stage(m, v_t) s, count(*) n_all, count(*) filter (where m.work_code ~* '/IAY/') n_pba
                       from public.pipeline_mrs m where m.gp_id = p_gp_id group by 1) c), '{}'::jsonb),
    -- v221: work code (+ name) of each wage list on the Send-for-payment list, from the MRs that carry its WL number
    'wl_code', coalesce((select jsonb_object_agg(w.wl, jsonb_build_object('code', w.code, 'name', w.name))
               from (select distinct on (upper(trim(m.wl_no))) upper(trim(m.wl_no)) wl, m.work_code code, left(m.work_name, 90) name
                       from public.pipeline_mrs m
                      where m.gp_id = p_gp_id and m.wl_no ~* '^\s*\d+WL\d+\s*$'
                        and upper(trim(m.wl_no)) in (select upper(i->>'wl') from public.pipeline_snaps s, jsonb_array_elements(s.items) i
                                                      where s.gp_id = p_gp_id and s.kind = 'send_pay')
                      order by upper(trim(m.wl_no)), m.work_code) w), '{}'::jsonb));
end $function$;

select private.schema_mark(251, 'K-Desk Payment only amount per MR (PBA pipeline)');
