-- Stage 2a tables (docs/superpowers/specs/2026-12-26-stage-2a-projects-design.md, section 10).
--
-- As in 20261226000001: ids come from the client, except for rows that only the
-- server makes, and foreign keys include org_id. Below a project they include
-- project_id too, so a task cannot have a status, label or parent of another
-- project. That fails with 23503, like an id that does not exist.
--
-- Deleting a row for good takes everything below it along. People only move tasks
-- to the bin (deleted_at); rows go when the bin is emptied or an admin deletes a
-- project. A status in use cannot be deleted. Files in storage are not removed
-- here: read attachments.path before deleting.

alter table public.memberships add column can_manage_projects boolean not null default false;
alter table public.profiles add column email_notifications boolean not null default true;

-- Keep this check the same as projectKeySchema in packages/domain.
create table public.projects (
  id uuid primary key,
  org_id uuid not null references public.orgs (id),
  name text not null check (
    char_length(name) <= 120
    and name ~ '[^\t-\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'
  ),
  key text collate "C" not null check (key ~ '^[A-Z][A-Z0-9]{1,5}$'),
  colour text collate "C" not null check (colour ~ '^[A-Za-z0-9#-]{1,32}$'),
  archived_at timestamptz,
  created_by_membership_id uuid not null,
  -- The number of the next task. Server only.
  next_number integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, key),
  foreign key (org_id, created_by_membership_id) references public.memberships (org_id, id)
);

create table public.project_members (
  id uuid primary key,
  org_id uuid not null references public.orgs (id),
  project_id uuid not null,
  membership_id uuid not null,
  role text not null check (role in ('manager', 'member')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, project_id, membership_id),
  foreign key (org_id, project_id) references public.projects (org_id, id) on delete cascade,
  foreign key (org_id, membership_id) references public.memberships (org_id, id)
);
create index on public.project_members (project_id);
create index on public.project_members (org_id, membership_id);

-- Positions are ordered by character code, as in packages/domain/src/position.ts,
-- and checked as positionSchema does.
create table public.project_statuses (
  id uuid primary key,
  org_id uuid not null references public.orgs (id),
  project_id uuid not null,
  name text not null check (
    char_length(name) <= 120
    and name ~ '[^\t-\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'
  ),
  category text not null check (category in ('not_started', 'in_progress', 'finished')),
  colour text collate "C" not null check (colour ~ '^[A-Za-z0-9#-]{1,32}$'),
  position text collate "C" not null check (
    char_length(position) <= 512 and position ~ '^[0-9A-Za-z]*[1-9A-Za-z]$'
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, project_id, id),
  foreign key (org_id, project_id) references public.projects (org_id, id) on delete cascade
);

create table public.project_labels (
  id uuid primary key,
  org_id uuid not null references public.orgs (id),
  project_id uuid not null,
  name text not null check (
    char_length(name) <= 120
    and name ~ '[^\t-\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'
  ),
  colour text collate "C" not null check (colour ~ '^[A-Za-z0-9#-]{1,32}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, project_id, id),
  foreign key (org_id, project_id) references public.projects (org_id, id) on delete cascade
);

create table public.tasks (
  id uuid primary key,
  org_id uuid not null references public.orgs (id),
  project_id uuid not null,
  parent_id uuid check (parent_id <> id),
  -- Set by trigger; whatever a writer puts here is ignored.
  number integer not null,
  title text not null check (
    char_length(title) <= 500
    and title ~ '[^\t-\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'
  ),
  status_id uuid not null,
  priority text not null default 'none'
    check (priority in ('none', 'low', 'medium', 'high', 'urgent')),
  due_date date,
  -- Finished tasks keep the name of somebody who left, so this is not a reference
  -- to project_members.
  assignee_membership_id uuid,
  position text collate "C" not null check (
    char_length(position) <= 512 and position ~ '^[0-9A-Za-z]*[1-9A-Za-z]$'
  ),
  created_by_membership_id uuid not null,
  -- Membership ids.
  description_mentions jsonb not null default '[]'
    check (jsonb_typeof(description_mentions) = 'array'),
  -- Set by trigger from the category of the status.
  completed_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, project_id, id),
  unique (org_id, project_id, number),
  foreign key (org_id, project_id) references public.projects (org_id, id) on delete cascade,
  foreign key (org_id, project_id, parent_id)
    references public.tasks (org_id, project_id, id) on delete cascade,
  foreign key (org_id, project_id, status_id)
    references public.project_statuses (org_id, project_id, id),
  foreign key (org_id, assignee_membership_id) references public.memberships (org_id, id),
  foreign key (org_id, created_by_membership_id) references public.memberships (org_id, id)
);
create index on public.tasks (parent_id);
create index on public.tasks (status_id);
create index on public.tasks (org_id, assignee_membership_id);
create index on public.tasks (deleted_at) where deleted_at is not null;

create table public.task_labels (
  id uuid primary key,
  org_id uuid not null references public.orgs (id),
  project_id uuid not null,
  task_id uuid not null,
  label_id uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, project_id, task_id, label_id),
  foreign key (org_id, project_id, task_id)
    references public.tasks (org_id, project_id, id) on delete cascade,
  foreign key (org_id, project_id, label_id)
    references public.project_labels (org_id, project_id, id) on delete cascade
);
create index on public.task_labels (label_id);

-- Yjs updates of a description, base64. Added and compacted, never changed.
create table public.task_updates (
  id uuid primary key,
  org_id uuid not null references public.orgs (id),
  project_id uuid not null,
  task_id uuid not null,
  data text not null,
  author_membership_id uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (org_id, project_id, task_id)
    references public.tasks (org_id, project_id, id) on delete cascade,
  foreign key (org_id, author_membership_id) references public.memberships (org_id, id)
);
create index on public.task_updates (org_id, project_id, task_id);

create table public.comments (
  id uuid primary key,
  org_id uuid not null references public.orgs (id),
  project_id uuid not null,
  task_id uuid not null,
  author_membership_id uuid not null,
  body text not null check (char_length(body) <= 100000),
  mentions jsonb not null default '[]' check (jsonb_typeof(mentions) = 'array'),
  edited_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, project_id, id),
  foreign key (org_id, project_id, task_id)
    references public.tasks (org_id, project_id, id) on delete cascade,
  foreign key (org_id, author_membership_id) references public.memberships (org_id, id)
);
create index on public.comments (org_id, project_id, task_id);

create table public.attachments (
  id uuid primary key,
  org_id uuid not null references public.orgs (id),
  project_id uuid not null,
  task_id uuid not null,
  uploader_membership_id uuid not null,
  name text not null check (char_length(name) between 1 and 255),
  size bigint not null check (size between 0 and 52428800),
  mime_type text not null check (char_length(mime_type) <= 255),
  -- As profiles.avatar_path: a path in storage, never a URL.
  path text collate "C" not null unique check (
    char_length(path) <= 300
    and path ~ '^[A-Za-z0-9_-][A-Za-z0-9_.-]*(/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$'
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (org_id, project_id, task_id)
    references public.tasks (org_id, project_id, id) on delete cascade,
  foreign key (org_id, uploader_membership_id) references public.memberships (org_id, id)
);
create index on public.attachments (org_id, project_id, task_id);

-- Written by triggers only. The actor is null when the server itself made the
-- change. Statuses, labels and people are kept by their name at that moment,
-- because they can be renamed or deleted later.
create table public.task_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs (id),
  project_id uuid not null,
  task_id uuid not null,
  actor_membership_id uuid,
  field text not null check (field in (
    'title', 'status', 'priority', 'due_date', 'assignee', 'labels', 'deleted', 'description'
  )),
  old_value text,
  new_value text,
  at timestamptz not null default clock_timestamp(),
  synced boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (org_id, project_id, task_id)
    references public.tasks (org_id, project_id, id) on delete cascade,
  foreign key (org_id, actor_membership_id) references public.memberships (org_id, id)
);
create index on public.task_events (org_id, project_id, task_id, at);
create index on public.task_events (at) where synced;

-- Written by triggers only, except read_at and emailed_at. task_id is null for
-- what concerns a whole project: `added` and `no_manager`.
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs (id),
  user_id uuid not null references public.profiles (id),
  type text not null check (type in (
    'assigned', 'mention', 'comment', 'status', 'added', 'unassigned', 'no_manager'
  )),
  project_id uuid not null,
  task_id uuid,
  comment_id uuid,
  actor_membership_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  read_at timestamptz,
  emailed_at timestamptz,
  synced boolean not null default true,
  foreign key (org_id, project_id) references public.projects (org_id, id) on delete cascade,
  foreign key (org_id, project_id, task_id)
    references public.tasks (org_id, project_id, id) on delete cascade,
  foreign key (org_id, project_id, comment_id)
    references public.comments (org_id, project_id, id) on delete cascade,
  foreign key (org_id, actor_membership_id) references public.memberships (org_id, id)
);
create index on public.notifications (user_id, created_at);
create index on public.notifications (org_id, project_id, task_id);
create index on public.notifications (comment_id);
create index on public.notifications (created_at) where synced;

-- As department_people (20261226000011): each project member with a copy of their
-- membership, so that a guest receives the people of a project as one unit. Server
-- only, kept by trigger. Leave out here whatever devices must not have.
create table public.project_people (
  -- The id of the project_members row.
  id uuid primary key references public.project_members (id) on delete cascade,
  project_id uuid not null,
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
  can_manage_projects boolean not null,
  -- Both are the membership's.
  created_at timestamptz not null,
  updated_at timestamptz not null
);
create index on public.project_people (membership_id);

-- Devices receive both kinds of copy as `memberships`, so they need the same columns.
-- Nobody has the permission yet, so the default is right for every row.
alter table public.department_people
  add column can_manage_projects boolean not null default false;

-- 20260731000004 grants `authenticated` full access to every later table. Closed
-- until the row-level security migration opens them one by one.
do $$
declare
  t text;
begin
  foreach t in array array[
    'projects', 'project_members', 'project_statuses', 'project_labels', 'tasks',
    'task_labels', 'task_updates', 'comments', 'attachments', 'task_events',
    'notifications', 'project_people'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('revoke truncate on public.%I from service_role', t);
    execute format('grant select on public.%I to powersync_role', t);
    execute format('alter publication powersync add table public.%I', t);
  end loop;
end $$;
revoke all on public.project_people from service_role;
