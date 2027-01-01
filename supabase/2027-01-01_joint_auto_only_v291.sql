-- =====================================================================
-- Gram Setu SQL v291 — Phase B simplified: automatic-only Joint account
--
-- Changes:
--   1. Joint account is now AUTOMATIC ONLY:
--      same normalized account_no AND same first 4 letters of IFSC
--      (if either IFSC is empty, match normalized account_no only)
--      on another worker in the same GP.
--   2. Manual public.worker_accounts.is_joint flag is ignored.
--      No columns or existing data are dropped.
--   3. Revokes execute on public.admin_set_joint_account() from
--      public, anon, and authenticated.
--   4. Updates public.admin_worker_card() to use automatic-only detection
--      with IFSC prefix matching and always report is_joint_manual = false.
--
-- Safe to run after v290. Safe to run again.
-- =====================================================================

begin;

-- ---------- 1) Helper: automatic joint match (account_no + first 4 of IFSC) ----------
create or replace function private.worker_joint_others(
  p_gp smallint,
  p_worker_id bigint,
  p_account_no text,
  p_ifsc text
)
returns jsonb language sql stable security definer set search_path to '' as $$
  select case
    when private.worker_account_norm(p_account_no) is null then '[]'::jsonb
    else coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', x.id,
        'name', x.applicant_name,
        'applicant_no', x.applicant_no,
        'job_card_no', x.job_card_no
      ) order by x.job_card_no, x.applicant_no, x.id)
      from (
        select w.id, w.applicant_name, w.applicant_no, w.job_card_no
          from public.worker_accounts a
          join public.workers w on w.id = a.worker_id
         where w.gp_id = p_gp
           and w.id <> p_worker_id
           and private.worker_account_norm(a.account_no) = private.worker_account_norm(p_account_no)
           and (
             nullif(upper(left(btrim(coalesce(p_ifsc, '')), 4)), '') is null
             or nullif(upper(left(btrim(coalesce(a.ifsc, '')), 4)), '') is null
             or upper(left(btrim(coalesce(a.ifsc, '')), 4)) = upper(left(btrim(coalesce(p_ifsc, '')), 4))
           )
         order by w.job_card_no, w.applicant_no, w.id
         limit 10
      ) x
    ), '[]'::jsonb)
  end
$$;
revoke all on function private.worker_joint_others(smallint, bigint, text, text) from public, anon, authenticated;

-- Keep the 3-arg signature delegating to the 4-arg helper (empty IFSC = match number only)
create or replace function private.worker_joint_others(
  p_gp smallint,
  p_worker_id bigint,
  p_account_no text
)
returns jsonb language sql stable security definer set search_path to '' as $$
  select private.worker_joint_others(p_gp, p_worker_id, p_account_no, null)
$$;
revoke all on function private.worker_joint_others(smallint, bigint, text) from public, anon, authenticated;

-- ---------- 2) admin_worker_card: automatic-only Joint detection ----------
create or replace function public.admin_worker_card(p_gp_id smallint, p_worker_id bigint)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  v_uid uuid := private.require_admin_gp(p_gp_id);
  w public.workers;
  v_acc public.worker_accounts%rowtype;
  v_others jsonb := '[]'::jsonb;
  v_joint boolean := false;
begin
  select * into w from public.workers where id = p_worker_id and gp_id = p_gp_id;
  if not found then raise exception 'NOT_FOUND' using errcode = '22023'; end if;

  select * into v_acc from public.worker_accounts where worker_id = w.id;
  if found and private.worker_account_norm(v_acc.account_no) is not null then
    v_others := private.worker_joint_others(w.gp_id, w.id, v_acc.account_no, v_acc.ifsc);
    v_joint := jsonb_array_length(v_others) > 0;
  end if;

  return jsonb_build_object(
    'worker', jsonb_build_object(
       'id', w.id, 'job_card_no', w.job_card_no, 'applicant_no', w.applicant_no, 'name', w.applicant_name,
       'aadhaar_name', w.aadhaar_name,
       'village_no', w.village_no, 'village', (select local_name from public.village_names where gp_id = w.gp_id and village_no = w.village_no),
       'ekyc', w.ekyc, 'abps', w.abps, 'aadhaar_seeded', w.aadhaar_seeded, 'eligible', w.eligible,
       'active', w.active, 'inactive_reason', w.inactive_reason, 'inactive_at', w.inactive_at, 'keep_active', w.keep_active,
       'has_account', coalesce(btrim(v_acc.account_no), '') <> '',
       'account_no', nullif(btrim(v_acc.account_no), ''),
       'ifsc', nullif(btrim(v_acc.ifsc), ''),
       'bank_name', nullif(btrim(v_acc.bank_name), ''),
       'is_joint', v_joint,
       'is_joint_manual', false,
       'joint_note', null,
       'joint_others', v_others,
       'photo_returned', coalesce((select ph.status = 'returned' from public.account_photos ph where ph.worker_id = w.id order by ph.uploaded_at desc limit 1), false),
       'active_mark', (select m.reason from public.worker_marks m where m.worker_id = w.id and m.status in ('pending', 'open', 'approved') order by m.marked_at desc limit 1),
       'created_at', w.created_at, 'updated_at', w.updated_at),
    'account', case when coalesce(btrim(v_acc.account_no), '') <> '' then
      jsonb_build_object(
        'account_no', v_acc.account_no, 'ifsc', v_acc.ifsc, 'bank', v_acc.bank_name,
        'source', v_acc.source, 'updated_at', v_acc.updated_at,
        'is_joint', v_joint, 'is_joint_manual', false,
        'joint_note', null, 'joint_others', v_others
      ) else null end,
    'household', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', x.id, 'applicant_no', x.applicant_no, 'name', x.applicant_name,
        'aadhaar_name', x.aadhaar_name,
        'active', x.active, 'inactive_reason', x.inactive_reason, 'keep_active', x.keep_active,
        'ekyc', x.ekyc, 'abps', x.abps,
        'has_account', coalesce(btrim(xa.account_no), '') <> '',
        'account_no', nullif(btrim(xa.account_no), ''),
        'ifsc', nullif(btrim(xa.ifsc), ''),
        'bank_name', nullif(btrim(xa.bank_name), ''),
        'is_joint_manual', false,
        'joint_note', null,
        'joint_others', case when coalesce(btrim(xa.account_no), '') <> '' then private.worker_joint_others(x.gp_id, x.id, xa.account_no, xa.ifsc) else '[]'::jsonb end,
        'is_joint', case when coalesce(btrim(xa.account_no), '') <> '' then
          (jsonb_array_length(private.worker_joint_others(x.gp_id, x.id, xa.account_no, xa.ifsc)) > 0)
          else false end,
        'photo_returned', coalesce((select ph.status = 'returned' from public.account_photos ph where ph.worker_id = x.id order by ph.uploaded_at desc limit 1), false),
        'active_mark', (select m.reason from public.worker_marks m where m.worker_id = x.id and m.status in ('pending', 'open', 'approved') order by m.marked_at desc limit 1)
      ) order by x.applicant_no)
      from public.workers x
      left join public.worker_accounts xa on xa.worker_id = x.id
      where x.gp_id = w.gp_id and x.job_card_no = w.job_card_no and x.id <> w.id
    ), '[]'::jsonb),
    'marks', coalesce((select jsonb_agg(jsonb_build_object('reason', m.reason, 'status', m.status, 'note', m.note, 'admin_note', m.admin_note, 'at', m.marked_at) order by m.marked_at desc)
                  from public.worker_marks m where m.worker_id = w.id), '[]'::jsonb),
    'photos', coalesce((select jsonb_agg(jsonb_build_object('status', ph.status, 'at', ph.uploaded_at, 'done_at', ph.done_at, 'reason', ph.return_reason) order by ph.uploaded_at desc)
                  from (select * from public.account_photos where worker_id = w.id order by uploaded_at desc limit 5) ph), '[]'::jsonb),
    'lists', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'work_name', l.work_name, 'work_code', coalesce(r.work_code, l.work_code),
                    'state', l.submit_state, 'list_status', l.status, 'from_date', l.from_date, 'work_days', l.work_days,
                    'username', p.username, 'in_list', i.active,
                    'demand', r.demand_status, 'demand_at', r.demand_at, 'alloc', r.alloc_status, 'alloc_at', r.alloc_at) order by l.updated_at desc)
                  from public.demand_list_items i
                  join public.demand_lists l on l.id = i.list_id
                  left join public.profiles p on p.user_id = l.owner_id
                  left join public.list_item_results r on r.list_id = i.list_id and r.worker_id = i.worker_id
                 where i.worker_id = w.id and l.deleted_at is null), '[]'::jsonb),
    'pba', coalesce((select jsonb_agg(jsonb_build_object('work_code', iw.work_code, 'ben', iw.ben_name, 'status', iw.work_status,
                    'wl_no', iw.wl_no, 'mrs', (select count(*) from public.iay_mrs m where m.work_code = iw.work_code)))
                  from public.iay_works iw where iw.jcn = w.job_card_no), '[]'::jsonb)
  );
end $function$;
revoke all on function public.admin_worker_card(smallint, bigint) from public, anon;
grant execute on function public.admin_worker_card(smallint, bigint) to authenticated;

-- ---------- 3) Revoke execute on manual Joint RPC (keep function/columns/data) ----------
revoke all on function public.admin_set_joint_account(smallint, bigint, boolean, text) from public, anon, authenticated;

select private.schema_mark(291, 'Phase B simplified: automatic-only Joint account (account_no + IFSC prefix)');

commit;

notify pgrst, 'reload schema';
