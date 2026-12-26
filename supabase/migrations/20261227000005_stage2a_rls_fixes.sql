-- Closes gaps in 20261227000004.

-- Whether this person may be the manager of a project. As the write API, which also checks
-- that they are active.
create function private.can_be_manager(membership uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select from public.memberships m
    where m.id = membership and private.may_manage_projects(m.role, m.can_manage_projects)
  )
$$;
revoke execute on function private.can_be_manager(uuid) from public, anon;
grant execute on function private.can_be_manager(uuid) to authenticated;

-- A manager who loses the permission keeps the role, which then counts for nothing. Nobody
-- can write it for such a person again.
alter policy project_members_insert on public.project_members
  with check (
    project_id in (select private.my_managed_project_ids(only_open => true))
    and (role = 'member' or private.can_be_manager(membership_id))
  );
alter policy project_members_update on public.project_members
  with check (
    project_id in (select private.my_managed_project_ids(only_open => true))
    and (role = 'member' or private.can_be_manager(membership_id))
  );

-- A deleted comment has no text and does not come back, for the server neither.
alter table public.comments
  add constraint comments_deleted_empty check (deleted_at is null or body = '');
create trigger stay_deleted before update on public.comments
  for each row when (old.deleted_at is not null and new.deleted_at is null)
  execute function public.refuse_change();

-- The bin is emptied 30 days after deleted_at, so people do not choose that moment. Not
-- now(): a subtask deleted before its parent, in the same transaction, must differ from it.
create function private.stamp_deleted_task() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  -- Without a signed-in user the server itself is at work.
  if auth.uid() is not null and not exists (
    -- Goes along with its parent, so it keeps the same moment (bin_subtasks).
    select from public.tasks t where t.id = new.parent_id and t.deleted_at = new.deleted_at
  ) then
    new.deleted_at := clock_timestamp();
  end if;
  return new;
end $$;
revoke execute on function private.stamp_deleted_task() from public, anon, authenticated;
create trigger stamp_deleted before update on public.tasks
  for each row when (old.deleted_at is null and new.deleted_at is not null)
  execute function private.stamp_deleted_task();
