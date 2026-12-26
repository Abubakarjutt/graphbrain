-- Closes gaps left by 20261226000001..04. Clients can reach these tables
-- through the Supabase API too, so the rules cannot live in the write API alone.

-- Deactivated memberships keep the profile as it was ---------------------------

-- Otherwise a former member could still change what their old company sees.
create or replace function public.copy_profile_to_memberships() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.memberships
  set full_name = new.full_name, email = new.email,
      avatar_path = new.avatar_path, timezone = new.timezone
  where user_id = new.id and status = 'active';
  return null;
end $$;

create or replace function public.fill_membership_profile() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.status <> 'active' then
    new.full_name := old.full_name;
    new.email := old.email;
    new.avatar_path := old.avatar_path;
    new.timezone := old.timezone;
    return new;
  end if;
  if tg_op = 'INSERT' or old.status <> 'active' then
    -- Wait for a profile change in progress, which skips or cannot see this row.
    perform from public.profiles where id = new.user_id for share;
  end if;
  select p.full_name, p.email, p.avatar_path, p.timezone
  into new.full_name, new.email, new.avatar_path, new.timezone
  from public.profiles p where p.id = new.user_id;
  if not found then
    raise exception 'membership user has no profile' using errcode = 'foreign_key_violation';
  end if;
  return new;
end $$;

drop trigger fill_profile on public.memberships;
create trigger fill_profile
  before insert or update of status, full_name, email, avatar_path, timezone on public.memberships
  for each row execute function public.fill_membership_profile();

-- Department members ----------------------------------------------------------

-- Without org_id, a duplicate error told an admin of one company that a person
-- is in a department of another.
alter table public.department_members
  drop constraint department_members_department_id_membership_id_key,
  add unique (org_id, department_id, membership_id);
-- The new constraint covers (org_id, department_id). The policy helpers look up
-- a department without its company.
drop index public.department_members_org_id_department_id_idx;
create index on public.department_members (department_id);

-- Text a client can write -------------------------------------------------------

alter table public.memberships add check (char_length(title) <= 120);

-- A path in storage such as `<user id>/photo.png`, never a URL. No part starts
-- with a dot, so `..` is out too.
alter table public.profiles add check (
  char_length(avatar_path) <= 300
  and avatar_path ~ '^[A-Za-z0-9_-][A-Za-z0-9_.-]*(/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$'
);

-- Raises `invalid` for anything but a full zone name such as Asia/Karachi.
-- A check constraint cannot do this: it may not query pg_timezone_names.
create function public.check_timezone() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.timezone ~ '^(posix|right)/' or new.timezone = 'Factory'
    or not exists (select from pg_timezone_names where name = new.timezone) then
    raise exception 'invalid';
  end if;
  return new;
end $$;

-- Sign-up inserts profiles with the default, UTC, and must not fail or slow
-- down here. It reads only the name from the sign-up metadata and cleans it.
create trigger check_timezone before insert or update of timezone on public.profiles
  for each row when (new.timezone <> 'UTC') execute function public.check_timezone();
create trigger check_timezone before insert or update of timezone on public.orgs
  for each row when (new.timezone <> 'UTC') execute function public.check_timezone();
