-- Lets a guest receive the people of a department as one unit.
--
-- PowerSync groups rows by a column of the row itself, and a membership does not
-- say which departments it is in. Guests therefore needed one lookup for every
-- person in every department, and above 1,000 the service refused the whole sync.
-- Here each department member is stored with a copy of their membership, so a
-- guest needs one group per department, whatever its size.
--
-- Server only, kept by the triggers below. Devices receive these rows as
-- `memberships` (infra/powersync/sync-streams.yaml). Leave out here whatever
-- devices must not have; deactivated_at is missing for that reason.
create table public.department_people (
  -- The id of the department_members row.
  id uuid primary key references public.department_members (id) on delete cascade,
  department_id uuid not null,
  membership_id uuid not null,
  org_id uuid not null,
  user_id uuid not null,
  role text not null,
  status text not null,
  title text,
  manager_membership_id uuid,
  full_name text not null,
  email text not null,
  avatar_path text,
  timezone text not null,
  -- Both are the membership's.
  created_at timestamptz not null,
  updated_at timestamptz not null
);

alter table public.department_people enable row level security;
revoke all on public.department_people from public, anon, authenticated, service_role;

create function public.copy_department_people() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  links uuid[];
begin
  if tg_table_name = 'department_members' then
    links := array[new.id];
  else
    select array_agg(dm.id) into links from public.department_members dm
    where dm.org_id = new.org_id and dm.membership_id = new.id;
  end if;

  -- `for share` waits for a change of the membership in progress, which cannot see
  -- a new link yet, and makes a later one wait for this link.
  insert into public.department_people (
    id, department_id, membership_id, org_id, user_id, role, status, title,
    manager_membership_id, full_name, email, avatar_path, timezone, created_at, updated_at
  )
  select dm.id, dm.department_id, m.id, m.org_id, m.user_id, m.role, m.status, m.title,
    m.manager_membership_id, m.full_name, m.email, m.avatar_path, m.timezone, m.created_at, m.updated_at
  from public.department_members dm
  join public.memberships m on m.org_id = dm.org_id and m.id = dm.membership_id
  where dm.id = any (links)
  for share of m
  on conflict (id) do update set
    department_id = excluded.department_id, membership_id = excluded.membership_id,
    org_id = excluded.org_id, user_id = excluded.user_id, role = excluded.role,
    status = excluded.status, title = excluded.title,
    manager_membership_id = excluded.manager_membership_id, full_name = excluded.full_name,
    email = excluded.email, avatar_path = excluded.avatar_path, timezone = excluded.timezone,
    created_at = excluded.created_at, updated_at = excluded.updated_at;
  return null;
end $$;
revoke execute on function public.copy_department_people() from public, anon, authenticated;

-- Removing a link removes its copy through the foreign key.
create trigger copy_people after insert or update on public.department_members
  for each row execute function public.copy_department_people();
create trigger copy_people after update on public.memberships
  for each row execute function public.copy_department_people();

-- The triggers exist already, so a change made meanwhile is not lost.
insert into public.department_people (
  id, department_id, membership_id, org_id, user_id, role, status, title,
  manager_membership_id, full_name, email, avatar_path, timezone, created_at, updated_at
)
select dm.id, dm.department_id, m.id, m.org_id, m.user_id, m.role, m.status, m.title,
  m.manager_membership_id, m.full_name, m.email, m.avatar_path, m.timezone, m.created_at, m.updated_at
from public.department_members dm
join public.memberships m on m.org_id = dm.org_id and m.id = dm.membership_id
on conflict (id) do nothing;

grant select on public.department_people to powersync_role;
alter publication powersync add table public.department_people;
