-- Corrections to 20261226000001 and 20261226000002, which were already applied.

-- Every company-owned table has created_at and updated_at. Neither of these
-- needs the touch trigger: closure rows are replaced, never updated, and an
-- audit event must not change (protect_audit_events refuses a new updated_at).
alter table public.department_closure
  add column created_at timestamptz not null default now(),
  add column updated_at timestamptz not null default now();
alter table public.audit_events
  add column created_at timestamptz not null default now(),
  add column updated_at timestamptz not null default now();

-- Supabase's default privileges leave this to service_role, and TRUNCATE skips
-- row triggers and row-level security.
revoke truncate on
  public.orgs, public.profiles, public.memberships, public.departments,
  public.department_members, public.department_closure, public.invitations,
  public.audit_events, public.applied_transactions, public.write_rejections
from service_role;

-- Under a stricter isolation level the checks would read an old snapshot after
-- waiting for the lock, and let a broken rule through.
create or replace function public.lock_org(org uuid) returns void
language plpgsql set search_path = ''
as $$
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'company rules need READ COMMITTED isolation' using errcode = '25000';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(org::text, 0));
end $$;

-- A user without a profile fails like any other missing reference (23503),
-- instead of on the empty name (23502).
create or replace function public.fill_membership_profile() returns trigger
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
  if not found then
    raise exception 'membership user has no profile' using errcode = 'foreign_key_violation';
  end if;
  return new;
end $$;

-- Row ids are fixed too: devices and the audit log refer to them.
drop trigger keep_owner on public.memberships;
create trigger keep_owner before update on public.memberships
  for each row when (new.id <> old.id or new.org_id <> old.org_id or new.user_id <> old.user_id)
  execute function public.refuse_change();
drop trigger keep_owner on public.departments;
create trigger keep_owner before update on public.departments
  for each row when (new.id <> old.id or new.org_id <> old.org_id)
  execute function public.refuse_change();
drop trigger keep_owner on public.department_members;
create trigger keep_owner before update on public.department_members
  for each row when (new.id <> old.id or new.org_id <> old.org_id)
  execute function public.refuse_change();
drop trigger keep_owner on public.invitations;
create trigger keep_owner before update on public.invitations
  for each row when (new.id <> old.id or new.org_id <> old.org_id)
  execute function public.refuse_change();
