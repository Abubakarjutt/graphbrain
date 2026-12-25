-- A deactivated membership keeps the photo the person had then, and its company still shows
-- it. The person cannot see that membership, so their app cannot know, and the policy checks.

create function private.is_my_avatar_in_use(path text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select from public.memberships m where m.user_id = auth.uid() and m.avatar_path = path
  );
$$;

revoke execute on function private.is_my_avatar_in_use(text) from public;
grant execute on function private.is_my_avatar_in_use(text) to authenticated;

alter policy avatars_delete on storage.objects using (
  bucket_id = 'avatars'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and not private.is_my_avatar_in_use(name)
);
