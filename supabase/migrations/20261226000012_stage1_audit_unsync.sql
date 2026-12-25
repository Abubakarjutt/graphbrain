-- Audit events from before 20261226000010 can hold memberships.deactivated_at,
-- which stays on the server. The log is append-only, so they stop syncing instead
-- of being edited. Admins can still read them in the database.
update public.audit_events set synced = false
where synced and (before ? 'deactivated_at' or after ? 'deactivated_at');
