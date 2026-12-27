-- Files on tasks. attachments.path is the name of a file in this bucket. The row comes first:
-- a device can add it offline, and uploads the file once the server has the row.
--
-- People upload and read, nothing else. There is no update policy, so nothing is ever
-- overwritten, and no delete policy: the server removes a file after its row is gone.

-- 50 MB, as MAX_FILE_BYTES in packages/domain and the check on attachments.size.
insert into storage.buckets (id, name, public, file_size_limit)
values ('task-files', 'task-files', false, 52428800)
on conflict (id) do update
  set public = excluded.public, file_size_limit = excluded.file_size_limit;

-- Whoever added the row, while the task is live and they are on its unarchived project.
create function private.can_upload_file(file text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select from public.attachments a join public.tasks t on t.id = a.task_id
    where a.path = file and t.deleted_at is null
      and a.uploader_membership_id in (select private.my_membership_ids())
      and a.project_id in (select private.my_project_ids(only_open => true))
  );
$$;

-- As attachments_select: also in the bin and in archived projects.
create function private.can_read_file(file text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select from public.attachments a
    where a.path = file and a.project_id in (select private.my_project_ids())
  );
$$;

revoke execute on function private.can_upload_file(text), private.can_read_file(text)
from public, anon;
grant execute on function private.can_upload_file(text), private.can_read_file(text)
to authenticated;

create policy task_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'task-files' and private.can_upload_file(name));
create policy task_files_select on storage.objects for select to authenticated
  using (bucket_id = 'task-files' and private.can_read_file(name));

-- As for comments: nothing is added to or taken from a task in the bin, by managers neither.
create policy attachments_insert_live on public.attachments as restrictive for insert
  to authenticated
  with check (
    exists (select from public.tasks t where t.id = task_id and t.deleted_at is null)
  );
create policy attachments_delete_live on public.attachments as restrictive for delete
  to authenticated
  using (
    exists (select from public.tasks t where t.id = task_id and t.deleted_at is null)
  );

-- However a row goes, alone or with its task or project, its file is to be removed.
create function private.record_deleted_file() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.files_to_delete (path) values (old.path)
  on conflict (path) do update set created_at = excluded.created_at;
  return null;
end $$;
revoke execute on function private.record_deleted_file() from public, anon, authenticated;
create trigger record_deleted_file after delete on public.attachments
  for each row execute function private.record_deleted_file();
