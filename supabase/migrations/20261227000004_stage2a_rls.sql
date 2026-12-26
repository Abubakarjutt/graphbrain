-- Who may read and write the stage 2a tables
-- (docs/superpowers/specs/2026-12-26-stage-2a-projects-design.md, sections 4, 5 and 11).
--
-- As in 20261226000004: the write API applies client changes as `authenticated`, so the
-- column grants are the full list of what a client can change. The server's own role does
-- the rest: deleting a project, emptying the bin, history, notifications and compacting.
--
-- The policies repeat packages/domain/src/projects.ts. A policy cannot compare a row with
-- what it was, so only the write API refuses these:
--   - whoever made a task that is nobody's changes more than its text
--   - whoever made a task and has it lets go of it
--   - changing the settings of an archived project in another way than restoring it
-- It also checks what is no permission, such as an assignee who is not on the project or
-- the last manager.
--
-- BEFORE triggers run ahead of WITH CHECK. So an insert that is refused has already run
-- them, and one of their errors can come first. Everything they did is undone.

-- Policy helpers --------------------------------------------------------------

-- They answer for auth.uid() only, and only through active memberships. Those that return
-- a set belong in an uncorrelated subquery, so that they run once per statement. The others
-- run once per row that is written.

-- canCreateProject. On a project, being its manager counts only with this. A guest never
-- manages one, whatever the switch says.
create function private.may_manage_projects(role text, permission boolean) returns boolean
language sql immutable security definer set search_path = ''
as $$ select role = 'admin' or (role <> 'guest' and permission) $$;

create function private.my_membership_ids() returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select id from public.memberships where user_id = auth.uid() and status = 'active'
$$;

-- canSeeProject. One transaction creates a project and then its people, so until there are
-- any it belongs to whoever created it, if they may create projects.
create function private.my_project_ids(only_open boolean default false) returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select p.id
  from public.memberships m join public.projects p on p.org_id = m.org_id
  where m.user_id = auth.uid() and m.status = 'active'
    and (not only_open or p.archived_at is null)
    and (
      m.role = 'admin'
      or exists (
        select from public.project_members pm
        where pm.project_id = p.id and pm.membership_id = m.id
      )
      or (
        p.created_by_membership_id = m.id
        and private.may_manage_projects(m.role, m.can_manage_projects)
        and not exists (select from public.project_members pm where pm.project_id = p.id)
      )
    )
$$;

-- canManageProject.
create function private.my_managed_project_ids(only_open boolean default false) returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select p.id
  from public.memberships m join public.projects p on p.org_id = m.org_id
  where m.user_id = auth.uid() and m.status = 'active'
    and (not only_open or p.archived_at is null)
    and (
      m.role = 'admin'
      or (private.may_manage_projects(m.role, m.can_manage_projects) and (
        exists (
          select from public.project_members pm
          where pm.project_id = p.id and pm.membership_id = m.id and pm.role = 'manager'
        )
        or (
          p.created_by_membership_id = m.id
          and not exists (select from public.project_members pm where pm.project_id = p.id)
        )
      ))
    )
$$;

-- Everybody on a project of the user, also people who were deactivated.
create function private.my_project_membership_ids() returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select pm.membership_id from public.project_members pm
  where pm.project_id in (select private.my_project_ids())
$$;

-- Whether the task is assigned to the user, and not in the bin.
create function private.is_my_task(task uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select from public.tasks t
    where t.id = task and t.deleted_at is null
      and t.assignee_membership_id in (select private.my_membership_ids())
  )
$$;

-- What a member may edit: editAll of taskRights, or with `texts` editText.
create function private.can_edit_task(task uuid, texts boolean default false) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select from public.tasks t
    where t.id = task and t.deleted_at is null and (
      t.assignee_membership_id in (select private.my_membership_ids())
      or private.is_my_task(t.parent_id)
      or (
        texts and t.assignee_membership_id is null
        and t.created_by_membership_id in (select private.my_membership_ids())
      )
    )
  )
$$;

-- Whether somebody else added a comment, a file or a subtask that is still there.
create function private.touched_by_others(task uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select from public.tasks t
    where t.id = task and (
      exists (
        select from public.comments c
        where c.org_id = t.org_id and c.project_id = t.project_id and c.task_id = t.id
          and c.deleted_at is null
          and c.author_membership_id not in (select private.my_membership_ids())
      )
      or exists (
        select from public.attachments a
        where a.org_id = t.org_id and a.project_id = t.project_id and a.task_id = t.id
          and a.uploader_membership_id not in (select private.my_membership_ids())
      )
      or exists (
        select from public.tasks s
        where s.parent_id = t.id and s.deleted_at is null
          and s.created_by_membership_id not in (select private.my_membership_ids())
      )
    )
  )
$$;

revoke execute on function
  private.may_manage_projects(text, boolean),
  private.my_membership_ids(), private.my_project_ids(boolean),
  private.my_managed_project_ids(boolean), private.my_project_membership_ids(),
  private.is_my_task(uuid), private.can_edit_task(uuid, boolean),
  private.touched_by_others(uuid)
from public, anon;
grant execute on function
  private.may_manage_projects(text, boolean),
  private.my_membership_ids(), private.my_project_ids(boolean),
  private.my_managed_project_ids(boolean), private.my_project_membership_ids(),
  private.is_my_task(uuid), private.can_edit_task(uuid, boolean),
  private.touched_by_others(uuid)
to authenticated;

-- Guest managers in the triggers ------------------------------------------------

-- The functions of 20261227000003 and 20261227000002, which counted a guest with the
-- permission as a manager.
create or replace function private.project_managers(project uuid) returns uuid[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(m.id), '{}')
  from public.project_members pm
  join public.memberships m on m.org_id = pm.org_id and m.id = pm.membership_id
  where pm.project_id = project and pm.role = 'manager'
    and m.status = 'active' and private.may_manage_projects(m.role, m.can_manage_projects)
$$;

-- Somebody was deactivated, became a guest or lost the project manager permission.
create or replace function private.project_access_lost() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  project uuid;
begin
  perform public.lock_org(new.org_id);
  if new.status <> 'active' and old.status = 'active' then
    perform private.unassign_tasks(new.org_id, new.id);
  end if;
  if private.may_manage_projects(old.role, old.can_manage_projects)
    and not (
      new.status = 'active' and private.may_manage_projects(new.role, new.can_manage_projects)
    )
  then
    -- Runs after the change, so the person no longer counts.
    for project in
      select pm.project_id from public.project_members pm
      where pm.org_id = new.org_id and pm.membership_id = new.id and pm.role = 'manager'
        and private.project_managers(pm.project_id) = '{}'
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

-- Privileges ------------------------------------------------------------------

grant select (can_manage_projects) on public.memberships to authenticated;
grant update (email_notifications) on public.profiles to authenticated;

-- project_people stays closed. So do projects.next_number, `synced` and
-- notifications.emailed_at, which makes `select *` fail on those three tables.
grant select on
  public.project_members, public.project_statuses, public.project_labels, public.tasks,
  public.task_labels, public.task_updates, public.comments, public.attachments
to authenticated;
grant select (
  id, org_id, name, key, colour, archived_at, created_by_membership_id, created_at, updated_at
) on public.projects to authenticated;
grant select (
  id, org_id, project_id, task_id, actor_membership_id, field, old_value, new_value, at,
  created_at, updated_at
) on public.task_events to authenticated;
grant select (
  id, org_id, user_id, type, project_id, task_id, comment_id, actor_membership_id,
  created_at, updated_at, read_at
) on public.notifications to authenticated;

grant insert (id, org_id, name, key, colour, created_by_membership_id),
  update (name, key, colour, archived_at)
  on public.projects to authenticated;
grant insert (id, org_id, project_id, membership_id, role),
  update (role),
  delete
  on public.project_members to authenticated;
grant insert (id, org_id, project_id, name, category, colour, position),
  update (name, category, colour, position),
  delete
  on public.project_statuses to authenticated;
grant insert (id, org_id, project_id, name, colour),
  update (name, colour),
  delete
  on public.project_labels to authenticated;
-- A task stays below its parent: the spec has no action that moves it.
grant insert (
    id, org_id, project_id, parent_id, title, status_id, priority, due_date,
    assignee_membership_id, position, created_by_membership_id, description_mentions
  ),
  update (
    title, status_id, priority, due_date, assignee_membership_id, position,
    description_mentions, deleted_at
  )
  on public.tasks to authenticated;
grant insert (id, org_id, project_id, task_id, label_id),
  delete
  on public.task_labels to authenticated;
grant insert (id, org_id, project_id, task_id, data, author_membership_id)
  on public.task_updates to authenticated;
grant insert (id, org_id, project_id, task_id, author_membership_id, body, mentions),
  update (body, mentions, edited_at, deleted_at)
  on public.comments to authenticated;
grant insert (
    id, org_id, project_id, task_id, uploader_membership_id, name, size, mime_type, path
  ),
  delete
  on public.attachments to authenticated;
grant update (read_at) on public.notifications to authenticated;

-- Reading ---------------------------------------------------------------------

-- Archived projects and the bin too.
create policy projects_select on public.projects for select to authenticated
  using (id in (select private.my_project_ids()));

do $$
declare
  t text;
begin
  foreach t in array array[
    'project_members', 'project_statuses', 'project_labels', 'tasks', 'task_labels',
    'task_updates', 'comments', 'attachments'
  ] loop
    execute format(
      'create policy %I on public.%I for select to authenticated
         using (project_id in (select private.my_project_ids()))',
      t || '_select', t
    );
  end loop;
end $$;

-- Guests do not see the history of a task.
create policy task_events_select on public.task_events for select to authenticated
  using (
    project_id in (select private.my_project_ids())
    and org_id in (select private.my_org_ids(array['admin', 'hr', 'finance', 'member']))
  );

-- Not about a project the person can no longer see.
create policy notifications_select on public.notifications for select to authenticated
  using (
    user_id = (select auth.uid()) and project_id in (select private.my_project_ids())
  );

-- Guests also see the people in their projects.
alter policy memberships_select on public.memberships
  using (
    org_id in (select private.my_org_ids(array['admin', 'hr', 'finance', 'member']))
    or (user_id = (select auth.uid()) and status = 'active')
    or id in (select private.my_department_membership_ids())
    or id in (select private.my_project_membership_ids())
  );

-- Writing ---------------------------------------------------------------------

-- Nothing below an archived project changes. The membership ids are the user's in every
-- company; the foreign keys hold a row to the one of its own company.

create policy projects_insert on public.projects for insert to authenticated
  with check (
    created_by_membership_id in (select private.my_membership_ids())
    and exists (
      select from public.memberships m
      where m.id = created_by_membership_id and m.org_id = projects.org_id
        and private.may_manage_projects(m.role, m.can_manage_projects)
    )
  );
create policy projects_update on public.projects for update to authenticated
  using (id in (select private.my_managed_project_ids()));

do $$
declare
  t text;
begin
  foreach t in array array['project_members', 'project_statuses', 'project_labels'] loop
    execute format(
      'create policy %I on public.%I for insert to authenticated
         with check (project_id in (select private.my_managed_project_ids(only_open => true)))',
      t || '_insert', t
    );
    execute format(
      'create policy %I on public.%I for update to authenticated
         using (project_id in (select private.my_managed_project_ids(only_open => true)))',
      t || '_update', t
    );
    execute format(
      'create policy %I on public.%I for delete to authenticated
         using (project_id in (select private.my_managed_project_ids(only_open => true)))',
      t || '_delete', t
    );
  end loop;
end $$;

-- canCreateTask.
create policy tasks_insert on public.tasks for insert to authenticated
  with check (
    created_by_membership_id in (select private.my_membership_ids())
    and (
      project_id in (select private.my_managed_project_ids(only_open => true))
      or (
        project_id in (select private.my_project_ids(only_open => true))
        and case when parent_id is null
          then assignee_membership_id is null
            or assignee_membership_id in (select private.my_membership_ids())
          else private.is_my_task(parent_id)
        end
      )
    )
  );

-- taskRights. A member finds a task that is theirs, below one of theirs, or nobody's, and
-- leaves it theirs, below one of theirs, or nobody's if they made it. That allows picking
-- up a task, and giving away only subtasks.
create policy tasks_update on public.tasks for update to authenticated
  using (
    project_id in (select private.my_managed_project_ids(only_open => true))
    or (
      project_id in (select private.my_project_ids(only_open => true))
      and deleted_at is null
      and (
        assignee_membership_id is null
        or assignee_membership_id in (select private.my_membership_ids())
        or private.is_my_task(parent_id)
      )
    )
  )
  with check (
    project_id in (select private.my_managed_project_ids(only_open => true))
    or (
      (
        assignee_membership_id in (select private.my_membership_ids())
        or private.is_my_task(parent_id)
        or (
          assignee_membership_id is null
          and created_by_membership_id in (select private.my_membership_ids())
        )
      )
      -- To the bin only what they made, nobody else has and nobody else added to.
      and (
        deleted_at is null
        or (
          created_by_membership_id in (select private.my_membership_ids())
          and (
            assignee_membership_id is null
            or assignee_membership_id in (select private.my_membership_ids())
          )
          and not private.touched_by_others(id)
        )
      )
    )
  );

create policy task_labels_insert on public.task_labels for insert to authenticated
  with check (
    project_id in (select private.my_managed_project_ids(only_open => true))
    or (
      project_id in (select private.my_project_ids(only_open => true))
      and private.can_edit_task(task_id)
    )
  );
create policy task_labels_delete on public.task_labels for delete to authenticated
  using (
    project_id in (select private.my_managed_project_ids(only_open => true))
    or (
      project_id in (select private.my_project_ids(only_open => true))
      and private.can_edit_task(task_id)
    )
  );

create policy task_updates_insert on public.task_updates for insert to authenticated
  with check (
    author_membership_id in (select private.my_membership_ids())
    and (
      project_id in (select private.my_managed_project_ids(only_open => true))
      or (
        project_id in (select private.my_project_ids(only_open => true))
        and private.can_edit_task(task_id, texts => true)
      )
    )
  );

create policy comments_insert on public.comments for insert to authenticated
  with check (
    author_membership_id in (select private.my_membership_ids())
    and project_id in (select private.my_project_ids(only_open => true))
  );
-- Authors edit and delete their own, and cannot bring one back. Managers only delete, which
-- empties the text.
create policy comments_update on public.comments for update to authenticated
  using (
    project_id in (select private.my_managed_project_ids(only_open => true))
    or (
      project_id in (select private.my_project_ids(only_open => true))
      and author_membership_id in (select private.my_membership_ids())
      and deleted_at is null
    )
  )
  with check (
    author_membership_id in (select private.my_membership_ids())
    or (deleted_at is not null and body = '')
  );

create policy attachments_insert on public.attachments for insert to authenticated
  with check (
    uploader_membership_id in (select private.my_membership_ids())
    and project_id in (select private.my_project_ids(only_open => true))
  );
create policy attachments_delete on public.attachments for delete to authenticated
  using (
    project_id in (select private.my_managed_project_ids(only_open => true))
    or (
      project_id in (select private.my_project_ids(only_open => true))
      and uploader_membership_id in (select private.my_membership_ids())
    )
  );

create policy notifications_update on public.notifications for update to authenticated
  using (
    user_id = (select auth.uid()) and project_id in (select private.my_project_ids())
  );
