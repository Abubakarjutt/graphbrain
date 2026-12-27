-- The project manager permission and guests, and files whose rows are gone.

-- A guest never holds the permission. Somebody who becomes a guest loses it, so it does not
-- come back with a later role.
create function private.clear_guest_permission() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  new.can_manage_projects := false;
  return new;
end $$;
revoke execute on function private.clear_guest_permission() from public, anon, authenticated;
create trigger clear_guest_permission
  before insert or update of role, can_manage_projects on public.memberships
  for each row when (new.role = 'guest' and new.can_manage_projects)
  execute function private.clear_guest_permission();

update public.memberships set can_manage_projects = false
where role = 'guest' and can_manage_projects;
alter table public.memberships
  add constraint memberships_guest_no_projects check (role <> 'guest' or not can_manage_projects);

-- Paths of files in storage whose rows in attachments are deleted for good. Written with that
-- delete, and removed once storage has deleted the file. Server only.
create table public.files_to_delete (
  path text collate "C" primary key,
  created_at timestamptz not null default now()
);
alter table public.files_to_delete enable row level security;
revoke all on public.files_to_delete from public, anon, authenticated, service_role;
