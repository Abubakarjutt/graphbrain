-- memberships.deactivated_at and audit_events.synced stay on the server, but the grants
-- on the whole tables in 20261226000004 let colleagues read them through the Supabase
-- API. As with invitations: every other column, so `select *` is refused, and a column
-- added later stays closed until it is granted.
--
-- A revoke on the table also takes column grants of the same privilege away. The update
-- grants stay.
revoke select on public.memberships, public.audit_events from authenticated;
grant select (
  id, org_id, user_id, role, status, title, manager_membership_id, full_name, email,
  avatar_path, timezone, created_at, updated_at
) on public.memberships to authenticated;
grant select (
  id, org_id, actor_id, action, entity, entity_id, before, after, at, created_at, updated_at
) on public.audit_events to authenticated;
