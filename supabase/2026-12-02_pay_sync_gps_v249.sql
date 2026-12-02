-- v249 (2026-12-02): list of active Gram Setu GPs for the Raspberry Pi payment reports (Cloudflare D1).
-- The Pi asks with its IAY sync key; it then reads Muster Track / FTO only for these GPs.
-- Read-only, returns only Job Card prefixes (e.g. WB-08-005-014). A GP Admin's key sees only its own GP.
create or replace function public.pay_sync_gps(p_key text)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare k public.iay_sync_keys%rowtype; p public.profiles%rowtype;
begin
  if p_key is null or p_key !~ '^iay_[0-9a-f]{48}$' then raise exception 'BAD_KEY' using errcode = '28000'; end if;
  select * into k from public.iay_sync_keys where key_hash = encode(extensions.digest(p_key, 'sha256'), 'hex') and revoked_at is null;
  if not found then raise exception 'BAD_KEY' using errcode = '28000'; end if;
  select * into p from public.profiles where user_id = k.user_id and active;
  if not found or p.role not in ('super_admin', 'gp_admin') then raise exception 'BAD_KEY' using errcode = '28000'; end if;
  return coalesce((select jsonb_agg(g.jc_prefix order by g.jc_prefix) from public.gram_panchayats g
                    where g.active and g.jc_prefix is not null and (p.role = 'super_admin' or g.id = p.gp_id)), '[]'::jsonb);
end $$;

revoke all on function public.pay_sync_gps(text) from public;
grant execute on function public.pay_sync_gps(text) to anon, authenticated;

select private.schema_mark(249, 'Pi payment reports: only active Gram Setu GPs (pay_sync_gps)');
