-- v251 (2026-12-06): real mandays per filled MR (PBA MRs have no e-MB amount).
-- The Raspberry Pi counts the P marks on each filled MR page (link from R4.2 Filled list)
-- and sends them as "md". Admin Payment pipeline shows amount = mandays × wage rate.
-- After "Payment only" the same page has the money (Total Cash payment) → sent as "amt" and used first.
-- Two small numbers per MR row; nothing else is stored.

alter table public.pipeline_mrs add column if not exists mandays numeric(8, 1);
alter table public.pipeline_mrs add column if not exists mr_amount numeric(12, 2);

CREATE OR REPLACE FUNCTION public.mr_report_sync(p_key text, p_jc_prefix text, p_gp_name text, p_rows jsonb, p_source text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare k public.iay_sync_keys%rowtype; p public.profiles%rowtype; v_gp smallint; v_scope text; v_code8 text; v_n int;
begin
  if p_key is null or p_key !~ '^iay_[0-9a-f]{48}$' then raise exception 'BAD_KEY' using errcode = '28000'; end if;
  select * into k from public.iay_sync_keys
   where key_hash = encode(extensions.digest(p_key, 'sha256'), 'hex') and revoked_at is null;
  if not found then raise exception 'BAD_KEY' using errcode = '28000'; end if;
  select * into p from public.profiles where user_id = k.user_id and active;
  if not found or p.role not in ('super_admin', 'gp_admin') then raise exception 'BAD_KEY' using errcode = '28000'; end if;
  if p_jc_prefix is null or p_jc_prefix !~ '^WB-[0-9]{2}-[0-9]{3}-[0-9]{3}$' then raise exception 'BAD_GP'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 20000 then raise exception 'BAD_INPUT' using errcode = '22023'; end if;
  select g.id into v_gp from public.gram_panchayats g where g.jc_prefix = p_jc_prefix and g.active;
  if v_gp is null then return jsonb_build_object('skipped', 'GP not in Gram Setu'); end if;
  if p.role = 'gp_admin' then
    select g.jc_prefix into v_scope from public.gram_panchayats g where g.id = p.gp_id and g.active;
    if v_scope is null or v_scope <> p_jc_prefix then raise exception 'NOT_AUTHORIZED' using errcode = '42501'; end if;
  end if;
  v_code8 := replace(substr(p_jc_prefix, 4), '-', '');            -- 08005014 (work code = 32 + this + /…)

  -- v251: keep mandays already known when a sender (e.g. the userscript) does not send "md"
  create temp table if not exists _mr_md (work_code text, mr_no text, mandays numeric, mr_amount numeric) on commit drop;
  truncate pg_temp._mr_md;
  insert into pg_temp._mr_md select m.work_code, m.mr_no, m.mandays, m.mr_amount from public.pipeline_mrs m
   where m.gp_id = v_gp and (m.mandays is not null or m.mr_amount is not null);

  delete from public.pipeline_mrs where gp_id = v_gp;
  insert into public.pipeline_mrs (gp_id, work_code, work_name, mr_no, mr_type, date_from, date_to, filled, zero,
                                   meas_date, verif_date, total, unskilled, material, wl_date, wl_no, mandays, mr_amount)
  select distinct on (upper(x->>'code'), x->>'mr')
         v_gp, upper(x->>'code'), left(x->>'name', 200), left(x->>'mr', 30), left(x->>'type', 10),
         private.dmy(x->>'from'), private.dmy(x->>'to'),
         coalesce((x->>'filled')::boolean, false), coalesce((x->>'zero')::boolean, false),
         private.dmy(x->>'meas'), private.dmy(x->>'verif'),
         nullif(x->>'tot', '')::numeric, nullif(x->>'usk', '')::numeric, nullif(x->>'mat', '')::numeric,
         left(nullif(x->>'wl_date', ''), 200), left(nullif(x->>'wl_no', ''), 400),
         coalesce(case when x->>'md' ~ '^[0-9]{1,5}(\.[0-9])?$' then (x->>'md')::numeric end,
                  (select o.mandays from pg_temp._mr_md o where o.work_code = upper(x->>'code') and o.mr_no = left(x->>'mr', 30) limit 1)),
         coalesce(case when x->>'amt' ~ '^[0-9]{1,9}(\.[0-9]{1,2})?$' then (x->>'amt')::numeric end,
                  (select o.mr_amount from pg_temp._mr_md o where o.work_code = upper(x->>'code') and o.mr_no = left(x->>'mr', 30) limit 1))
    from jsonb_array_elements(p_rows) x
   where coalesce(x->>'code', '') ~ '^[0-9]{10}/' and substr(x->>'code', 3, 8) = v_code8 and coalesce(x->>'mr', '') <> '';
  get diagnostics v_n = row_count;

  insert into public.pipeline_mr_syncs as t (gp_id, n, source, at, by_user)
  values (v_gp, v_n, left(coalesce(p_source, 'script'), 60), now(), k.user_id)
  on conflict (gp_id) do update set n = excluded.n, source = excluded.source, at = now(), by_user = excluded.by_user;
  update public.iay_sync_keys set last_used_at = now() where id = k.id;
  return jsonb_build_object('mrs', v_n);
end $function$;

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
    -- MRs still to move (everything except running / zero / wage list done); v251: + md (mandays), amt (Payment only money)
    'rows', coalesce((select jsonb_agg(jsonb_build_object('code', m.work_code, 'name', left(m.work_name, 90), 'mr', m.mr_no,
                 'to', m.date_to, 's', private.mr_stage(m, v_t), 'tot', m.total, 'meas', m.meas_date, 'md', m.mandays, 'amt', m.mr_amount) order by m.date_to, m.work_code)
               from public.pipeline_mrs m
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

select private.schema_mark(251, 'Mandays + Payment-only amount per filled MR (PBA)');
