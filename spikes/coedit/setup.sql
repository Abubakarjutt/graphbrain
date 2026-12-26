-- Test stack only. Removed again by stack.sh. A company stands in for a project.
create table public.spike_updates (
  id uuid primary key,
  org_id uuid not null references public.orgs (id) on delete cascade,
  task_id uuid not null,
  author uuid not null,
  data text not null,
  created_at timestamptz not null default now()
);
alter table public.spike_updates enable row level security;
revoke all on public.spike_updates from anon, authenticated;
grant select, insert on public.spike_updates to authenticated; -- append-only
create policy "members read" on public.spike_updates for select to authenticated using (
  exists (select from public.memberships m
    where m.org_id = spike_updates.org_id and m.user_id = (select auth.uid()) and m.status = 'active'));
create policy "members append" on public.spike_updates for insert to authenticated with check (
  author = (select auth.uid()) and exists (select from public.memberships m
    where m.org_id = spike_updates.org_id and m.user_id = (select auth.uid()) and m.status = 'active'));
grant select on public.spike_updates to powersync_role;
alter publication powersync add table public.spike_updates;

-- Task 1b: what the server keeps and never syncs.
create table public.spike_history (
  task_id uuid primary key,
  data text not null,
  device_row uuid not null -- the compacted row that devices got
);
alter table public.spike_history enable row level security;
revoke all on public.spike_history from anon, authenticated;
