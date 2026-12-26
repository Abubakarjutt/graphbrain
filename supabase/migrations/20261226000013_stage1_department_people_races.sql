-- Closes races in 20261226000011. A change of a membership looked up its links and
-- then wrote their copies. A link that was given to somebody else or removed at the
-- same moment left the former person's copy behind for good, or made the change fail
-- with 23503. The change can be a new account email, which Supabase Auth does not
-- try again.
--
-- Two rules now hold:
--  1. A change of a membership only updates copies that still show that membership.
--     It never adds one. Postgres checks this again after waiting for a copy, so a
--     link that changed meanwhile is skipped.
--  2. Whoever adds, changes or removes a link first takes a share lock on every
--     membership involved. A change of that membership then waits before it has
--     locked anything here, so the two cannot deadlock over the copies.

create function public.lock_department_member() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    perform from public.memberships where id = old.membership_id for share;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if tg_op = 'INSERT' or new.membership_id <> old.membership_id then
    perform from public.memberships where id = new.membership_id for share;
  end if;
  return new;
end $$;

-- The link's own copy. The share lock is held, so the membership read here is final.
create function public.copy_department_member() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.department_people (
    id, department_id, membership_id, org_id, user_id, role, status, title,
    manager_membership_id, full_name, email, avatar_path, timezone, created_at, updated_at
  )
  select new.id, new.department_id, m.id, m.org_id, m.user_id, m.role, m.status, m.title,
    m.manager_membership_id, m.full_name, m.email, m.avatar_path, m.timezone, m.created_at, m.updated_at
  from public.memberships m where m.org_id = new.org_id and m.id = new.membership_id
  on conflict (id) do update set
    department_id = excluded.department_id, membership_id = excluded.membership_id,
    org_id = excluded.org_id, user_id = excluded.user_id, role = excluded.role,
    status = excluded.status, title = excluded.title,
    manager_membership_id = excluded.manager_membership_id, full_name = excluded.full_name,
    email = excluded.email, avatar_path = excluded.avatar_path, timezone = excluded.timezone,
    created_at = excluded.created_at, updated_at = excluded.updated_at;
  return null;
end $$;

-- Rows keep their id, company and user (keep_owner), so those are not copied again.
create function public.copy_membership_to_departments() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.department_people set
    role = new.role, status = new.status, title = new.title,
    manager_membership_id = new.manager_membership_id, full_name = new.full_name,
    email = new.email, avatar_path = new.avatar_path, timezone = new.timezone,
    created_at = new.created_at, updated_at = new.updated_at
  where membership_id = new.id;
  return null;
end $$;

revoke execute on function
  public.lock_department_member(), public.copy_department_member(),
  public.copy_membership_to_departments()
from public, anon, authenticated;

create index on public.department_people (membership_id);

-- One statement, so that nothing changes between the new triggers and the repair.
do $$ begin
  lock table public.department_members, public.memberships in share row exclusive mode;

  drop trigger copy_people on public.department_members;
  drop trigger copy_people on public.memberships;
  drop function public.copy_department_people();

  create trigger lock_member before insert or update or delete on public.department_members
    for each row execute function public.lock_department_member();
  create trigger copy_people after insert or update on public.department_members
    for each row execute function public.copy_department_member();
  create trigger copy_people after update on public.memberships
    for each row execute function public.copy_membership_to_departments();

  -- Only what is wrong or missing, because every row written here is sent to devices.
  -- A copy without a link cannot exist: the foreign key removes it.
  delete from public.department_people p
  using public.department_members dm
  join public.memberships m on m.org_id = dm.org_id and m.id = dm.membership_id
  where dm.id = p.id and (
    p.department_id, p.membership_id, p.org_id, p.user_id, p.role, p.status, p.title,
    p.manager_membership_id, p.full_name, p.email, p.avatar_path, p.timezone, p.created_at, p.updated_at
  ) is distinct from (
    dm.department_id, m.id, m.org_id, m.user_id, m.role, m.status, m.title,
    m.manager_membership_id, m.full_name, m.email, m.avatar_path, m.timezone, m.created_at, m.updated_at
  );
  insert into public.department_people (
    id, department_id, membership_id, org_id, user_id, role, status, title,
    manager_membership_id, full_name, email, avatar_path, timezone, created_at, updated_at
  )
  select dm.id, dm.department_id, m.id, m.org_id, m.user_id, m.role, m.status, m.title,
    m.manager_membership_id, m.full_name, m.email, m.avatar_path, m.timezone, m.created_at, m.updated_at
  from public.department_members dm
  join public.memberships m on m.org_id = dm.org_id and m.id = dm.membership_id
  where not exists (select from public.department_people p where p.id = dm.id);
end $$;
