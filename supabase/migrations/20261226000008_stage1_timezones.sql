-- Makes the time zone check cheap. pg_timezone_names reads every zone file from
-- disk each time (about 15 ms), and the write API holds company locks meanwhile:
-- a few hundred time zone changes blocked everybody else for seconds.

-- Names a profile or company may use. No grants: only the trigger reads it.
create table private.timezones (name text primary key);
revoke all on private.timezones from public, anon, authenticated;

insert into private.timezones (name)
select name from pg_timezone_names where name !~ '^(posix|right)/' and name <> 'Factory';

-- SECURITY DEFINER because clients may not read the list. A name it lacks is
-- looked up the slow way once, since a Postgres update can bring new zones. An
-- unknown name ends the transaction, so nobody can repeat that lookup in one.
create or replace function public.check_timezone() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select from private.timezones where name = new.timezone) then
    return new;
  end if;
  if new.timezone ~ '^(posix|right)/' or new.timezone = 'Factory'
    or not exists (select from pg_timezone_names where name = new.timezone) then
    raise exception 'invalid';
  end if;
  insert into private.timezones (name) values (new.timezone) on conflict do nothing;
  return new;
end $$;
