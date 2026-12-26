-- memberships.deactivated_at stays on the server, and admins receive audit events
-- on their devices, so it is left out of them like token_hash. Nothing is lost: it
-- only changes together with the status, and `at` has the time.
create or replace function public.write_audit_event() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  hidden constant text[] := array['token_hash', 'deactivated_at'];
  old_row jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) - hidden end;
  new_row jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) - hidden end;
  any_row jsonb := coalesce(new_row, old_row);
begin
  if tg_op = 'UPDATE' and old_row - 'updated_at' = new_row - 'updated_at' then
    return null; -- nothing changed
  end if;
  insert into public.audit_events (org_id, actor_id, action, entity, entity_id, before, after)
  values (
    -- A company's own row has no org_id column: its id is the company.
    coalesce(any_row ->> 'org_id', any_row ->> 'id')::uuid,
    auth.uid(), lower(tg_op), tg_table_name, (any_row ->> 'id')::uuid, old_row, new_row
  );
  return null;
end $$;
