-- Closes gaps in 20261227000004 and 20261227000007.

-- Only the write API can tell whether a row fits behind the others: one that does not would
-- close the description to everybody. So people add none directly, and the server adds who is
-- mentioned in them.
drop policy task_updates_insert on public.task_updates;
revoke insert on public.task_updates from authenticated;
revoke insert (description_mentions), update (description_mentions)
  on public.tasks from authenticated;

-- A comment tells each person once that it mentions them, also when an edit takes the mention
-- out and another brings it back.
create or replace function private.notify_about_comment() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  mentioned uuid[] := private.newly_mentioned(
    new.org_id, case when tg_op = 'UPDATE' then old.mentions else '[]' end, new.mentions
  );
begin
  if tg_op = 'UPDATE' then
    mentioned := array(
      select m.id from public.memberships m
      where m.id = any (mentioned) and not exists (
        select from public.notifications n
        where n.comment_id = new.id and n.user_id = m.user_id and n.type = 'mention'
      )
    );
  end if;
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
