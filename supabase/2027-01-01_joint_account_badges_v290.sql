-- =====================================================================
-- Gram Setu SQL v290 — Phase B: Joint account detection, manual mark/unmark
-- & member bank badges inside admin_worker_card
--
-- Changes:
--   1. Adds is_joint, joint_note, joint_marked_by, joint_marked_at on
--      public.worker_accounts (default false, non-breaking).
--   2. Adds expression index for fast normalized account_no duplicate lookup.
--   3. Adds private.worker_account_norm() and private.worker_joint_info().
--   4. Updates public.admin_worker_card() to include account_no, ifsc,
--      bank_name, is_joint, is_joint_manual, joint_note, joint_others on
--      'worker', 'account', and every 'household' member.
--   5. Adds public.admin_set_joint_account() (Admin only, audit logged).
--
-- Safe to run after v289. Safe to run again.
-- =====================================================================

begin;

-- ---------- 1) Schema additions on public.worker_accounts ----------
alter table public.worker_accounts
  add column if not exists is_joint boolean not null default false,
  add column if not exists joint_note text,
  add column if not exists joint_marked_by uuid,
  add column if not exists joint_marked_at timestamptz;

-- ---------- 2) Normalize account number helper + index ----------
create or replace function private.worker_account_norm(p text)
returns text language sql immutable set search_path to '' as $$
  select nullif(regexp_replace(upper(btrim(coalesce(p, ''))), '\s+', '', 'g'), '')
$$;
revoke all on function private.worker_account_norm(text) from public, anon, authenticated;

create index if not exists worker_accounts_norm_no_idx
  on public.worker_accounts (private.worker_account_norm(account_no))
  where coalesce(btrim(account_no), '') <> '';

-- ---------- 3) Helper: joint status + matching other workers in same GP ----------
create or replace function private.worker_joint_others(p_gp smallint, p_worker_id bigint, p_account_no text)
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
         order by w.job_card_no, w.applicant_no, w.id
         limit 10
      ) x
    ), '[]'::jsonb)
  end
$$;
revoke all on function private.worker_joint_others(smallint, bigint, text) from public, anon, authenticated;

-- ---------- 4) admin_worker_card: include bank badge + joint info per member ----------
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
    v_others := private.worker_joint_others(w.gp_id, w.id, v_acc.account_no);
    v_joint := coalesce(v_acc.is_joint, false) or jsonb_array_length(v_others) > 0;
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
       'is_joint_manual', coalesce(v_acc.is_joint, false),
       'joint_note', v_acc.joint_note,
       'joint_others', v_others,
       'photo_returned', coalesce((select ph.status = 'returned' from public.account_photos ph where ph.worker_id = w.id order by ph.uploaded_at desc limit 1), false),
       'active_mark', (select m.reason from public.worker_marks m where m.worker_id = w.id and m.status in ('pending', 'open', 'approved') order by m.marked_at desc limit 1),
       'created_at', w.created_at, 'updated_at', w.updated_at),
    'account', case when coalesce(btrim(v_acc.account_no), '') <> '' then
      jsonb_build_object(
        'account_no', v_acc.account_no, 'ifsc', v_acc.ifsc, 'bank', v_acc.bank_name,
        'source', v_acc.source, 'updated_at', v_acc.updated_at,
        'is_joint', v_joint, 'is_joint_manual', coalesce(v_acc.is_joint, false),
        'joint_note', v_acc.joint_note, 'joint_others', v_others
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
        'is_joint_manual', coalesce(xa.is_joint, false),
        'joint_note', xa.joint_note,
        'joint_others', case when coalesce(btrim(xa.account_no), '') <> '' then private.worker_joint_others(x.gp_id, x.id, xa.account_no) else '[]'::jsonb end,
        'is_joint', case when coalesce(btrim(xa.account_no), '') <> '' then
          (coalesce(xa.is_joint, false) or jsonb_array_length(private.worker_joint_others(x.gp_id, x.id, xa.account_no)) > 0)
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

-- ---------- 5) Admin RPC: mark / unmark Joint account manually (audit logged) ----------
create or replace function public.admin_set_joint_account(
  p_gp_id smallint,
  p_worker_id bigint,
  p_is_joint boolean,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
set statement_timeout to '30s'
as $$
declare
  v_uid uuid := private.require_admin_gp(p_gp_id);
  v_w public.workers%rowtype;
  v_acc public.worker_accounts%rowtype;
  v_note text := nullif(left(btrim(coalesce(p_note, '')), 200), '');
begin
  select * into v_w from public.workers where id = p_worker_id and gp_id = p_gp_id;
  if not found then
    raise exception 'NOT_FOUND' using errcode = '22023';
  end if;

  select * into v_acc from public.worker_accounts where worker_id = v_w.id;
  if not found or coalesce(btrim(v_acc.account_no), '') = '' then
    raise exception 'NO_ACCOUNT' using errcode = '22023';
  end if;

  update public.worker_accounts
     set is_joint = coalesce(p_is_joint, false),
         joint_note = case when coalesce(p_is_joint, false) then v_note else null end,
         joint_marked_by = v_uid,
         joint_marked_at = now()
   where worker_id = v_w.id;

  insert into public.audit_logs (actor_id, gp_id, action, entity, details)
  values (
    v_uid,
    p_gp_id,
    case when coalesce(p_is_joint, false) then 'account_marked_joint' else 'account_unmarked_joint' end,
    'worker_accounts',
    jsonb_build_object(
      'worker_id', v_w.id,
      'job_card_no', v_w.job_card_no,
      'applicant_no', v_w.applicant_no,
      'is_joint', coalesce(p_is_joint, false),
      'prev_is_joint', coalesce(v_acc.is_joint, false),
      'note', v_note,
      'account_no_last4', right(regexp_replace(coalesce(v_acc.account_no, ''), '\s+', '', 'g'), 4)
    )
  );

  return jsonb_build_object(
    'ok', true,
    'worker_id', v_w.id,
    'is_joint', coalesce(p_is_joint, false),
    'joint_note', case when coalesce(p_is_joint, false) then v_note else null end
  );
end $$;
revoke all on function public.admin_set_joint_account(smallint, bigint, boolean, text) from public, anon;
grant execute on function public.admin_set_joint_account(smallint, bigint, boolean, text) to authenticated;

select private.schema_mark(290, 'Phase B: Joint account detection, manual mark/unmark RPC, member bank badges');

commit;

notify pgrst, 'reload schema';
