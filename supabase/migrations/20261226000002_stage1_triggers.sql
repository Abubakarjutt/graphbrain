-- Stage 1 rules and derived data.
--
-- A broken rule raises SQLSTATE P0001 with one of these exact messages, which
-- are RejectionCode values in packages/domain:
--   cycle       a department or line manager would end up above itself
--   too_deep    a department would be below level 6 (MAX_DEPARTMENT_DEPTH)
--   last_admin  the company would have no active admin
--   invalid     a row would move to another company, or a membership to another user
-- References to another company fail as foreign keys, see 20261226000001.
--
-- These functions are SECURITY DEFINER because they read and write rows the
-- caller may not be allowed to see, such as the audit log.
--
-- The checks run after the statement, against its final result, and hold a lock
-- per company until the transaction ends. Whoever waited then reads the other's
-- committed change. That relies on READ COMMITTED, the default: do not write to
-- these tables under REPEATABLE READ.

create function public.lock_org(org uuid) returns void
language sql set search_path = ''
as $$ select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(org::text, 0)) $$;

-- updated_at ----------------------------------------------------------------

create function public.touch_updated_at() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger touch_updated_at before update on public.orgs
  for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.profiles
  for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.memberships
  for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.departments
  for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.department_members
  for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.invitations
  for each row execute function public.touch_updated_at();
create trigger touch_updated_at before update on public.write_rejections
  for each row execute function public.touch_updated_at();

-- Rows stay in their company -------------------------------------------------

create function public.refuse_change() returns trigger
language plpgsql set search_path = ''
as $$ begin raise exception 'invalid'; end $$;

create trigger keep_owner before update on public.memberships
  for each row when (new.org_id <> old.org_id or new.user_id <> old.user_id)
  execute function public.refuse_change();
create trigger keep_owner before update on public.departments
  for each row when (new.org_id <> old.org_id) execute function public.refuse_change();
create trigger keep_owner before update on public.department_members
  for each row when (new.org_id <> old.org_id) execute function public.refuse_change();
create trigger keep_owner before update on public.invitations
  for each row when (new.org_id <> old.org_id) execute function public.refuse_change();

-- Profiles ------------------------------------------------------------------

-- A name that always passes the check on profiles.full_name. This runs during
-- sign-up, where an error would stop the person from signing up at all.
create function public.initial_full_name(email text, metadata jsonb) returns text
language sql immutable set search_path = ''
as $$
  select left(coalesce(
    (select t.name from (
      select v.n, regexp_replace(v.raw,
        '^[\t-\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[\t-\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$',
        '', 'g') as name
      from (values (1, metadata ->> 'full_name'), (2, split_part(email, '@', 1))) as v (n, raw)
    ) t where t.name <> '' order by t.n limit 1),
    'New user'), 120)
$$;

create function public.sync_auth_user() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.email is null or new.email = '' then
    return null;
  end if;
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, public.initial_full_name(new.email, new.raw_user_meta_data))
  on conflict (id) do update set email = excluded.email;
  return null;
end $$;

create trigger stage1_profile_insert after insert on auth.users
  for each row execute function public.sync_auth_user();
create trigger stage1_profile_email after update of email on auth.users
  for each row when (new.email is distinct from old.email)
  execute function public.sync_auth_user();

insert into public.profiles (id, email, full_name)
select id, email, public.initial_full_name(email, raw_user_meta_data)
from auth.users where email <> '';

create function public.fill_membership_profile() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- Wait for a profile change in progress, which cannot see this row yet.
    perform from public.profiles where id = new.user_id for share;
  end if;
  select p.full_name, p.email, p.avatar_path, p.timezone
  into new.full_name, new.email, new.avatar_path, new.timezone
  from public.profiles p where p.id = new.user_id;
  return new;
end $$;

create trigger fill_profile
  before insert or update of full_name, email, avatar_path, timezone on public.memberships
  for each row execute function public.fill_membership_profile();

create function public.copy_profile_to_memberships() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.memberships
  set full_name = new.full_name, email = new.email,
      avatar_path = new.avatar_path, timezone = new.timezone
  where user_id = new.id;
  return null;
end $$;

create trigger copy_to_memberships after update on public.profiles
  for each row when (
    (new.full_name, new.email, new.avatar_path, new.timezone)
    is distinct from (old.full_name, old.email, old.avatar_path, old.timezone)
  )
  execute function public.copy_profile_to_memberships();

-- Line managers -------------------------------------------------------------

create function public.check_manager_cycle() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.manager_membership_id is null then
    return null;
  end if;
  perform public.lock_org(new.org_id);
  -- `union` drops repeats, so this ends even inside a cycle.
  if new.id in (
    with recursive above (id) as (
      select new.manager_membership_id
      union
      select m.manager_membership_id from public.memberships m join above on m.id = above.id
    )
    select id from above where id is not null
  ) then
    raise exception 'cycle';
  end if;
  return null;
end $$;

create trigger check_manager_cycle
  after insert or update of manager_membership_id on public.memberships
  for each row execute function public.check_manager_cycle();

-- Department tree -----------------------------------------------------------

create function public.maintain_department_tree() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  above uuid[];
  height integer;
begin
  if tg_op = 'UPDATE' and new.parent_id is not distinct from old.parent_id then
    return null;
  end if;
  perform public.lock_org(new.org_id);

  with recursive up (id) as (
    select new.parent_id
    union
    select d.parent_id from public.departments d join up on d.id = up.id
  )
  select coalesce(array_agg(id), '{}') into above from up where id is not null;
  if new.id = any (above) then
    raise exception 'cycle';
  end if;

  with recursive down (id, level) as (
    select new.id, 1
    union all
    select d.id, down.level + 1 from public.departments d join down on d.parent_id = down.id
  )
  select max(level) into height from down;
  if cardinality(above) + height > 6 then
    raise exception 'too_deep';
  end if;

  -- Rebuild the rows of everything that moved: this department and all below it.
  -- Reading parent_id rather than the old closure keeps this right when one
  -- statement changes several departments.
  with recursive down (id) as (
    select new.id
    union
    select d.id from public.departments d join down on d.parent_id = down.id
  )
  delete from public.department_closure where descendant_id in (select id from down);

  with recursive down (id) as (
    select new.id
    union
    select d.id from public.departments d join down on d.parent_id = down.id
  ), pairs (ancestor_id, descendant_id) as (
    select id, id from down
    union
    select d.parent_id, pairs.descendant_id
    from public.departments d join pairs on d.id = pairs.ancestor_id
    where d.parent_id is not null
  )
  insert into public.department_closure (org_id, ancestor_id, descendant_id)
  select new.org_id, ancestor_id, descendant_id from pairs;
  return null;
end $$;

create trigger maintain_tree after insert or update of parent_id on public.departments
  for each row execute function public.maintain_department_tree();

-- Last admin ----------------------------------------------------------------

create function public.check_last_admin() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.lock_org(old.org_id);
  if not exists (
    select from public.memberships
    where org_id = old.org_id and role = 'admin' and status = 'active'
  ) then
    raise exception 'last_admin';
  end if;
  return null;
end $$;

create trigger check_last_admin_update after update on public.memberships
  for each row when (
    old.role = 'admin' and old.status = 'active'
    and (new.role <> 'admin' or new.status <> 'active')
  )
  execute function public.check_last_admin();
create trigger check_last_admin_delete after delete on public.memberships
  for each row when (old.role = 'admin' and old.status = 'active')
  execute function public.check_last_admin();

-- Audit log -----------------------------------------------------------------

-- Admins receive audit events on their devices, so token hashes are left out.
create function public.write_audit_event() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  old_row jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) - 'token_hash' end;
  new_row jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) - 'token_hash' end;
  any_row jsonb := coalesce(new_row, old_row);
begin
  if tg_op = 'UPDATE' and old_row - 'updated_at' = new_row - 'updated_at' then
    return null; -- nothing changed
  end if;
  insert into public.audit_events (org_id, actor_id, action, entity, entity_id, before, after)
  values (
    -- A company's own row has no org_id column: its id is the company.
    coalesce(any_row ->> 'org_id', any_row ->> 'id')::uuid,
    auth.uid(), lower(tg_op), tg_table_name, (any_row ->> 'id')::uuid, old_row, new_row
  );
  return null;
end $$;

create trigger write_audit_event after insert or update on public.orgs
  for each row execute function public.write_audit_event();
create trigger write_audit_event after insert or update or delete on public.memberships
  for each row execute function public.write_audit_event();
create trigger write_audit_event after insert or update or delete on public.departments
  for each row execute function public.write_audit_event();
create trigger write_audit_event after insert or update or delete on public.department_members
  for each row execute function public.write_audit_event();
create trigger write_audit_event after insert or update or delete on public.invitations
  for each row execute function public.write_audit_event();

create function public.protect_audit_events() returns trigger
language plpgsql set search_path = ''
as $$
begin
  -- `synced` only says whether devices still receive the event.
  if tg_op = 'UPDATE' and to_jsonb(new) - 'synced' = to_jsonb(old) - 'synced' then
    return new;
  end if;
  raise exception 'audit_events is append-only' using errcode = '42501';
end $$;

create trigger append_only before update or delete on public.audit_events
  for each row execute function public.protect_audit_events();
create trigger append_only_truncate before truncate on public.audit_events
  for each statement execute function public.protect_audit_events();

-- Postgres lets everyone execute new functions, and the API exposes the ones in
-- this schema. Trigger functions cannot be called directly; these two can.
revoke execute on function public.lock_org(uuid) from public, anon, authenticated;
revoke execute on function public.initial_full_name(text, jsonb) from public, anon, authenticated;
