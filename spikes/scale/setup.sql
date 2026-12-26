-- Test stack only, removed again by stack.sh. The tables of stage 2a that sync by project, with the
-- columns that matter for size. RLS is on without policies: only the owner writes here.
create table public.spike_projects (
  id uuid primary key, org_id uuid not null, name text not null, key text not null,
  archived_at timestamptz, created_at timestamptz not null default now());
create table public.spike_project_members (
  id uuid primary key, org_id uuid not null, project_id uuid not null, membership_id uuid not null,
  role text not null default 'member');
create table public.spike_project_people ( -- as department_people: a copy of each member's membership
  id uuid primary key, org_id uuid not null, project_id uuid not null, membership_id uuid not null,
  user_id uuid not null, role text not null, status text not null, full_name text not null, email text not null);
create table public.spike_project_statuses (
  id uuid primary key, org_id uuid not null, project_id uuid not null, name text not null, position float8 not null);
create table public.spike_tasks (
  id uuid primary key, org_id uuid not null, project_id uuid not null, number int not null, title text not null,
  status_id uuid not null, priority text not null, due_date date, assignee_membership_id uuid,
  position float8 not null, created_at timestamptz not null default now());
create table public.spike_task_updates (
  id uuid primary key, org_id uuid not null, project_id uuid not null, task_id uuid not null, data text not null);
create table public.spike_comments (
  id uuid primary key, org_id uuid not null, project_id uuid not null, task_id uuid not null,
  author_membership_id uuid, body text not null, created_at timestamptz not null default now());
create table public.spike_task_events (
  id uuid primary key, org_id uuid not null, project_id uuid not null, task_id uuid not null,
  actor_membership_id uuid, field text not null, old_value text, new_value text,
  at timestamptz not null default now(), synced boolean not null default true);
do $$ declare t text; begin
  foreach t in array array['projects','project_members','project_people','project_statuses','tasks','task_updates','comments','task_events'] loop
    execute format('alter table public.spike_%s enable row level security', t);
    execute format('revoke all on public.spike_%s from anon, authenticated', t);
    execute format('grant select on public.spike_%s to powersync_role', t);
    execute format('alter publication powersync add table public.spike_%s', t);
  end loop;
end $$;
