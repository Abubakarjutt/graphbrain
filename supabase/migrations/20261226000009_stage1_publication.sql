-- What the PowerSync service may read. Which rows and columns reach a device is
-- decided in infra/powersync/sync-streams.yaml.

-- The service connects as this role. It has no password here, so nobody can log
-- in with it until one is set by hand, once per database:
--   alter role powersync_role password '...';
-- It skips row-level security. It may only read, and only the tables below.
do $$ begin
  if not exists (select from pg_roles where rolname = 'powersync_role') then
    create role powersync_role with replication bypassrls login;
  end if;
end $$;

grant usage on schema public to powersync_role;
-- Whole tables, because the service copies them with `select *`. That includes
-- invitations.token_hash; the streams leave it out.
grant select on
  public.orgs, public.profiles, public.memberships, public.departments,
  public.department_members, public.invitations, public.audit_events,
  public.write_rejections
to powersync_role;

-- The service requires this name. A local database can already have it, from the
-- first proof (docs/superpowers/notes/stage-1-proofs.md).
do $$ begin
  if not exists (select from pg_publication where pubname = 'powersync') then
    create publication powersync;
  end if;
end $$;
alter publication powersync add table
  public.orgs, public.profiles, public.memberships, public.departments,
  public.department_members, public.invitations, public.audit_events,
  public.write_rejections;

-- The write API asks whether a row was deleted before (wasDeleted in
-- apps/server/src/write/apply.ts).
create index audit_events_deleted_idx on public.audit_events (org_id, entity, entity_id)
  where action = 'delete';
