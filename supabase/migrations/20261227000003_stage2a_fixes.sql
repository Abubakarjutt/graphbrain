-- Closes gaps in 20261227000001 and 20261227000002.

-- The managers who can act in a project: active, and with the permission, which admins
-- have without the switch.
create function private.project_managers(project uuid) returns uuid[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(m.id), '{}')
  from public.project_members pm
  join public.memberships m on m.org_id = pm.org_id and m.id = pm.membership_id
  where pm.project_id = project and pm.role = 'manager'
    and m.status = 'active' and (m.role = 'admin' or m.can_manage_projects)
$$;

-- Whether this person is on the project and still active. Unlike sees_project, an admin
-- who is not on it does not count: a task is only given to people on the project.
create function private.is_on_project(membership uuid, project uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select from public.project_members pm
    join public.memberships m on m.org_id = pm.org_id and m.id = pm.membership_id
    where pm.project_id = project and m.id = membership and m.status = 'active'
  )
$$;

revoke execute on function
  private.project_managers(uuid), private.is_on_project(uuid, uuid)
from public, anon, authenticated;

-- Tells only the managers above.
create or replace function private.unassign_tasks(org uuid, person uuid, project uuid default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t record;
begin
  perform public.lock_org(org);
  for t in
    update public.tasks set assignee_membership_id = null
    where org_id = org and assignee_membership_id = person and completed_at is null
      and (project is null or project_id = project)
    returning id, project_id, deleted_at
  loop
    if t.deleted_at is null then
      perform private.notify(
        'unassigned', private.project_managers(t.project_id), org, t.project_id, t.id
      );
    end if;
  end loop;
end $$;

-- Two new rules: no live subtask under a parent in the bin, and a task that is reopened
-- lets go of somebody who left while it was finished.
create or replace function private.prepare_task() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  finished boolean;
begin
  perform public.lock_org(new.org_id);

  if new.parent_id is not null
    and (tg_op = 'INSERT' or new.parent_id is distinct from old.parent_id)
    and exists (
      select from public.tasks t
      where t.org_id = new.org_id and t.project_id = new.project_id
        -- The parent is a subtask itself, or this task has subtasks.
        and ((t.id = new.parent_id and t.parent_id is not null) or t.parent_id = new.id)
    )
  then
    raise exception 'invalid';
  end if;

  -- When a parent is restored, it is live before its subtasks follow (bin_subtasks).
  if new.parent_id is not null and new.deleted_at is null
    and (
      tg_op = 'INSERT' or new.parent_id is distinct from old.parent_id
      or old.deleted_at is not null
    )
    and exists (
      select from public.tasks t
      where t.org_id = new.org_id and t.project_id = new.project_id
        and t.id = new.parent_id and t.deleted_at is not null
    )
  then
    raise exception 'invalid';
  end if;

  if tg_op = 'INSERT' then
    update public.projects set next_number = next_number + 1
    where org_id = new.org_id and id = new.project_id
    returning next_number - 1 into new.number;
    if not found then
      raise exception 'task has no project' using errcode = 'foreign_key_violation';
    end if;
  elsif new.deleted_at is not null and old.deleted_at is not null then
    -- Restoring finds the subtasks that went with their parent by this moment.
    new.deleted_at := old.deleted_at;
  end if;

  -- No row for a status of another project: the foreign key refuses that afterwards.
  select category = 'finished' into finished
  from public.project_statuses where id = new.status_id;
  new.completed_at := case
    when finished is not true then null
    when tg_op = 'UPDATE' then coalesce(old.completed_at, now())
    else now()
  end;

  -- notify_about_task tells the managers.
  if tg_op = 'UPDATE' and old.completed_at is not null and new.completed_at is null
    and new.assignee_membership_id = old.assignee_membership_id
    and not private.is_on_project(new.assignee_membership_id, new.project_id)
  then
    new.assignee_membership_id := null;
  end if;
  return new;
end $$;

create or replace function private.notify_about_task() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  given uuid; -- who has just been given the task
  known jsonb := '[]';
begin
  if tg_op = 'INSERT' or new.assignee_membership_id is distinct from old.assignee_membership_id then
    given := new.assignee_membership_id;
    perform private.notify('assigned', array[given], new.org_id, new.project_id, new.id);
  end if;
  if tg_op = 'UPDATE' then
    known := old.description_mentions;
    if new.status_id <> old.status_id then
      perform private.notify(
        'status',
        array_remove(array[new.assignee_membership_id, new.created_by_membership_id], given),
        new.org_id, new.project_id, new.id
      );
    end if;
    -- Reopened after the assignee had left (prepare_task).
    if old.completed_at is not null and new.completed_at is null and new.deleted_at is null
      and old.assignee_membership_id is not null and new.assignee_membership_id is null
      and not private.is_on_project(old.assignee_membership_id, new.project_id)
    then
      perform private.notify(
        'unassigned', private.project_managers(new.project_id),
        new.org_id, new.project_id, new.id
      );
    end if;
  end if;
  if new.description_mentions <> known then
    perform private.notify(
      'mention', private.newly_mentioned(new.org_id, known, new.description_mentions),
      new.org_id, new.project_id, new.id
    );
  end if;
  return null;
end $$;

-- A file is stored under its own row, so nobody can point a row at another file.
alter table public.attachments
  drop constraint attachments_path_check,
  add constraint attachments_path_check check (
    path = org_id::text || '/' || project_id::text || '/' || task_id::text || '/' || id::text
  );

-- One update holds at most 256 KiB, which is 349,528 characters of base64. The server
-- merges many updates into one row, which can be larger, and it works without a
-- signed-in user. A limit for those would stop a long description from being merged.
create function private.check_update_size() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is not null then
    raise exception 'invalid';
  end if;
  return new;
end $$;
revoke execute on function private.check_update_size() from public, anon, authenticated;
create trigger check_size before insert on public.task_updates
  for each row when (octet_length(new.data) > 349528)
  execute function private.check_update_size();

-- Room for 1,000 ids of 40 characters each, with quotes, comma and space.
alter table public.comments
  add constraint comments_mentions_size check (octet_length(mentions::text) <= 40000);
alter table public.tasks
  add constraint tasks_description_mentions_size
    check (octet_length(description_mentions::text) <= 40000);
