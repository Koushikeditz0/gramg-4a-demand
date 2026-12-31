-- v285 — IAY Tracker: refresh MR status from the portal "Musterroll Tracking" report (S5.26 dynamic_muster_track)
-- Used when the R4.2 drill-down pages (emuster_wage_rep1) do not load. It only moves a status UP:
--   (anything) -> Filled -> WL Generated. Nothing is inserted or deleted, no work, date or phase is touched.
-- Same sync key as the Tampermonkey / Pi sync. A gp_admin key can only change its own GP.
create or replace function public.iay_status_patch(p_key text, p_items jsonb, p_source text default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare k public.iay_sync_keys%rowtype; p public.profiles%rowtype; v_scope text; v_in int; v_upd int; v_sent int;
begin
  if p_key is null or p_key !~ '^iay_[0-9a-f]{48}$' then raise exception 'BAD_KEY' using errcode = '28000'; end if;
  select * into k from public.iay_sync_keys
   where key_hash = encode(extensions.digest(p_key, 'sha256'), 'hex') and revoked_at is null;
  if not found then raise exception 'BAD_KEY' using errcode = '28000'; end if;
  select * into p from public.profiles where user_id = k.user_id and active;
  if not found or p.role not in ('super_admin', 'gp_admin') then raise exception 'BAD_KEY' using errcode = '28000'; end if;
  if p.role = 'gp_admin' then
    select g.jc_prefix into v_scope from public.gram_panchayats g where g.id = p.gp_id and g.active;
    if v_scope is null then raise exception 'NOT_AUTHORIZED' using errcode = '42501'; end if;
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 20000 then raise exception 'BAD_ITEMS'; end if;
  v_sent := jsonb_array_length(p_items);
  with it as (
    select e->>'w' wc, (e->>'m')::bigint m, e->>'s' s
      from jsonb_array_elements(p_items) e
     where e->>'s' in ('Filled', 'WL Generated') and (e->>'m') ~ '^[0-9]{1,9}$' and coalesce(e->>'w', '') <> ''),
  matched as (
    select r.work_code, r.mr_no, it.s, r.status old
      from it
      join public.iay_mrs r on r.work_code = it.wc and r.mr_no = it.m
      join public.iay_works w on w.work_code = r.work_code
     where v_scope is null or w.jc_prefix = v_scope),
  upd as (
    update public.iay_mrs r set status = m.s
      from matched m
     where r.work_code = m.work_code and r.mr_no = m.mr_no
       and (case m.s when 'WL Generated' then 2 else 1 end) > (case coalesce(m.old, '') when 'WL Generated' then 2 when 'Filled' then 1 else 0 end)
    returning 1)
  select (select count(*) from matched), (select count(*) from upd) into v_in, v_upd;
  update public.iay_sync_keys set last_used_at = now(), last_gp = left(coalesce(p_source, 'status patch'), 100) where id = k.id;
  return jsonb_build_object('sent', v_sent, 'matched', v_in, 'updated', v_upd);
end $$;

revoke all on function public.iay_status_patch(text, jsonb, text) from public;
grant execute on function public.iay_status_patch(text, jsonb, text) to anon, authenticated;

select private.schema_mark(285, 'IAY: status refresh from the Musterroll Tracking report');
