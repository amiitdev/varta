-- ============================================================================
-- Expo Chat App — Supabase setup
-- ============================================================================
-- Run this whole file once in:
--   Supabase Dashboard -> SQL Editor -> New query -> Run
--
-- Prerequisites (see README.md for details):
--   1. Authentication -> Providers -> Email is enabled.
--   2. For the scheduled purge, enable pg_cron first:
--        Dashboard -> Integrations -> Cron
--      (or Database -> Extensions -> enable pg_cron), then run this file.
--
-- The script is safe to re-run: tables use IF NOT EXISTS, policies/triggers are
-- dropped and recreated, and the publication + cron job are added idempotently.
-- ============================================================================


-- ----------------------------------------------------------------------------
-- 1. PROFILES
-- ----------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null default '',
  display_name text,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

-- Signed-in users can see every profile so they can pick someone to message.
drop policy if exists "Profiles are readable by authenticated users" on public.profiles;
create policy "Profiles are readable by authenticated users"
  on public.profiles
  for select
  to authenticated
  using (true);

-- Users may edit only their own profile row.
drop policy if exists "Users can update their own profile" on public.profiles;
create policy "Users can update their own profile"
  on public.profiles
  for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- Normally the trigger below creates the row, but this allows a client-side
-- upsert fallback for the user's own profile only.
drop policy if exists "Users can insert their own profile" on public.profiles;
create policy "Users can insert their own profile"
  on public.profiles
  for insert
  to authenticated
  with check (auth.uid() = id);

revoke all on public.profiles from anon;
grant select, insert, update on public.profiles to authenticated;

-- Auto-create a profile row for every new auth user.
-- SECURITY DEFINER lets the trigger write to public.profiles even though the
-- signup request runs as the `supabase_auth_admin` role.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, display_name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(
      nullif(new.raw_user_meta_data ->> 'display_name', ''),
      nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
      'New user'
    )
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row
  execute function public.handle_new_user();

-- Backfill profiles for users that existed before this script was run.
insert into public.profiles (id, email, display_name)
select
  u.id,
  coalesce(u.email, ''),
  coalesce(
    nullif(u.raw_user_meta_data ->> 'display_name', ''),
    nullif(split_part(coalesce(u.email, ''), '@', 1), ''),
    'New user'
  )
from auth.users u
on conflict (id) do nothing;


-- ----------------------------------------------------------------------------
-- 2. MESSAGES
-- ----------------------------------------------------------------------------
-- Only the Cloudinary URL + media type are stored here — never file bytes and
-- never Supabase Storage paths.
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references public.profiles (id) on delete cascade,
  receiver_id uuid not null references public.profiles (id) on delete cascade,
  content text,
  media_url text,
  media_type text,
  reply_to_id uuid references public.messages (id) on delete set null,
  created_at timestamptz not null default now(),

  constraint messages_not_self_check
    check (sender_id <> receiver_id),

  constraint messages_content_or_media_check
    check (
      (content is not null and char_length(btrim(content)) > 0)
      or media_url is not null
    ),

  constraint messages_content_length_check
    check (content is null or char_length(content) <= 4000),

  constraint messages_media_type_check
    check (media_type is null or media_type in ('image', 'video')),

  -- Either both media columns are set, or neither is.
  constraint messages_media_pair_check
    check ((media_url is null) = (media_type is null))
);

-- Idempotent upgrade for projects that created `messages` before replies existed.
alter table public.messages
  add column if not exists reply_to_id uuid references public.messages (id) on delete set null;

create index if not exists messages_reply_to_id_idx
  on public.messages (reply_to_id);

-- Fast lookups for both directions of a 1-on-1 conversation.
create index if not exists messages_sender_receiver_created_at_idx
  on public.messages (sender_id, receiver_id, created_at desc);

create index if not exists messages_receiver_sender_created_at_idx
  on public.messages (receiver_id, sender_id, created_at desc);

-- Supports the 30-day retention purge (and the optional Cloudinary cleanup).
create index if not exists messages_created_at_idx
  on public.messages (created_at);

alter table public.messages enable row level security;

-- Users can read only messages they sent or received.
drop policy if exists "Participants can read their messages" on public.messages;
create policy "Participants can read their messages"
  on public.messages
  for select
  to authenticated
  using (sender_id = auth.uid() or receiver_id = auth.uid());

-- Users can insert only messages that they are sending as themselves.
drop policy if exists "Users can send messages as themselves" on public.messages;
create policy "Users can send messages as themselves"
  on public.messages
  for insert
  to authenticated
  with check (auth.uid() = sender_id and sender_id <> receiver_id);

-- Participants can delete messages in their own conversations ("delete chat").
drop policy if exists "Participants can delete their messages" on public.messages;
create policy "Participants can delete their messages"
  on public.messages
  for delete
  to authenticated
  using (sender_id = auth.uid() or receiver_id = auth.uid());

-- Intentionally NO update policy: messages stay immutable once sent.
-- Rows can be deleted by either participant or by the pg_cron purge/service_role.
revoke all on public.messages from anon;
grant select, insert, delete on public.messages to authenticated;


-- ----------------------------------------------------------------------------
-- 3. REALTIME
-- ----------------------------------------------------------------------------
-- Idempotently add `messages` to the supabase_realtime publication so
-- postgres_changes INSERT events reach subscribed clients (RLS still applies).
do $realtime$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'messages'
  ) then
    alter publication supabase_realtime add table public.messages;
  end if;
end
$realtime$;


-- ----------------------------------------------------------------------------
-- 4. 30-DAY RETENTION WITH pg_cron
-- ----------------------------------------------------------------------------
-- IMPORTANT: pg_cron must be enabled first in the Supabase Dashboard:
--   Dashboard -> Integrations -> Cron
-- (older dashboards: Database -> Extensions -> enable "pg_cron").
--
-- This block schedules a daily job that deletes messages older than 30 days.
-- If pg_cron is not enabled yet it only raises a notice; enable pg_cron and
-- re-run this block. Re-running is idempotent: the job is replaced.
--
-- NOTE: Deleting a row here does NOT delete the Cloudinary asset behind
-- `media_url`. See the optional Cloudinary cleanup section in README.md.
do $cron_setup$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'purge-old-messages') then
      perform cron.unschedule('purge-old-messages');
    end if;

    perform cron.schedule(
      'purge-old-messages',
      '0 3 * * *', -- every day at 03:00 UTC
      $job$delete from public.messages where created_at < now() - interval '30 days';$job$
    );

    raise notice 'pg_cron job "purge-old-messages" scheduled (daily at 03:00 UTC).';
  else
    raise notice 'pg_cron is not enabled. Enable it in Dashboard -> Integrations -> Cron, then re-run this block.';
  end if;
end
$cron_setup$;

-- Verify the job is active (run after enabling pg_cron):
--   select jobid, jobname, schedule, active
--   from cron.job
--   where jobname = 'purge-old-messages';
