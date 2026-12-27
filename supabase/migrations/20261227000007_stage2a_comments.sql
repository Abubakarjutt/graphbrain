-- What the write API for comments and descriptions relies on.

-- description_mentions says who has been told. Taking somebody out and mentioning them again
-- would tell them twice, so nobody is taken out, by the server neither.
create trigger only_add_mentions before update on public.tasks
  for each row when (not new.description_mentions @> old.description_mentions)
  execute function public.refuse_change();

-- Nobody comments on a task in the bin, or changes a comment there. That comes on top of
-- comments_insert and comments_update, and holds for managers too.
create policy comments_insert_live on public.comments as restrictive for insert to authenticated
  with check (
    exists (select from public.tasks t where t.id = task_id and t.deleted_at is null)
  );
create policy comments_update_live on public.comments as restrictive for update to authenticated
  using (
    exists (select from public.tasks t where t.id = task_id and t.deleted_at is null)
  );
