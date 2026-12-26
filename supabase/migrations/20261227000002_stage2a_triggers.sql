-- Stage 2a rules and derived data (spec sections 5, 9 and 10).
--
-- A broken rule raises P0001 with the message `invalid`, as in 20261226000002.
-- Permissions are not checked here: that is for the write API and row-level security.
--
-- All functions are SECURITY DEFINER, because they read and write rows the caller may
-- not see. They live in `private`, which the API does not expose. Those that depend on
-- other rows take the company lock first (lock_org), which the write API already holds.

-- Helpers -----------------------------------------------------------------------

-- The membership of the signed-in user, or null when the server itself is at work.
create function private.actor_membership(org uuid) returns uuid
language sql stable security definer set search_path = ''
as $$ select id from public.memberships where org_id = org and user_id = auth.uid() $$;

-- Whether this person can see the project: canSeeProject in packages/domain, for
-- active people only.
create function private.sees_project(membership uuid, project uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select from public.memberships m
    join public.projects p on p.org_id = m.org_id
    where m.id = membership and p.id = project and m.status = 'active'
      and (m.role = 'admin' or exists (
        select from public.project_members pm
        where pm.project_id = p.id and pm.membership_id = m.id
      ))
  )
$$;

-- Tells each of these people once: never the person who made the change, and nobody
-- who cannot see the project.
create function private.notify(
  kind text, people uuid[], org uuid, project uuid, task uuid default null, comment uuid default null
) returns void
language sql security definer set search_path = ''
as $$
  insert into public.notifications
    (org_id, user_id, type, project_id, task_id, comment_id, actor_membership_id)
  select org, m.user_id, kind, project, task, comment, private.actor_membership(org)
  from public.memberships m
  where m.org_id = org and m.id = any (people)
    and m.user_id is distinct from auth.uid()
    and private.sees_project(m.id, project)
$$;

-- The people in `mentions` who were not in `before`. Anything else in it is ignored.
create function private.newly_mentioned(org uuid, before jsonb, mentions jsonb) returns uuid[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(id), '{}') from public.memberships
  where org_id = org and mentions ? id::text and not before ? id::text
$$;

create function private.add_task_event(
  org uuid, project uuid, task uuid, field text, old_value text, new_value text
) returns void
language sql security definer set search_path = ''
as $$
  insert into public.task_events
    (org_id, project_id, task_id, actor_membership_id, field, old_value, new_value)
  values (org, project, task, private.actor_membership(org), field, old_value, new_value)
$$;

-- Takes a person off their unfinished tasks, in one project or in all of them, and
-- tells the managers. Tasks in the bin too, or restoring one would give it back.
create function private.unassign_tasks(org uuid, person uuid, project uuid default null)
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
        'unassigned',
        array(
          select membership_id from public.project_members
          where project_id = t.project_id and role = 'manager'
        ),
        org, t.project_id, t.id
      );
    end if;
  end loop;
end $$;

-- What never changes ---------------------------------------------------------------

do $$
declare
  fixed constant jsonb := '{
    "projects": ["created_by_membership_id"],
    "project_members": ["project_id", "membership_id"],
    "project_statuses": ["project_id"],
    "project_labels": ["project_id"],
    "tasks": ["project_id", "number", "created_by_membership_id"],
    "task_labels": ["project_id", "task_id", "label_id"],
    "task_updates": ["project_id", "task_id", "author_membership_id", "data"],
    "comments": ["project_id", "task_id", "author_membership_id"],
    "attachments": ["project_id", "task_id", "uploader_membership_id", "path"],
    "notifications": ["user_id", "type", "project_id", "task_id", "comment_id", "actor_membership_id"]
  }';
  t text;
  condition text;
begin
  for t in select jsonb_object_keys(fixed) loop
    select string_agg(format('new.%1$I is distinct from old.%1$I', c), ' or ') into condition
    from jsonb_array_elements_text('["id", "org_id"]' || (fixed -> t)) c;
    execute format(
      'create trigger keep_owner before update on public.%I
         for each row when (%s) execute function public.refuse_change()',
      t, condition
    );
    -- A new task takes the next number of its project. That is no change of the project.
    execute format(
      'create trigger touch_updated_at before update on public.%I
         for each row %s execute function public.touch_updated_at()',
      t, case when t = 'projects' then 'when (new.next_number = old.next_number)' else '' end
    );
  end loop;
end $$;

-- As the audit log: `synced` only says whether devices still receive the event.
create trigger append_only before update on public.task_events
  for each row when (to_jsonb(new) - 'synced' is distinct from to_jsonb(old) - 'synced')
  execute function public.refuse_change();

-- Projects -------------------------------------------------------------------------

-- A project made offline cannot know that its key is taken, so it gets another one.
create function private.set_project_key() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  wanted text := new.key;
  n integer := 1;
begin
  if tg_op = 'UPDATE' and new.key = old.key then
    return new;
  end if;
  perform public.lock_org(new.org_id);
  while exists (
    select from public.projects where org_id = new.org_id and key = new.key and id <> new.id
  ) loop
    n := n + 1;
    -- Keys have at most 6 characters.
    new.key := left(wanted, 6 - length(n::text)) || n;
  end loop;
  return new;
end $$;
create trigger set_key before insert or update of key on public.projects
  for each row execute function private.set_project_key();

-- Tasks first: they hold on to their statuses, which would otherwise stop the delete.
create function private.delete_project_tasks() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.tasks where org_id = old.org_id and project_id = old.id;
  return old;
end $$;
create trigger delete_tasks before delete on public.projects
  for each row execute function private.delete_project_tasks();

-- Tasks ----------------------------------------------------------------------------

create function private.prepare_task() returns trigger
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
  return new;
end $$;
create trigger prepare before insert or update on public.tasks
  for each row execute function private.prepare_task();

create function private.recheck_completed() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.lock_org(new.org_id);
  -- prepare_task works out the value.
  update public.tasks set completed_at = null
  where status_id = new.id
    and (completed_at is not null) is distinct from (new.category = 'finished');
  return null;
end $$;
create trigger recheck_completed after update of category on public.project_statuses
  for each row when (new.category <> old.category)
  execute function private.recheck_completed();

-- Subtasks go to the bin and come back with their parent. One that was already there
-- stays when the parent comes back.
create function private.bin_subtasks() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.tasks set deleted_at = new.deleted_at
  where org_id = new.org_id and project_id = new.project_id and parent_id = new.id
    and deleted_at is not distinct from old.deleted_at;
  return null;
end $$;
create trigger bin_subtasks after update of deleted_at on public.tasks
  for each row when (new.deleted_at is distinct from old.deleted_at)
  execute function private.bin_subtasks();

-- History --------------------------------------------------------------------------

create function private.record_task_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  c record;
begin
  for c in
    select * from (values
      ('title', old.title, new.title),
      ('priority', old.priority, new.priority),
      ('due_date', old.due_date::text, new.due_date::text),
      ('deleted', (old.deleted_at is not null)::text, (new.deleted_at is not null)::text)
    ) v (field, was, becomes)
    where was is distinct from becomes
  loop
    perform private.add_task_event(
      new.org_id, new.project_id, new.id, c.field, c.was, c.becomes
    );
  end loop;
  -- Compared by id, because two can have the same name.
  if new.status_id <> old.status_id then
    perform private.add_task_event(
      new.org_id, new.project_id, new.id, 'status',
      (select name from public.project_statuses where id = old.status_id),
      (select name from public.project_statuses where id = new.status_id)
    );
  end if;
  if new.assignee_membership_id is distinct from old.assignee_membership_id then
    perform private.add_task_event(
      new.org_id, new.project_id, new.id, 'assignee',
      (select full_name from public.memberships where id = old.assignee_membership_id),
      (select full_name from public.memberships where id = new.assignee_membership_id)
    );
  end if;
  return null;
end $$;
create trigger record_change after update on public.tasks
  for each row execute function private.record_task_change();

create function private.record_task_label() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  link public.task_labels := case when tg_op = 'INSERT' then new else old end;
  label text;
begin
  select l.name into label
  from public.project_labels l join public.tasks t on t.id = link.task_id
  where l.id = link.label_id;
  -- Nothing to record when the link goes because its task or label is deleted.
  if found then
    perform private.add_task_event(
      link.org_id, link.project_id, link.task_id, 'labels',
      case when tg_op = 'DELETE' then label end, case when tg_op = 'INSERT' then label end
    );
  end if;
  return null;
end $$;
create trigger record_change after insert or delete on public.task_labels
  for each row execute function private.record_task_label();

-- Typing makes many updates, so one event per person per hour. The server only merges
-- what people wrote, and that is no edit.
create function private.record_description() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := private.actor_membership(new.org_id);
begin
  if actor is not null and not exists (
    select from public.task_events
    where org_id = new.org_id and project_id = new.project_id and task_id = new.task_id
      and field = 'description' and actor_membership_id = actor
      and at > now() - interval '1 hour'
  ) then
    perform private.add_task_event(
      new.org_id, new.project_id, new.task_id, 'description', null, null
    );
  end if;
  return null;
end $$;
create trigger record_change after insert on public.task_updates
  for each row execute function private.record_description();

-- Notifications ----------------------------------------------------------------------

create function private.notify_about_task() returns trigger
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
  end if;
  if new.description_mentions <> known then
    perform private.notify(
      'mention', private.newly_mentioned(new.org_id, known, new.description_mentions),
      new.org_id, new.project_id, new.id
    );
  end if;
  return null;
end $$;
create trigger notify after insert or update on public.tasks
  for each row execute function private.notify_about_task();

create function private.notify_about_comment() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  mentioned uuid[] := private.newly_mentioned(
    new.org_id, case when tg_op = 'UPDATE' then old.mentions else '[]' end, new.mentions
  );
begin
  perform private.notify(
    'mention', mentioned, new.org_id, new.project_id, new.task_id, new.id
  );
  if tg_op = 'INSERT' then
    perform private.notify(
      'comment',
      array(
        select p.id from (
          select unnest(array[t.assignee_membership_id, t.created_by_membership_id]) as id
          from public.tasks t where t.id = new.task_id
          union
          select c.author_membership_id from public.comments c
          where c.org_id = new.org_id and c.project_id = new.project_id
            and c.task_id = new.task_id and c.deleted_at is null
        ) p
        where p.id <> all (mentioned)
      ),
      new.org_id, new.project_id, new.task_id, new.id
    );
  end if;
  return null;
end $$;
create trigger notify after insert or update of mentions on public.comments
  for each row execute function private.notify_about_comment();

-- People -----------------------------------------------------------------------------

create function private.project_member_changed() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform private.notify('added', array[new.membership_id], new.org_id, new.project_id);
  else
    perform private.unassign_tasks(old.org_id, old.membership_id, old.project_id);
  end if;
  return null;
end $$;
create trigger member_changed after insert or delete on public.project_members
  for each row execute function private.project_member_changed();

-- Somebody was deactivated or lost the project manager permission, which admins have
-- without the switch.
create function private.project_access_lost() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  project uuid;
begin
  perform public.lock_org(new.org_id);
  if new.status <> 'active' and old.status = 'active' then
    perform private.unassign_tasks(new.org_id, new.id);
  end if;
  if (old.role = 'admin' or old.can_manage_projects)
    and not (new.status = 'active' and (new.role = 'admin' or new.can_manage_projects))
  then
    for project in
      select pm.project_id from public.project_members pm
      where pm.org_id = new.org_id and pm.membership_id = new.id and pm.role = 'manager'
        and not exists (
          select from public.project_members other
          join public.memberships m on m.id = other.membership_id
          where other.project_id = pm.project_id and other.role = 'manager'
            and m.status = 'active' and (m.role = 'admin' or m.can_manage_projects)
        )
    loop
      perform private.notify(
        'no_manager',
        array(select id from public.memberships where org_id = new.org_id and role = 'admin'),
        new.org_id, project
      );
    end loop;
  end if;
  return null;
end $$;
create trigger project_access_lost
  after update of status, role, can_manage_projects on public.memberships
  for each row when (
    old.status = 'active'
    and (new.status, new.role, new.can_manage_projects)
      is distinct from (old.status, old.role, old.can_manage_projects)
  )
  execute function private.project_access_lost();

-- Copies of memberships, by the two rules of 20261226000013: whoever changes a link
-- locks the membership first, and a change of a membership only updates copies.

create trigger lock_member before insert or update or delete on public.project_members
  for each row execute function public.lock_department_member();

create function private.copy_project_member() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.project_people (
    id, project_id, membership_id, org_id, user_id, role, status, title, manager_membership_id,
    full_name, email, avatar_path, timezone, can_manage_projects, created_at, updated_at
  )
  select new.id, new.project_id, m.id, m.org_id, m.user_id, m.role, m.status, m.title,
    m.manager_membership_id, m.full_name, m.email, m.avatar_path, m.timezone,
    m.can_manage_projects, m.created_at, m.updated_at
  from public.memberships m where m.org_id = new.org_id and m.id = new.membership_id;
  return null;
end $$;
-- Only on insert: the project and the person of a link never change.
create trigger copy_people after insert on public.project_members
  for each row execute function private.copy_project_member();

create function private.copy_membership_to_projects() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.project_people set
    role = new.role, status = new.status, title = new.title,
    manager_membership_id = new.manager_membership_id, full_name = new.full_name,
    email = new.email, avatar_path = new.avatar_path, timezone = new.timezone,
    can_manage_projects = new.can_manage_projects,
    created_at = new.created_at, updated_at = new.updated_at
  where membership_id = new.id;
  return null;
end $$;
create trigger copy_project_people after update on public.memberships
  for each row execute function private.copy_membership_to_projects();

-- The two functions of 20261226000013, with can_manage_projects.
create or replace function public.copy_department_member() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.department_people (
    id, department_id, membership_id, org_id, user_id, role, status, title,
    manager_membership_id, full_name, email, avatar_path, timezone, can_manage_projects,
    created_at, updated_at
  )
  select new.id, new.department_id, m.id, m.org_id, m.user_id, m.role, m.status, m.title,
    m.manager_membership_id, m.full_name, m.email, m.avatar_path, m.timezone,
    m.can_manage_projects, m.created_at, m.updated_at
  from public.memberships m where m.org_id = new.org_id and m.id = new.membership_id
  on conflict (id) do update set
    department_id = excluded.department_id, membership_id = excluded.membership_id,
    org_id = excluded.org_id, user_id = excluded.user_id, role = excluded.role,
    status = excluded.status, title = excluded.title,
    manager_membership_id = excluded.manager_membership_id, full_name = excluded.full_name,
    email = excluded.email, avatar_path = excluded.avatar_path, timezone = excluded.timezone,
    can_manage_projects = excluded.can_manage_projects,
    created_at = excluded.created_at, updated_at = excluded.updated_at;
  return null;
end $$;

create or replace function public.copy_membership_to_departments() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.department_people set
    role = new.role, status = new.status, title = new.title,
    manager_membership_id = new.manager_membership_id, full_name = new.full_name,
    email = new.email, avatar_path = new.avatar_path, timezone = new.timezone,
    can_manage_projects = new.can_manage_projects,
    created_at = new.created_at, updated_at = new.updated_at
  where membership_id = new.id;
  return null;
end $$;

-- Audit log --------------------------------------------------------------------------

-- projects.next_number stays on the server, and changes with every new task.
create or replace function public.write_audit_event() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  hidden constant text[] := array['token_hash', 'deactivated_at', 'next_number'];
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
create trigger write_audit_event after insert or update or delete on public.projects
  for each row execute function public.write_audit_event();
create trigger write_audit_event after insert or update or delete on public.project_members
  for each row execute function public.write_audit_event();

-- Nobody calls these. Everything in `private` that people may run was granted before.
revoke execute on function
  private.actor_membership(uuid), private.sees_project(uuid, uuid),
  private.notify(text, uuid[], uuid, uuid, uuid, uuid),
  private.newly_mentioned(uuid, jsonb, jsonb),
  private.add_task_event(uuid, uuid, uuid, text, text, text),
  private.unassign_tasks(uuid, uuid, uuid),
  private.set_project_key(), private.delete_project_tasks(), private.prepare_task(),
  private.recheck_completed(), private.bin_subtasks(), private.record_task_change(),
  private.record_task_label(), private.record_description(), private.notify_about_task(),
  private.notify_about_comment(), private.project_member_changed(),
  private.project_access_lost(), private.copy_project_member(),
  private.copy_membership_to_projects()
from public, anon, authenticated;
