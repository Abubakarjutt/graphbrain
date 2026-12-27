-- Closes gaps in 20261227000003 and 20261227000004.

-- Whether somebody else added a comment, a file or a subtask that is still there. The
-- subtasks go to the bin with the task, so it also counts what others have or added there.
create or replace function private.touched_by_others(task uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select from public.tasks t
    where (t.id = task or (t.parent_id = task and t.deleted_at is null)) and (
      (t.id <> task and (
        t.created_by_membership_id not in (select private.my_membership_ids())
        or t.assignee_membership_id not in (select private.my_membership_ids())
      ))
      or exists (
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
    )
  )
$$;

-- Nobody is told about a new status of a task in the bin: a manager moves those only to
-- delete a status.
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
    if new.status_id <> old.status_id and new.deleted_at is null then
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
