-- ============================================================================
-- Expo Chat — Last Seen + Hide Last Seen
-- ============================================================================
-- Run once in: Supabase Dashboard -> SQL Editor -> New query -> Run
-- Apply after supabase_blocks_migration.sql. Safe to re-run.
--
-- Adds:
--   1. profiles.last_seen_at + profiles.hide_last_seen (default: visible)
--   2. update_last_seen() RPC called by the app while active
--   3. profile_directory view redacts last_seen_at when hide_last_seen is on
--      (the owner always sees their own real timestamp)
-- ============================================================================

alter table public.profiles
  add column if not exists last_seen_at timestamptz,
  add column if not exists hide_last_seen boolean not null default false;

update public.profiles
   set hide_last_seen = false
 where hide_last_seen is null;

alter table public.profiles
  alter column hide_last_seen set default false,
  alter column hide_last_seen set not null;

create index if not exists profiles_last_seen_at_idx
  on public.profiles (last_seen_at desc);


-- ----------------------------------------------------------------------------
-- 1. Heartbeat RPC
-- ----------------------------------------------------------------------------
-- SECURITY DEFINER allows updating only auth.uid()'s own last_seen_at without
-- granting a broad UPDATE on profiles (which would let users edit other fields).
create or replace function public.update_last_seen()
returns timestamptz
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_seen timestamptz := now();
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  update public.profiles
     set last_seen_at = v_seen
   where id = v_uid;

  return v_seen;
end;
$$;

revoke all on function public.update_last_seen() from public, anon;
grant execute on function public.update_last_seen() to authenticated;


-- ----------------------------------------------------------------------------
-- 2. Privacy-enforced profile directory
-- ----------------------------------------------------------------------------
-- Keeps all existing avatar/email/block redaction and adds last_seen redaction.
create or replace view public.profile_directory with (security_invoker = false) as
select
  p.id,
  case
    when auth.uid() = p.id or coalesce(p.hide_email, true) = false then p.email
    else ''
  end as email,
  p.display_name,
  case
    when auth.uid() = p.id then p.avatar_url
    when p.avatar_url is null or public.is_blocked_between(auth.uid(), p.id) then null
    when p.avatar_visibility = 'nobody' then
      case
        when auth.uid() = any(coalesce(p.avatar_exceptions, '{}'::uuid[])) then p.avatar_url
        else null
      end
    else
      case
        when auth.uid() = any(coalesce(p.avatar_exceptions, '{}'::uuid[])) then null
        else p.avatar_url
      end
  end as avatar_url,
  p.avatar_visibility,
  p.avatar_exceptions,
  p.hide_email,
  p.notifications_enabled,
  p.blue_ticks,
  p.created_at,
  p.updated_at,
  case
    when auth.uid() = p.id or coalesce(p.hide_last_seen, false) = false then p.last_seen_at
    else null
  end as last_seen_at,
  coalesce(p.hide_last_seen, false) as hide_last_seen
from public.profiles p;

revoke all on public.profile_directory from anon, public;
grant select on public.profile_directory to authenticated;

notify pgrst, 'reload schema';
