-- When a member was deactivated. An invitation from before that moment must not
-- bring them back, even if it was sent to an address they only took later.
alter table public.memberships add column deactivated_at timestamptz;

-- The real moment is unknown for these, so no invitation sent until now counts.
update public.memberships set deactivated_at = clock_timestamp() where status = 'deactivated';

-- clock_timestamp(), because now() is when the transaction started: that can be
-- before an invitation that was committed while this one waited for the lock.
create function public.set_deactivated_at() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.status <> 'deactivated' then
    new.deactivated_at := null;
  elsif tg_op = 'UPDATE' and old.status = 'deactivated' then
    new.deactivated_at := old.deactivated_at;
  else
    new.deactivated_at := clock_timestamp();
  end if;
  return new;
end $$;

create trigger set_deactivated_at before insert or update of status, deactivated_at
  on public.memberships
  for each row execute function public.set_deactivated_at();
