-- Profile photos. profiles.avatar_path is the name of a file in this bucket:
-- `<user id>/<random id>.jpg`. A new photo is a new file, so nothing is ever overwritten,
-- and there is no update policy.
--
-- Private: Storage hands a photo only to people who may read it under avatars_select.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', false, 1048576, array['image/jpeg', 'image/png', 'image/webp']);

create policy avatars_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy avatars_delete on storage.objects for delete to authenticated
  using (
    bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- Your own files, and the photo in use of everybody whose membership you can see: the
-- subquery runs under memberships_select (20261226000004). Everybody can write any path
-- into their own profile, so a path only counts in the folder of the person who has it.
create policy avatars_select on storage.objects for select to authenticated
  using (
    bucket_id = 'avatars' and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or name in (
        select m.avatar_path from public.memberships m
        where starts_with(m.avatar_path, m.user_id::text || '/')
      )
    )
  );
