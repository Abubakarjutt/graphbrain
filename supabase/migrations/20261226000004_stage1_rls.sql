-- Who may read and write the stage 1 tables
-- (docs/superpowers/specs/2026-12-25-stage-1-foundation-design.md, sections 5-7).
--
-- The write API applies client changes as role `authenticated`, so the column
-- grants below are the full list of what a client can change. Everything else
-- goes through the server's own role: creating a company, invitations, roles,
-- deactivation, applied_transactions and adding write_rejections.
--
-- department_closure and applied_transactions stay closed: no grants, no policies.

-- Policy helpers --------------------------------------------------------------

-- They are SECURITY DEFINER because a policy on memberships that queried
-- memberships itself would recurse. They only ever answer for auth.uid().
--
-- Policies run them with the caller's EXECUTE right but do not look up the
-- schema, so without USAGE on the schema nobody can call them directly.
create schema private;

-- Companies where the user is active, optionally only with one of these roles.
create function private.my_org_ids(roles text[] default null) returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select m.org_id from public.memberships m
  where m.user_id = auth.uid() and m.status = 'active'
    and (roles is null or m.role = any (roles))
$$;

-- Departments the user belongs to, in companies where they are active.
create function private.my_department_ids() returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select dm.department_id
  from public.memberships m
  join public.department_members dm on dm.org_id = m.org_id and dm.membership_id = m.id
  where m.user_id = auth.uid() and m.status = 'active'
$$;

-- Memberships that share a department with the user.
create function private.my_department_membership_ids() returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select dm.membership_id from public.department_members dm
  where dm.department_id in (select private.my_department_ids())
$$;

revoke execute on all functions in schema private from public;
grant execute on all functions in schema private to authenticated;

-- Privileges ------------------------------------------------------------------

grant select on
  public.orgs, public.profiles, public.memberships, public.departments,
  public.department_members, public.audit_events, public.write_rejections
to authenticated;
-- All but token_hash, so `select *` is refused.
grant select (
  id, org_id, email, role, department_id, expires_at, accepted_at, revoked_at,
  created_at, updated_at
) on public.invitations to authenticated;

grant update (name, timezone, currency) on public.orgs to authenticated;
grant update (full_name, avatar_path, timezone) on public.profiles to authenticated;
grant update (title, manager_membership_id) on public.memberships to authenticated;
-- Departments are archived, not deleted.
grant insert (id, org_id, name, parent_id, lead_membership_id),
  update (name, parent_id, lead_membership_id, archived_at)
  on public.departments to authenticated;
grant insert (id, org_id, department_id, membership_id),
  update (department_id, membership_id),
  delete
  on public.department_members to authenticated;
grant update (dismissed_at) on public.write_rejections to authenticated;

-- Policies --------------------------------------------------------------------

-- The helpers sit in uncorrelated subqueries, so each runs once per statement
-- and not once per row.

create policy orgs_select on public.orgs for select to authenticated
  using (id in (select private.my_org_ids()));
create policy orgs_update on public.orgs for update to authenticated
  using (id in (select private.my_org_ids(array['admin'])));

create policy profiles_select on public.profiles for select to authenticated
  using (id = (select auth.uid()));
create policy profiles_update on public.profiles for update to authenticated
  using (id = (select auth.uid()));

-- Guests see people through a shared department only.
create policy memberships_select on public.memberships for select to authenticated
  using (
    org_id in (select private.my_org_ids(array['admin', 'hr', 'finance', 'member']))
    or (user_id = (select auth.uid()) and status = 'active')
    or id in (select private.my_department_membership_ids())
  );
create policy memberships_update on public.memberships for update to authenticated
  using (org_id in (select private.my_org_ids(array['admin', 'hr'])));

create policy departments_select on public.departments for select to authenticated
  using (
    org_id in (select private.my_org_ids(array['admin', 'hr', 'finance', 'member']))
    or id in (select private.my_department_ids())
  );
create policy departments_insert on public.departments for insert to authenticated
  with check (org_id in (select private.my_org_ids(array['admin', 'hr'])));
create policy departments_update on public.departments for update to authenticated
  using (org_id in (select private.my_org_ids(array['admin', 'hr'])));

create policy department_members_select on public.department_members for select to authenticated
  using (
    org_id in (select private.my_org_ids(array['admin', 'hr', 'finance', 'member']))
    or department_id in (select private.my_department_ids())
  );
create policy department_members_insert on public.department_members for insert to authenticated
  with check (org_id in (select private.my_org_ids(array['admin', 'hr'])));
create policy department_members_update on public.department_members for update to authenticated
  using (org_id in (select private.my_org_ids(array['admin', 'hr'])));
create policy department_members_delete on public.department_members for delete to authenticated
  using (org_id in (select private.my_org_ids(array['admin', 'hr'])));

create policy invitations_select on public.invitations for select to authenticated
  using (org_id in (select private.my_org_ids(array['admin'])));

create policy audit_events_select on public.audit_events for select to authenticated
  using (org_id in (select private.my_org_ids(array['admin'])));

-- Also after deactivation: it is the author's own change, and the app has to
-- show that it was refused.
create policy write_rejections_select on public.write_rejections for select to authenticated
  using (user_id = (select auth.uid()));
create policy write_rejections_update on public.write_rejections for update to authenticated
  using (user_id = (select auth.uid()));

-- Missing from 20261226000003: a rejection keeps its id, author and company too.
create trigger keep_owner before update on public.write_rejections
  for each row when (
    new.id <> old.id or new.user_id <> old.user_id or new.org_id is distinct from old.org_id
  )
  execute function public.refuse_change();
