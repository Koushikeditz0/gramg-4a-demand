-- =====================================================================
-- Gram Setu — K-Desk Send Wage List: tell IAY (PBA) wage lists apart (v246, 2026-12-01)
--
-- The portal's Send Wagelist For Payment page shows only wage list numbers.
-- K-Desk 1.37.0 lets the user send "All / Only IAY / All but IAY"; for that it
-- needs the IAY wage list numbers of its GP. They come from the same places as
-- the Admin Payment pipeline (v218):
--   • the IAY Tracker (iay_works.wl_no, may hold "WL1, WL2"),
--   • ⚖ WL Caste reports taken with "শুধু IAY",
--   • ⚖ WL Caste reports whose MR numbers belong to an IAY work (iay_mrs).
-- Read only. Only WL numbers go out. Needs v245. Safe to run again.
-- =====================================================================

create or replace function public.kdesk_iay_wls()
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_gp smallint := private.require_kdesk(); v_pre text;
begin
  select g.jc_prefix into v_pre from public.gram_panchayats g where g.id = v_gp;
  return jsonb_build_object('wls', coalesce((
    select jsonb_agg(distinct x.wl)
      from (
        select upper(trim(t)) wl
          from public.iay_works iw cross join lateral unnest(string_to_array(iw.wl_no, ',')) t
         where iw.jc_prefix = v_pre and coalesce(iw.wl_no, '') <> '' and trim(t) <> ''
        union
        select upper(r.wl_no) from public.wl_caste_reports r join public.wl_caste_batches b on b.id = r.batch_id
         where r.gp_id = v_gp and b.iay_only
        union
        select upper(r.wl_no) from public.wl_caste_reports r, jsonb_array_elements(r.mrs) m, public.iay_mrs im, public.iay_works iw
         where r.gp_id = v_gp and (m->>'mr') ~ '^[0-9]{1,15}$'
           and im.mr_no = (m->>'mr')::bigint and iw.work_code = im.work_code and iw.jc_prefix = v_pre) x
     where x.wl ~ '^[0-9]{10}WL[0-9]+$'), '[]'::jsonb), 'at', now());
end $$;

revoke all on function public.kdesk_iay_wls() from public, anon;
grant execute on function public.kdesk_iay_wls() to authenticated;

select private.schema_mark(246, 'K-Desk Send WL: IAY wage list numbers (All / Only IAY / All but IAY)');
