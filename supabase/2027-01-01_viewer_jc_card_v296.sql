-- =====================================================================
-- Gram Setu SQL v296 — Viewer VB-G RAM G Guarantee Card lookup enrichment
--
-- Changes:
--   Updates public.report_jc_register_lookup(p_gp, p_q) so Viewer's
--   Job Card section renders the same VB-G RAM G Guarantee Card layout
--   as the Admin worker drawer, while keeping full account numbers
--   strictly private:
--     * Card-level: village_no, village (from workers + village_names)
--     * Member-level: applicant_no, aadhaar_name, active, inactive_reason,
--       ekyc, abps, has_account, is_joint, bank_name, ifsc, and
--       account_masked ('XXXX' + last 4 digits ONLY — NEVER full account_no),
--       plus req_mobile & req_account statuses.
--
-- Safe to run after v295. Safe to run again.
-- =====================================================================

begin;

create or replace function public.report_jc_register_lookup(p_gp smallint, p_q text)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare
  v_uid uuid := private.require_report_gp(p_gp);
  v_cards jsonb;
begin
  v_cards := private.jc_register_lookup_rows(p_gp, p_q);
  if v_cards is null or jsonb_array_length(v_cards) = 0 then
    return '[]'::jsonb;
  end if;

  return coalesce((
    select jsonb_agg(
      card || jsonb_build_object(
        'village_no', cv.village_no,
        'village', cv.village,
        'members', coalesce((
          select jsonb_agg(
            mem || jsonb_build_object(
              'worker_id', w.id,
              'applicant_no', w.applicant_no,
              'aadhaar_name', w.aadhaar_name,
              'active', w.active,
              'inactive_reason', w.inactive_reason,
              'ekyc', w.ekyc,
              'abps', w.abps,
              'has_account', case when w.id is null then null else (coalesce(btrim(wa.account_no), '') <> '') end,
              'account_masked', case when w.id is null or coalesce(btrim(wa.account_no), '') = '' then null
                                     else 'XXXX' || right(regexp_replace(wa.account_no, '\s+', '', 'g'), 4) end,
              'bank_name', case when w.id is null or coalesce(btrim(wa.account_no), '') = '' then null
                                else nullif(btrim(wa.bank_name), '') end,
              'ifsc', case when w.id is null or coalesce(btrim(wa.account_no), '') = '' then null
                           else nullif(btrim(wa.ifsc), '') end,
              'is_joint', case when w.id is null or coalesce(btrim(wa.account_no), '') = '' then false
                               else (jsonb_array_length(private.worker_joint_others(p_gp, w.id, wa.account_no, wa.ifsc)) > 0) end,
              'req_mobile', (
                select jsonb_build_object(
                  'status', r.status,
                  'return_reason', r.return_reason,
                  'requested_at', r.requested_at,
                  'reviewed_at', r.reviewed_at
                )
                  from public.viewer_update_requests r
                 where r.gp_id = p_gp
                   and r.req_type = 'mobile'
                   and r.member_id = (mem->>'id')::bigint
                 order by r.requested_at desc
                 limit 1
              ),
              'req_account', case when w.id is null then null else (
                select jsonb_build_object(
                  'status', r.status,
                  'return_reason', r.return_reason,
                  'requested_at', r.requested_at,
                  'reviewed_at', r.reviewed_at
                )
                  from public.viewer_update_requests r
                 where r.gp_id = p_gp
                   and r.req_type = 'account'
                   and r.worker_id = w.id
                 order by r.requested_at desc
                 limit 1
              ) end
            )
          )
          from jsonb_array_elements(coalesce(card->'members', '[]'::jsonb)) as mem
          left join lateral (
            select wk.id, wk.applicant_no, wk.aadhaar_name, wk.active, wk.inactive_reason, wk.ekyc, wk.abps
              from public.workers wk
             where wk.gp_id = p_gp
               and private.jc_base_key(wk.job_card_no) = private.jc_base_key(card->>'job_card_no')
               and regexp_replace(upper(wk.applicant_name), '[^A-Z]', '', 'g')
                   = regexp_replace(upper(coalesce(mem->>'name', '')), '[^A-Z]', '', 'g')
             order by wk.active desc, wk.applicant_no asc, wk.id asc
             limit 1
          ) w on true
          left join public.worker_accounts wa on wa.worker_id = w.id
        ), '[]'::jsonb)
      )
    )
    from jsonb_array_elements(v_cards) as card
    left join lateral (
      select wk.village_no,
             (select vn.local_name from public.village_names vn where vn.gp_id = p_gp and vn.village_no = wk.village_no) as village
        from public.workers wk
       where wk.gp_id = p_gp
         and private.jc_base_key(wk.job_card_no) = private.jc_base_key(card->>'job_card_no')
       order by wk.active desc, wk.applicant_no asc, wk.id asc
       limit 1
    ) cv on true
  ), '[]'::jsonb);
end $$;
revoke all on function public.report_jc_register_lookup(smallint, text) from public, anon;
grant execute on function public.report_jc_register_lookup(smallint, text) to authenticated;

select private.schema_mark(296, 'Viewer VB-G RAM G Guarantee Card lookup (masked XXXX+last4 account, Bank/IFSC, Aadhaar name, eKYC/ABPS)');

commit;

notify pgrst, 'reload schema';
