-- Stage 1 tables (docs/superpowers/specs/2026-12-25-stage-1-foundation-design.md, section 4).
--
-- Ids come from the client, so synced tables have no default id. Only rows the
-- server itself makes have one.
--
-- Rows of one company can only point at rows of the same company: those foreign
-- keys include org_id. A reference to another company therefore fails with
-- SQLSTATE 23503 (foreign_key_violation), exactly like an id that does not
-- exist, so the caller cannot tell the two apart. Treat it as `not_found`.
--
-- The pattern in the name checks means "has a character that JavaScript's trim()
-- would keep", to match nameSchema in packages/domain. Postgres trim() removes
-- plain spaces only.

create table public.orgs (
  id uuid primary key,
  name text not null check (
    char_length(name) <= 120
    and name ~ '[^\t-\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'
  ),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  timezone text not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Created by a trigger on auth.users. An auth user can be deleted until they
-- join a company; after that the membership keeps the profile.
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text not null check (
    char_length(full_name) <= 120
    and full_name ~ '[^\t-\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'
  ),
  avatar_path text,
  timezone text not null default 'UTC',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.memberships (
  id uuid primary key,
  org_id uuid not null references public.orgs (id),
  user_id uuid not null references public.profiles (id),
  role text not null check (role in ('admin', 'hr', 'finance', 'member', 'guest')),
  status text not null default 'active' check (status in ('active', 'deactivated')),
  title text,
  manager_membership_id uuid,
  -- Copied from the profile by trigger; whatever a writer puts here is ignored.
  full_name text not null,
  email text not null,
  avatar_path text,
  timezone text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, user_id),
  unique (org_id, id),
  foreign key (org_id, manager_membership_id) references public.memberships (org_id, id)
);
create index on public.memberships (user_id);
create index on public.memberships (org_id, manager_membership_id);

create table public.departments (
  id uuid primary key,
  org_id uuid not null references public.orgs (id),
  name text not null check (
    char_length(name) <= 120
    and name ~ '[^\t-\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'
  ),
  parent_id uuid,
  lead_membership_id uuid,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, parent_id) references public.departments (org_id, id),
  foreign key (org_id, lead_membership_id) references public.memberships (org_id, id)
);
create index on public.departments (org_id, parent_id);
create index on public.departments (org_id, lead_membership_id);

create table public.department_members (
  id uuid primary key,
  org_id uuid not null references public.orgs (id),
  department_id uuid not null,
  membership_id uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (department_id, membership_id),
  foreign key (org_id, department_id) references public.departments (org_id, id),
  foreign key (org_id, membership_id) references public.memberships (org_id, id)
);
create index on public.department_members (org_id, department_id);
create index on public.department_members (org_id, membership_id);

-- Every department with each of its ancestors, itself included. Server only,
-- kept by trigger. Archived departments keep their place in the tree.
create table public.department_closure (
  org_id uuid not null references public.orgs (id),
  ancestor_id uuid not null references public.departments (id) on delete cascade,
  descendant_id uuid not null references public.departments (id) on delete cascade,
  primary key (ancestor_id, descendant_id)
);
create index on public.department_closure (descendant_id);
create index on public.department_closure (org_id);

create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs (id),
  email text not null,
  role text not null check (role in ('admin', 'hr', 'finance', 'member', 'guest')),
  department_id uuid,
  token_hash text not null unique,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (org_id, department_id) references public.departments (org_id, id)
);
create index on public.invitations (org_id, department_id);

-- Written by triggers only. actor_id is the auth user id, null when the change
-- was not made on behalf of a signed-in user.
create table public.audit_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs (id),
  actor_id uuid,
  action text not null check (action in ('insert', 'update', 'delete')),
  entity text not null,
  entity_id uuid not null,
  before jsonb,
  after jsonb,
  at timestamptz not null default clock_timestamp(),
  synced boolean not null default true
);
create index on public.audit_events (org_id, at desc);
create index on public.audit_events (at) where synced;

-- The user is part of the key, so nobody can block another user's transaction
-- by using its id first.
create table public.applied_transactions (
  client_tx_id uuid not null,
  user_id uuid not null references public.profiles (id) on delete cascade,
  at timestamptz not null default now(),
  primary key (user_id, client_tx_id)
);

-- org_id is null when the rejected change belongs to no company, such as a
-- profile edit.
create table public.write_rejections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  org_id uuid references public.orgs (id),
  client_tx_id uuid not null,
  reason_code text not null,
  message text not null,
  payload jsonb not null,
  dismissed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.write_rejections (user_id);
create index on public.write_rejections (org_id);

-- 20260731000004 grants `authenticated` full access to every later table.
-- Close these until the row-level security migration opens them one by one.
do $$
declare
  t text;
begin
  foreach t in array array[
    'orgs', 'profiles', 'memberships', 'departments', 'department_members',
    'department_closure', 'invitations', 'audit_events', 'applied_transactions',
    'write_rejections'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;
