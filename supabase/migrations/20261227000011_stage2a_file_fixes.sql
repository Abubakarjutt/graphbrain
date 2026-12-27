-- Fixes to 20261227000009.

-- Storage asks a policy for more than the request itself. For a signed address it asks once,
-- and whoever has the address then needs no permission: with an upload address a file could
-- be replaced for two hours, also after leaving the project. So people upload and read only
-- as the app does, not by signed addresses, copies, S3 or resumable uploads, and list nothing.
-- storage.operation() is empty outside Storage, which refuses. Older versions of Storage name
-- operations without "storage.".
create function private.storage_operation() returns text
language sql stable set search_path = ''
as $$ select regexp_replace(storage.operation(), '^storage\.', '') $$;
revoke execute on function private.storage_operation() from public, anon;
grant execute on function private.storage_operation() to authenticated;

alter policy task_files_insert on storage.objects
  with check (
    bucket_id = 'task-files'
    and (select private.storage_operation()) = 'object.upload'
    and private.can_upload_file(name)
  );
-- Once per request, before anything is looked up for a file.
alter policy task_files_select on storage.objects
  using (
    bucket_id = 'task-files'
    and (select private.storage_operation()) in ('object.get_authenticated', 'object.upload')
    and private.can_read_file(name)
  );

-- The file of a deleted row can still be in storage. A new row with its id would open it
-- again, or lose its own file to the removal. After the insert, because only then a deletion
-- of the same id that was still going on has ended.
create function private.refuse_deleted_file() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select from public.files_to_delete where path = new.path) then
    raise exception 'not_found';
  end if;
  return null;
end $$;
revoke execute on function private.refuse_deleted_file() from public, anon, authenticated;
create trigger refuse_deleted_file after insert on public.attachments
  for each row execute function private.refuse_deleted_file();

-- The server looks files up by the id of their row, the last part of the path.
create index files_to_delete_attachment on public.files_to_delete (right(path, 36));
