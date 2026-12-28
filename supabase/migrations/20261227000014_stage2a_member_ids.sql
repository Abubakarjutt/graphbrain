-- The app makes the id of a project member from the project and the person, see LINK_NAMESPACE in
-- packages/domain, and the write API finds the row by it. Such an id, a UUID version 5, must not be
-- on another row: a change meant for one person would reach somebody else. A manager can insert rows
-- directly, so the write API alone cannot see to it.
alter table public.project_members add constraint project_members_id_check check (
  substr(id::text, 15, 1) <> '5'
  or id = extensions.uuid_generate_v5(
    '0d6449aa-711d-5c0e-914b-40798714b23a', project_id::text || ':' || membership_id::text
  )
);
