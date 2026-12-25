-- Spike only. Applied directly to the LOCAL database, never a migration.
create table if not exists public.spike_items (
  id uuid primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  body text not null
);
alter table public.spike_items enable row level security;
grant select, insert, update, delete on public.spike_items to authenticated;
drop policy if exists "owner" on public.spike_items;
create policy "owner" on public.spike_items for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

-- Migration 20261226000009 may have made the role (without a password) and the publication first.
do $$ begin
  if not exists (select from pg_roles where rolname = 'powersync_role') then
    create role powersync_role with replication bypassrls login;
  end if;
  alter role powersync_role password 'powersync_local';
  if not exists (select from pg_publication where pubname = 'powersync') then
    create publication powersync;
  end if;
  if not exists (select from pg_publication_tables where pubname = 'powersync' and tablename = 'spike_items') then
    alter publication powersync add table public.spike_items;
  end if;
end $$;
grant usage on schema public to powersync_role;
grant select on public.spike_items to powersync_role;

-- Yjs updates, base64, append-only: authenticated may read and insert, never update or delete.
create table if not exists public.spike_updates (
  id uuid primary key,
  doc_id uuid not null,
  owner_id uuid not null references auth.users (id) on delete cascade,
  data text not null
);
alter table public.spike_updates enable row level security;
revoke all on public.spike_updates from anon, authenticated;
grant select, insert on public.spike_updates to authenticated;
drop policy if exists "owner reads" on public.spike_updates;
create policy "owner reads" on public.spike_updates for select to authenticated
  using (owner_id = (select auth.uid()));
drop policy if exists "owner appends" on public.spike_updates;
create policy "owner appends" on public.spike_updates for insert to authenticated
  with check (owner_id = (select auth.uid()));
grant select on public.spike_updates to powersync_role;
do $$ begin
  if not exists (select from pg_publication_tables where pubname = 'powersync' and tablename = 'spike_updates') then
    alter publication powersync add table public.spike_updates;
  end if;
end $$;
