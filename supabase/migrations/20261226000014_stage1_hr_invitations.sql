-- HR may invite people, so they see their company's invitations as admins do. The
-- column grants stay as they are: nobody reads token_hash. The audit log stays with
-- admins. The `invitations` stream in infra/powersync/sync-streams.yaml says the same.
alter policy invitations_select on public.invitations
  using (org_id in (select private.my_org_ids(array['admin', 'hr'])));
