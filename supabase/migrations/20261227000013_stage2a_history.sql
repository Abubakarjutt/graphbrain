-- Version history of descriptions
-- (docs/superpowers/specs/2026-12-26-stage-2a-projects-design.md, sections 7 and 10).
--
-- The four tables are for the server only: they hold text that people deleted. No API role
-- has access, and no stream sends them. People read them through the routes in
-- apps/server/src/routes/history.ts. All of them go with the task.

-- Null for the row that the server puts in place of many. It says no longer who wrote what.
alter table public.task_updates alter column author_membership_id drop not null;

-- What the server looks for every minute: rows that are not compacted yet.
create index task_updates_from_people
  on public.task_updates (org_id, project_id, task_id, created_at)
  where author_membership_id is not null;

-- Everything ever written in a description, as one Yjs update in base64. Text that was deleted
-- over 90 days ago is taken out.
create table public.description_history (
  task_id uuid primary key,
  org_id uuid not null,
  project_id uuid not null,
  data text not null,
  updated_at timestamptz not null default now(),
  foreign key (org_id, project_id, task_id)
    references public.tasks (org_id, project_id, id) on delete cascade
);

-- A Yjs snapshot says which part of the history was there at that moment. The authors are
-- those of the rows since the version before.
create table public.description_versions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  project_id uuid not null,
  task_id uuid not null,
  snapshot bytea not null,
  author_membership_ids uuid[] not null,
  at timestamptz not null,
  foreign key (org_id, project_id, task_id)
    references public.tasks (org_id, project_id, id) on delete cascade
);
create index on public.description_versions (org_id, project_id, task_id, at);
create index on public.description_versions (at);

-- Text that is gone although nobody deleted it, with the line it was in.
create table public.description_lost_text (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  project_id uuid not null,
  task_id uuid not null,
  text text not null,
  line text,
  author_membership_id uuid,
  at timestamptz not null,
  foreign key (org_id, project_id, task_id)
    references public.tasks (org_id, project_id, id) on delete cascade,
  foreign key (org_id, author_membership_id) references public.memberships (org_id, id)
);
create index on public.description_lost_text (org_id, project_id, task_id, at);
create index on public.description_lost_text (at);

-- Whose Yjs client id it is. Nobody else may write under it, also once the rows that showed
-- it are compacted. Never removed while the task is there.
create table public.description_clients (
  task_id uuid not null,
  client_id bigint not null,
  org_id uuid not null,
  project_id uuid not null,
  membership_id uuid not null,
  at timestamptz not null default now(),
  primary key (task_id, client_id),
  foreign key (org_id, project_id, task_id)
    references public.tasks (org_id, project_id, id) on delete cascade,
  foreign key (org_id, membership_id) references public.memberships (org_id, id)
);

do $$
declare
  t text;
begin
  foreach t in array array[
    'description_history', 'description_versions', 'description_lost_text', 'description_clients'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
  end loop;
end $$;
