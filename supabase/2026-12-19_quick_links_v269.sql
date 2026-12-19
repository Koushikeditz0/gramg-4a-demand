-- =====================================================================
-- v269 · Quick links (Admin → Reports & Registers → Quick links)
--   Bookmark cards for portal reports: one click opens the page in a new tab.
--   A link belongs to one of three groups of people:
--     all  = every GP's Admin sees it   (only Super Admin adds / edits)
--     gp   = every Admin of one GP      (that GP's Admin or Super Admin)
--     me   = only the person who added it (any Admin)
--   admin_quick_links(p_gp_id)                  — the cards for this GP
--   admin_quick_link_save(p_id, p_gp_id, ...)   — add (p_id null) or edit
--   admin_quick_link_delete(p_id)
--   Only http / https addresses are kept. Nothing on the portal is read or
--   changed: the browser just opens the saved address.
-- Supabase dashboard → SQL Editor → paste all → Run. Safe to run twice.
-- =====================================================================
begin;

create table if not exists public.quick_links (
  id          bigint generated always as identity primary key,
  scope       text not null check (scope in ('all', 'gp', 'me')),
  gp_id       smallint references public.gram_panchayats(id) on delete cascade,
  owner_id    uuid references auth.users(id) on delete cascade,
  title       text not null check (char_length(btrim(title)) between 1 and 80),
  url         text not null check (char_length(url) between 8 and 2000 and url ~* '^https?://[^\s/]+'),
  note        text check (note is null or char_length(note) <= 140),
  grp         text not null default 'অন্যান্য' check (char_length(btrim(grp)) between 1 and 40),
  icon        text check (icon is null or char_length(icon) <= 8),
  created_by  uuid references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check ((scope = 'gp') = (gp_id is not null)),
  check ((scope = 'me') = (owner_id is not null))
);
create index if not exists quick_links_gp_idx on public.quick_links (gp_id) where scope = 'gp';
create index if not exists quick_links_owner_idx on public.quick_links (owner_id) where scope = 'me';
-- read / write only through the functions below
alter table public.quick_links enable row level security;
revoke all on public.quick_links from public, anon, authenticated;

-- may the caller change this row?
create or replace function private.quick_link_can_edit(r public.quick_links)
 returns boolean language plpgsql stable security definer set search_path to '' as $$
declare v_scope smallint;
begin
  if r.scope = 'me' then return r.owner_id = auth.uid(); end if;
  if private.is_super_admin() then return true; end if;
  if r.scope = 'all' then return false; end if;
  begin v_scope := private.admin_scope(); exception when others then return false; end;
  return v_scope is not distinct from r.gp_id;
end $$;
revoke all on function private.quick_link_can_edit(public.quick_links) from public, anon, authenticated;

create or replace function public.admin_quick_links(p_gp_id smallint)
 returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id); v_super boolean := private.is_super_admin(); v_gp_admin boolean;
begin
  v_gp_admin := v_super or (private.admin_scope() is not distinct from p_gp_id);
  return jsonb_build_object(
    'super', v_super,
    'can_gp', v_gp_admin,
    'rows', coalesce((select jsonb_agg(jsonb_build_object(
        'id', q.id, 'scope', q.scope, 'title', q.title, 'url', q.url, 'note', q.note,
        'grp', q.grp, 'icon', q.icon, 'mine', q.created_by = v_uid,
        'can_edit', private.quick_link_can_edit(q)) order by q.grp, q.id)
      from public.quick_links q
      where q.scope = 'all'
         or (q.scope = 'gp' and q.gp_id = p_gp_id)
         or (q.scope = 'me' and q.owner_id = v_uid)), '[]'::jsonb));
end $$;
revoke all on function public.admin_quick_links(smallint) from public, anon;
grant execute on function public.admin_quick_links(smallint) to authenticated;

create or replace function public.admin_quick_link_save(
  p_id bigint, p_gp_id smallint, p_scope text, p_title text, p_url text,
  p_note text default null, p_grp text default null, p_icon text default null)
 returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_uid uuid := private.require_admin_gp(p_gp_id); v_old public.quick_links%rowtype; v_row public.quick_links%rowtype;
        v_url text := btrim(coalesce(p_url, '')); v_n integer;
begin
  if p_scope not in ('all', 'gp', 'me') then raise exception 'BAD_INPUT' using errcode = '22023'; end if;
  if char_length(btrim(coalesce(p_title, ''))) not between 1 and 80 then raise exception 'BAD_TITLE' using errcode = '22023'; end if;
  if v_url !~* '^https?://[^\s/]+' or char_length(v_url) > 2000 then raise exception 'BAD_URL' using errcode = '22023'; end if;
  if p_scope = 'all' and not private.is_super_admin() then raise exception 'NOT_AUTHORIZED' using errcode = '42501'; end if;
  if p_scope = 'gp' and not (private.is_super_admin() or private.admin_scope() is not distinct from p_gp_id) then
    raise exception 'NOT_AUTHORIZED' using errcode = '42501';
  end if;

  if p_id is not null then
    select * into v_old from public.quick_links where id = p_id for update;
    if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
    if not private.quick_link_can_edit(v_old) then raise exception 'NOT_AUTHORIZED' using errcode = '42501'; end if;
  else
    select count(*) into v_n from public.quick_links q
     where (p_scope = 'all' and q.scope = 'all') or (p_scope = 'gp' and q.scope = 'gp' and q.gp_id = p_gp_id)
        or (p_scope = 'me' and q.scope = 'me' and q.owner_id = v_uid);
    if v_n >= 200 then raise exception 'TOO_MANY' using errcode = '22023'; end if;
  end if;

  if p_id is null then
    insert into public.quick_links (scope, gp_id, owner_id, title, url, note, grp, icon, created_by)
    values (p_scope, case when p_scope = 'gp' then p_gp_id end, case when p_scope = 'me' then v_uid end,
            btrim(p_title), v_url, nullif(btrim(coalesce(p_note, '')), ''),
            coalesce(nullif(btrim(coalesce(p_grp, '')), ''), 'অন্যান্য'), nullif(btrim(coalesce(p_icon, '')), ''), v_uid)
    returning * into v_row;
  else
    update public.quick_links set
      scope = p_scope,
      gp_id = case when p_scope = 'gp' then coalesce(case when v_old.scope = 'gp' then v_old.gp_id end, p_gp_id) end,
      owner_id = case when p_scope = 'me' then coalesce(v_old.owner_id, v_uid) end,
      title = btrim(p_title), url = v_url, note = nullif(btrim(coalesce(p_note, '')), ''),
      grp = coalesce(nullif(btrim(coalesce(p_grp, '')), ''), 'অন্যান্য'), icon = nullif(btrim(coalesce(p_icon, '')), ''),
      updated_at = now()
    where id = p_id returning * into v_row;
  end if;
  return jsonb_build_object('ok', true, 'id', v_row.id);
end $$;
revoke all on function public.admin_quick_link_save(bigint, smallint, text, text, text, text, text, text) from public, anon;
grant execute on function public.admin_quick_link_save(bigint, smallint, text, text, text, text, text, text) to authenticated;

create or replace function public.admin_quick_link_delete(p_id bigint)
 returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_old public.quick_links%rowtype;
begin
  perform private.admin_scope();   -- logged-in Admin only
  select * into v_old from public.quick_links where id = p_id for update;
  if not found then return jsonb_build_object('ok', true, 'id', p_id); end if;
  if not private.quick_link_can_edit(v_old) then raise exception 'NOT_AUTHORIZED' using errcode = '42501'; end if;
  delete from public.quick_links where id = p_id;
  return jsonb_build_object('ok', true, 'id', p_id);
end $$;
revoke all on function public.admin_quick_link_delete(bigint) from public, anon;
grant execute on function public.admin_quick_link_delete(bigint) to authenticated;

select private.schema_mark(269, 'Admin: Quick links (portal report cards)');

commit;

notify pgrst, 'reload schema';
