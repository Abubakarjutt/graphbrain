-- Who sent an invitation. Bringing back a deactivated member needs it: only
-- somebody who may deactivate their former role may do that (HR cannot revive an
-- admin). Null for older rows, which therefore cannot reactivate anyone.
--
-- No grant for `authenticated`: clients do not read it.
alter table public.invitations
  add column invited_by_membership_id uuid,
  add foreign key (org_id, invited_by_membership_id) references public.memberships (org_id, id);
create index on public.invitations (org_id, invited_by_membership_id);
