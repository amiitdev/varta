-- ============================================================================
-- Expo Chat — Block users (WhatsApp-style blocking)
-- ============================================================================
-- Run once in: Supabase Dashboard -> SQL Editor -> New query -> Run
-- Apply after supabase_setup.sql, supabase_features_migration.sql and
-- supabase_calls_migration.sql. Safe to re-run.
--
-- Adds:
--   1. public.blocks table (blocker -> blocked), RLS: only the blocker can
--      create / read / remove their own block entries
--   2. public.is_blocked_between(uuid, uuid) SECURITY DEFINER RPC so either
--      side of a block can be checked without exposing who blocked whom
--   3. Server-enforced message INSERT / SELECT and call INSERT checks so
--      blocked pairs cannot message or call each other
--   4. Delivery/read receipt RPCs skip blocked pairs (sender keeps one grey tick)
--   5. Profile photo redaction for blocked pairs in profile_directory and
--      get_visible_avatars()
--   6. Push trigger skips blocked pairs

-- ----------------------------------------------------------------------------
-- 1. Blocks table
-- ----------------------------------------------------------------------------
create table if not exists public.blocks (
  id uuid primary key default gen_random_uuid(),
  blocker_id uuid not null references public.profiles (id) on delete cascade,
  blocked_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint blocks_no_self_check check (blocker_id <> blocked_id),
  constraint blocks_unique_pair unique (blocker_id, blocked_id)
);

create index if not exists blocks_blocker_id_idx on public.blocks (blocker_id);
create index if not exists blocks_blocked_id_idx on public.blocks (blocked_id);

alter table public.blocks enable row level security;

drop policy if exists "Users can read their own blocks" on public.blocks;
create policy "Users can read their own blocks"
  on public.blocks
  for select
  to authenticated
  using (auth.uid() = blocker_id);

drop policy if exists "Users can block others" on public.blocks;
create policy "Users can block others"
  on public.blocks
  for insert
  to authenticated
  with check (auth.uid() = blocker_id);

drop policy if exists "Users can unblock others" on public.blocks;
create policy "Users can unblock others"
  on public.blocks
  for delete
  to authenticated
  using (auth.uid() = blocker_id);

revoke all on public.blocks from anon;
grant select, insert, delete on public.blocks to authenticated;


-- ----------------------------------------------------------------------------
-- 2. Mutual block check (does not reveal which user initiated the block)
-- ----------------------------------------------------------------------------
create or replace function public.is_blocked_between(p_user_a uuid, p_user_b uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.blocks b
     where (b.blocker_id = p_user_a and b.blocked_id = p_user_b)
        or (b.blocker_id = p_user_b and b.blocked_id = p_user_a)
  );
$$;

revoke all on function public.is_blocked_between(uuid, uuid) from public, anon;
grant execute on function public.is_blocked_between(uuid, uuid) to authenticated;


-- ----------------------------------------------------------------------------
-- 3. Server-enforced messaging / calling between blocked users
-- ----------------------------------------------------------------------------
-- Sending is denied in either direction once a block exists.
drop policy if exists "Users can send messages as themselves" on public.messages;
create policy "Users can send messages as themselves"
  on public.messages
  for insert
  to authenticated
  with check (
    auth.uid() = sender_id
    and sender_id <> receiver_id
    and not public.is_blocked_between(sender_id, receiver_id)
  );

-- Neither side receives Realtime / SELECT rows for a blocked conversation.
drop policy if exists "Participants can read their messages" on public.messages;
create policy "Participants can read their messages"
  on public.messages
  for select
  to authenticated
  using (
    (sender_id = auth.uid() or receiver_id = auth.uid())
    and not public.is_blocked_between(sender_id, receiver_id)
  );

-- Blocked pairs cannot start new calls either.
drop policy if exists "calls_insert_caller" on public.calls;
create policy "calls_insert_caller"
  on public.calls
  for insert
  to authenticated
  with check (
    auth.uid() = caller_id
    and caller_id <> callee_id
    and status = 'ringing'
    and answered_at is null
    and ended_at is null
    and not public.is_blocked_between(caller_id, callee_id)
  );


-- ----------------------------------------------------------------------------
-- 4. Blocked messages stay at "sent" (one grey tick, never delivered/read)
-- ----------------------------------------------------------------------------
create or replace function public.mark_messages_delivered(p_peer_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer := 0;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  if p_peer_id is null or p_peer_id = v_uid or public.is_blocked_between(v_uid, p_peer_id) then
    return 0;
  end if;

  update public.messages
     set status = 'delivered'
   where receiver_id = v_uid
     and sender_id = p_peer_id
     and status = 'sent';

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.mark_messages_read(p_peer_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer := 0;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  if p_peer_id is null or p_peer_id = v_uid or public.is_blocked_between(v_uid, p_peer_id) then
    return 0;
  end if;

  update public.messages
     set status = 'read',
         read_at = coalesce(read_at, now())
   where receiver_id = v_uid
     and sender_id = p_peer_id
     and status <> 'read';

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.mark_all_messages_delivered()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer := 0;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  update public.messages
     set status = 'delivered'
   where receiver_id = v_uid
     and status = 'sent'
     and not public.is_blocked_between(sender_id, v_uid);

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.mark_messages_delivered(uuid) from public, anon;
revoke all on function public.mark_messages_read(uuid) from public, anon;
revoke all on function public.mark_all_messages_delivered() from public, anon;
grant execute on function public.mark_messages_delivered(uuid) to authenticated;
grant execute on function public.mark_messages_read(uuid) to authenticated;
grant execute on function public.mark_all_messages_delivered() to authenticated;


-- ----------------------------------------------------------------------------
-- 5. Profile photos hidden in both directions when blocked
-- ----------------------------------------------------------------------------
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
  p.updated_at
from public.profiles p;

revoke all on public.profile_directory from anon, public;
grant select on public.profile_directory to authenticated;

create or replace function public.get_visible_avatars(p_profile_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_result jsonb := '{}'::jsonb;
  v_row record;
  v_allowed boolean;
begin
  if v_uid is null then
    return v_result;
  end if;

  for v_row in
    select id, avatar_url, avatar_visibility, avatar_exceptions
      from public.profiles
     where id = any(coalesce(p_profile_ids, '{}'::uuid[]))
  loop
    if v_row.id = v_uid or v_row.avatar_url is null then
      v_allowed := true;
    elsif public.is_blocked_between(v_uid, v_row.id) then
      v_allowed := false;
    elsif v_row.avatar_visibility = 'nobody' then
      v_allowed := v_uid = any(coalesce(v_row.avatar_exceptions, '{}'::uuid[]));
    else
      v_allowed := v_uid <> all(coalesce(v_row.avatar_exceptions, '{}'::uuid[]));
    end if;

    v_result := jsonb_set(
      v_result,
      array[v_row.id::text],
      case when v_allowed then to_jsonb(v_row.avatar_url) else 'null'::jsonb end,
      true
    );
  end loop;

  return v_result;
end;
$$;

revoke all on function public.get_visible_avatars(uuid[]) from public, anon;
grant execute on function public.get_visible_avatars(uuid[]) to authenticated;


-- ----------------------------------------------------------------------------
-- 6. Never fire push notifications for blocked pairs
-- ----------------------------------------------------------------------------
create or replace function public.notify_new_message()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_base_url text;
  v_secret text;
begin
  if public.is_blocked_between(new.sender_id, new.receiver_id) then
    return new;
  end if;

  if not exists (select 1 from pg_extension where extname = 'pg_net') then
    return new;
  end if;

  begin
    select decrypted_secret into v_base_url
      from vault.decrypted_secrets
     where name = 'SUPABASE_URL';
    select decrypted_secret into v_secret
      from vault.decrypted_secrets
     where name = 'PUSH_FUNCTION_SECRET';
  exception
    when others then
      return new;
  end;

  if v_base_url is null or v_secret is null then
    return new;
  end if;

  perform net.http_post(
    url := rtrim(v_base_url, '/') || '/functions/v1/send-message-push',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_secret
    ),
    body := jsonb_build_object('messageId', new.id::text),
    timeout_milliseconds := 5000
  );

  return new;
end;
$$;

notify pgrst, 'reload schema';
