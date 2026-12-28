-- ============================================================================
-- Expo Chat — Chat Requests & Permission System
-- ============================================================================
-- Run once in: Supabase Dashboard -> SQL Editor -> New query -> Run
-- Apply after supabase_last_seen_migration.sql (migration #9). Safe to re-run.
--
-- Adds:
--   1. public.profiles.invite_code (unique, auto-assigned) + regenerate_invite_code()
--      and lookup_user_by_invite_code() SECURITY DEFINER RPCs
--   2. public.chat_requests table with one optional text-only intro message,
--      strict RLS, immutable-answer trigger, realtime publication, and block
--      cleanup trigger
--   3. public.can_chat_between(uuid, uuid) SECURITY DEFINER permission helper
--      (blocked OR no accepted request => cannot message or call)
--   4. Backfills 'accepted' rows for existing conversations so upgrading does
--      not break active chats
--   5. Enforces can_chat_between() in messages/calls RLS, transition_call(),
--      livekit-token, and the push triggers; adds chat_request push trigger
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Invite codes on profiles
-- ----------------------------------------------------------------------------
alter table public.profiles
  add column if not exists invite_code text unique;

-- Short, URL-safe uppercase alphanumeric code (40 bits of randomness).
create or replace function public.generate_invite_code()
returns text
language sql
volatile
set search_path = public, pg_temp
as $$
  select upper(substr(md5(gen_random_uuid()::text || clock_timestamp()::text || random()::text), 1, 10));
$$;

-- Auto-assign a unique code to every newly created profile.
create or replace function public.assign_invite_code()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.invite_code is null or btrim(new.invite_code) = '' then
    loop
      new.invite_code := public.generate_invite_code();
      exit when not exists (
        select 1 from public.profiles p where p.invite_code = new.invite_code
      );
    end loop;
  end if;
  return new;
end;
$$;

drop trigger if exists on_profile_assign_invite_code on public.profiles;
create trigger on_profile_assign_invite_code
  before insert on public.profiles
  for each row
  execute function public.assign_invite_code();

-- Backfill existing profiles with unique codes (retry on collision).
do $backfill_codes$
declare
  v_row record;
  v_code text;
  v_done boolean;
begin
  for v_row in
    select id from public.profiles where invite_code is null or btrim(invite_code) = ''
  loop
    v_done := false;
    while not v_done loop
      v_code := public.generate_invite_code();
      begin
        update public.profiles set invite_code = v_code where id = v_row.id;
        v_done := true;
      exception when unique_violation then
        null;
      end;
    end loop;
  end loop;
end
$backfill_codes$;

-- Lets a signed-in user rotate their own invite code (e.g. if it was shared).
create or replace function public.regenerate_invite_code()
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_code text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  loop
    v_code := public.generate_invite_code();
    exit when not exists (
      select 1 from public.profiles p where p.invite_code = v_code
    );
  end loop;

  update public.profiles
     set invite_code = v_code,
         updated_at = now()
   where id = v_uid;

  return v_code;
end;
$$;

revoke all on function public.regenerate_invite_code() from public, anon;
grant execute on function public.regenerate_invite_code() to authenticated;

-- Server-enforced invite lookup: only reveals basic identity, never an email
-- or invite code, and never returns a blocked pair. Avatar privacy is respected.
create or replace function public.lookup_user_by_invite_code(p_code text)
returns table (id uuid, display_name text, username text, avatar_url text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    p.id,
    p.display_name,
    split_part(coalesce(p.email, ''), '@', 1) as username,
    case
      when p.avatar_url is null then null
      when public.is_blocked_between(auth.uid(), p.id) then null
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
    end as avatar_url
  from public.profiles p
  where auth.uid() is not null
    and p.invite_code is not null
    and btrim(coalesce(p_code, '')) <> ''
    and upper(btrim(p.invite_code)) = upper(btrim(p_code))
    and not public.is_blocked_between(auth.uid(), p.id);
$$;

revoke all on function public.lookup_user_by_invite_code(text) from public, anon;
grant execute on function public.lookup_user_by_invite_code(text) to authenticated;

-- Keep the privacy-enforced directory with all existing columns and expose
-- the signed-in user's own invite_code only (blank for everyone else).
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
  coalesce(p.hide_last_seen, false) as hide_last_seen,
  case when auth.uid() = p.id then p.invite_code else '' end as invite_code
from public.profiles p;

revoke all on public.profile_directory from anon, public;
grant select on public.profile_directory to authenticated;


-- ----------------------------------------------------------------------------
-- 2. chat_requests table + RLS
-- ----------------------------------------------------------------------------
create table if not exists public.chat_requests (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references public.profiles (id) on delete cascade,
  recipient_id uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined')),
  intro_message text
    check (intro_message is null or char_length(btrim(intro_message)) between 1 and 300),
  via_invite boolean not null default false,
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  constraint chat_requests_no_self check (requester_id <> recipient_id),
  -- One text-only intro: no media envelopes, links, or bare domains.
  constraint chat_requests_intro_text_only check (
    intro_message is null or (
      intro_message !~* '(https?://|www\.|\[\[msg:|\[\[reply:|[a-z0-9-]+\.(com|org|net|io|co|in|app|dev|me|tv|gg|ly|link|info|xyz))'
    )
  )
);

create index if not exists chat_requests_requester_id_idx
  on public.chat_requests (requester_id);
create index if not exists chat_requests_recipient_status_idx
  on public.chat_requests (recipient_id, status);

-- Exactly one request row per unordered pair (both directions).
create unique index if not exists idx_chat_requests_pair
  on public.chat_requests (least(requester_id, recipient_id), greatest(requester_id, recipient_id));

alter table public.chat_requests enable row level security;
alter table public.chat_requests replica identity full;

revoke all on public.chat_requests from anon;
grant select, insert, update, delete on public.chat_requests to authenticated;

do $realtime$
begin
  if not exists (
    select 1
      from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public'
       and tablename = 'chat_requests'
  ) then
    alter publication supabase_realtime add table public.chat_requests;
  end if;
end
$realtime$;

drop policy if exists "Participants can read their chat request" on public.chat_requests;
create policy "Participants can read their chat request"
  on public.chat_requests
  for select
  to authenticated
  using (
    auth.uid() in (requester_id, recipient_id)
    and not public.is_blocked_between(requester_id, recipient_id)
  );

-- A declined request blocks a new one for 24h; afterwards the requester may
-- delete the declined row and send a fresh request.
drop policy if exists "Requesters can send a chat request" on public.chat_requests;
create policy "Requesters can send a chat request"
  on public.chat_requests
  for insert
  to authenticated
  with check (
    auth.uid() = requester_id
    and status = 'pending'
    and responded_at is null
    and not public.is_blocked_between(requester_id, recipient_id)
  );

-- Only the recipient can accept/decline, and only while pending & unblocked.
drop policy if exists "Recipients can respond to a chat request" on public.chat_requests;
create policy "Recipients can respond to a chat request"
  on public.chat_requests
  for update
  to authenticated
  using (
    auth.uid() = recipient_id
    and status = 'pending'
    and not public.is_blocked_between(requester_id, recipient_id)
  )
  with check (
    auth.uid() = recipient_id
    and status in ('accepted', 'declined')
    and not public.is_blocked_between(requester_id, recipient_id)
  );

-- Cancel while pending, or retry a declined request after the 24h cooldown.
drop policy if exists "Requesters can cancel or retry a chat request" on public.chat_requests;
create policy "Requesters can cancel or retry a chat request"
  on public.chat_requests
  for delete
  to authenticated
  using (
    auth.uid() = requester_id
    and (
      status = 'pending'
      or (status = 'declined' and responded_at is not null
          and responded_at < now() - interval '24 hours')
    )
  );

-- Enforce the declined cooldown with a server-side trigger (clear error message,
-- and works even when the requester cannot see another row's details).
create or replace function public.guard_chat_request_insert()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_declined_at timestamptz;
begin
  select responded_at into v_declined_at
    from public.chat_requests
   where status = 'declined'
     and least(requester_id, recipient_id) = least(new.requester_id, new.recipient_id)
     and greatest(requester_id, recipient_id) = greatest(new.requester_id, new.recipient_id);

  if v_declined_at is not null and v_declined_at > now() - interval '24 hours' then
    raise exception 'This chat request was recently declined. Please wait before requesting again.'
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

drop trigger if exists guard_chat_request_new on public.chat_requests;
create trigger guard_chat_request_new
  before insert on public.chat_requests
  for each row
  execute function public.guard_chat_request_insert();

-- Answers are immutable: only status changes from pending -> accepted/declined
-- and responded_at is stamped by the server.
create or replace function public.guard_chat_request_updates()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.requester_id <> old.requester_id
     or new.recipient_id <> old.recipient_id
     or new.intro_message is distinct from old.intro_message
     or new.via_invite <> old.via_invite
     or new.created_at <> old.created_at
     or old.status <> 'pending'
     or new.status not in ('accepted', 'declined')
     or public.is_blocked_between(new.requester_id, new.recipient_id)
  then
    raise exception 'Invalid chat request update' using errcode = '42501';
  end if;

  new.responded_at := now();
  return new;
end;
$$;

drop trigger if exists guard_chat_request_answer on public.chat_requests;
create trigger guard_chat_request_answer
  before update on public.chat_requests
  for each row
  execute function public.guard_chat_request_updates();

-- Blocking wipes any request history between the pair so unblocking always
-- requires a fresh approval.
create or replace function public.cleanup_chat_requests_on_block()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  delete from public.chat_requests
   where (requester_id = new.blocker_id and recipient_id = new.blocked_id)
      or (requester_id = new.blocked_id and recipient_id = new.blocker_id);
  return new;
end;
$$;

drop trigger if exists on_block_cleanup_chat_requests on public.blocks;
create trigger on_block_cleanup_chat_requests
  after insert on public.blocks
  for each row
  execute function public.cleanup_chat_requests_on_block();


-- ----------------------------------------------------------------------------
-- 3. Permission helper & backfill for existing conversations
-- ----------------------------------------------------------------------------
create or replace function public.can_chat_between(p_user_a uuid, p_user_b uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    p_user_a is not null
    and p_user_b is not null
    and p_user_a <> p_user_b
    and not public.is_blocked_between(p_user_a, p_user_b)
    and exists (
      select 1
        from public.chat_requests cr
       where cr.status = 'accepted'
         and (
           (cr.requester_id = p_user_a and cr.recipient_id = p_user_b)
           or (cr.requester_id = p_user_b and cr.recipient_id = p_user_a)
         )
    );
$$;

revoke all on function public.can_chat_between(uuid, uuid) from public, anon;
grant execute on function public.can_chat_between(uuid, uuid) to authenticated, service_role;

-- Existing conversations stay active: mark every pair that already exchanged
-- messages as accepted before tightening the INSERT policies below.
insert into public.chat_requests (requester_id, recipient_id, status, responded_at)
select distinct
  least(m.sender_id, m.receiver_id),
  greatest(m.sender_id, m.receiver_id),
  'accepted',
  now()
from public.messages m
on conflict (least(requester_id, recipient_id), greatest(requester_id, recipient_id)) do nothing;


-- ----------------------------------------------------------------------------
-- 4. Enforce permission across messages, calls, and LiveKit tokens
-- ----------------------------------------------------------------------------
drop policy if exists "Users can send messages as themselves" on public.messages;
create policy "Users can send messages as themselves"
  on public.messages
  for insert
  to authenticated
  with check (
    auth.uid() = sender_id
    and sender_id <> receiver_id
    and public.can_chat_between(sender_id, receiver_id)
  );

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
    and public.can_chat_between(caller_id, callee_id)
  );

-- Also block accepting/joining an already-ringing call if permission was
-- revoked (blocked or request declined) while it was ringing.
create or replace function public.transition_call(
  p_call_id uuid,
  p_status text
)
returns public.calls
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_call public.calls%rowtype;
  v_allowed boolean := false;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  select *
  into v_call
  from public.calls
  where id = p_call_id
  for update;

  if not found then
    raise exception 'Call not found';
  end if;

  if v_uid <> v_call.caller_id and v_uid <> v_call.callee_id then
    raise exception 'You are not a participant in this call';
  end if;

  if not public.can_chat_between(v_call.caller_id, v_call.callee_id) then
    raise exception 'A chat request must be accepted before calling' using errcode = '42501';
  end if;

  if v_call.status = 'ringing' then
    if v_uid = v_call.callee_id
       and p_status in ('accepted', 'declined', 'declined_busy', 'missed') then
      v_allowed := true;
    elsif v_uid = v_call.caller_id
          and p_status in ('cancelled', 'missed') then
      v_allowed := true;
    end if;
  elsif v_call.status = 'accepted' then
    if p_status = 'ended' then
      v_allowed := true;
    end if;
  end if;

  if not v_allowed then
    raise exception 'Invalid call state transition from % to %', v_call.status, p_status;
  end if;

  if p_status = 'accepted' then
    if exists (
      select 1
        from public.calls
       where callee_id = v_call.callee_id
         and status = 'accepted'
         and id <> v_call.id
    ) then
      raise exception 'You are already in another call';
    end if;
  end if;

  update public.calls
  set
    status = p_status,
    answered_at = case
      when p_status = 'accepted' then coalesce(answered_at, now())
      else answered_at
    end,
    ended_at = case
      when p_status in ('declined', 'declined_busy', 'cancelled', 'ended', 'missed')
        then coalesce(ended_at, now())
      else ended_at
    end
  where id = p_call_id
  returning * into v_call;

  return v_call;
end;
$$;

revoke all on function public.transition_call(uuid, text) from public;
grant execute on function public.transition_call(uuid, text) to authenticated;


-- ----------------------------------------------------------------------------
-- 5. Push notifications: permission-gated messages + new chat requests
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
  if not public.can_chat_between(new.sender_id, new.receiver_id) then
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

create or replace function public.notify_new_chat_request()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_base_url text;
  v_secret text;
  v_enabled boolean;
begin
  if new.status <> 'pending'
     or public.is_blocked_between(new.requester_id, new.recipient_id) then
    return new;
  end if;

  select coalesce(p.notifications_enabled, true)
    into v_enabled
    from public.profiles p
   where p.id = new.recipient_id;
  if v_enabled = false then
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
    body := jsonb_build_object('requestId', new.id::text),
    timeout_milliseconds := 5000
  );

  return new;
end;
$$;

drop trigger if exists on_chat_request_insert_push on public.chat_requests;
create trigger on_chat_request_insert_push
  after insert on public.chat_requests
  for each row
  execute function public.notify_new_chat_request();

notify pgrst, 'reload schema';
