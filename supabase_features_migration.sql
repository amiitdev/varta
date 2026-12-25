-- ============================================================================
-- Expo Chat — WhatsApp-style chat features migration
-- ============================================================================
-- Run once in: Supabase Dashboard -> SQL Editor -> New query -> Run
-- (or `supabase db push` if you manage migrations with the CLI).
--
-- Adds and fixes:
--   1. Reply target column (idempotent backfill for older projects)
--   2. Emoji reactions JSONB column + toggle_message_reaction() RPC
--   3. Read receipts (status, read_at) + mark_messages_delivered/read() RPCs
--   4. Message editing (is_edited, edited_at)
--   5. Sender UPDATE policy + grants so "Delete for Everyone" / edit work
--   6. Update guard trigger so clients can only change safe columns
--   7. Realtime publication + REPLICA IDENTITY FULL for live UPDATE events
--
-- The script is idempotent: safe to run more than once.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Schema
-- ----------------------------------------------------------------------------
alter table public.messages
  add column if not exists reply_to_id uuid references public.messages (id) on delete set null,
  add column if not exists reactions jsonb not null default '{}'::jsonb,
  add column if not exists status text not null default 'sent',
  add column if not exists read_at timestamptz,
  add column if not exists is_edited boolean not null default false,
  add column if not exists edited_at timestamptz;

-- Normalize any rows created while a column was nullable (defensive).
update public.messages set reactions = '{}'::jsonb where reactions is null;
update public.messages set status = 'sent' where status is null;
update public.messages set is_edited = false where is_edited is null;

alter table public.messages
  alter column reactions set default '{}'::jsonb,
  alter column reactions set not null,
  alter column status set default 'sent',
  alter column status set not null,
  alter column is_edited set default false,
  alter column is_edited set not null;

create index if not exists messages_reply_to_id_idx
  on public.messages (reply_to_id);

create index if not exists messages_unread_receiver_idx
  on public.messages (receiver_id, sender_id)
  where status <> 'read';

-- Re-create the value constraints idempotently.
alter table public.messages drop constraint if exists messages_status_check;
alter table public.messages
  add constraint messages_status_check
  check (status in ('sent', 'delivered', 'read'));

alter table public.messages drop constraint if exists messages_reactions_object_check;
alter table public.messages
  add constraint messages_reactions_object_check
  check (jsonb_typeof(reactions) = 'object');


-- ----------------------------------------------------------------------------
-- 2. Update guard trigger
-- ----------------------------------------------------------------------------
-- Direct PostgREST updates run as `authenticated`; SECURITY DEFINER RPCs run
-- as their owner (`postgres`). Clients may update their own message content
-- (edit / delete-for-everyone) and edit metadata, but reactions, delivery
-- status and read receipts can only be changed by the RPCs below.
create or replace function public.guard_client_message_updates()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if new.id is distinct from old.id
      or new.sender_id is distinct from old.sender_id
      or new.receiver_id is distinct from old.receiver_id
      or new.created_at is distinct from old.created_at
      or new.reply_to_id is distinct from old.reply_to_id
      or new.reactions is distinct from old.reactions
      or new.status is distinct from old.status
      or new.read_at is distinct from old.read_at
    then
      raise exception 'Only message content can be updated directly'
        using errcode = '42501';
    end if;

    if (new.is_edited is distinct from old.is_edited
        or new.edited_at is distinct from old.edited_at)
       and new.is_edited is not true
    then
      raise exception 'Invalid edit metadata' using errcode = '22023';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists guard_client_message_updates on public.messages;
create trigger guard_client_message_updates
  before update on public.messages
  for each row
  execute function public.guard_client_message_updates();


-- ----------------------------------------------------------------------------
-- 3. Row Level Security policies + grants
-- ----------------------------------------------------------------------------
-- Fix for "Could not delete for everyone": senders can update their own rows.
-- The trigger above limits which columns a sender can change directly.
drop policy if exists "Senders can update their own messages" on public.messages;
create policy "Senders can update their own messages"
  on public.messages
  for update
  to authenticated
  using (auth.uid() = sender_id)
  with check (auth.uid() = sender_id);

-- Keep delete policy in sync with supabase_setup.sql (used by "Clear chat").
drop policy if exists "Participants can delete their messages" on public.messages;
create policy "Participants can delete their messages"
  on public.messages
  for delete
  to authenticated
  using (sender_id = auth.uid() or receiver_id = auth.uid());

revoke all on public.messages from anon;
grant select, insert, update, delete on public.messages to authenticated;


-- ----------------------------------------------------------------------------
-- 4. Emoji reactions RPC
-- ----------------------------------------------------------------------------
-- Atomically toggles auth.uid() in reactions[emoji] for a message the caller
-- participates in. Removes the emoji key entirely when its array becomes empty.
-- Returns the updated reactions object: {"👍": ["uuid1", "uuid2"]}
create or replace function public.toggle_message_reaction(msg_id uuid, emoji text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_reactions jsonb;
  v_list jsonb;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  if emoji is null or char_length(emoji) = 0 or char_length(emoji) > 32 then
    raise exception 'Invalid emoji' using errcode = '22023';
  end if;

  select coalesce(reactions, '{}'::jsonb)
    into v_reactions
    from public.messages
   where id = msg_id
     and (sender_id = v_uid or receiver_id = v_uid)
     for update;

  if not found then
    raise exception 'Message not found' using errcode = 'P0002';
  end if;

  if jsonb_typeof(v_reactions -> emoji) is distinct from 'array' then
    v_list := '[]'::jsonb;
  else
    v_list := v_reactions -> emoji;
  end if;

  if exists (
    select 1
      from jsonb_array_elements_text(v_list) as elem(value)
     where elem.value = v_uid::text
  ) then
    -- Remove the caller's id; drop the emoji key if no reactions remain.
    select coalesce(jsonb_agg(elem.value), '[]'::jsonb)
      into v_list
      from jsonb_array_elements_text(v_list) as elem(value)
     where elem.value <> v_uid::text;

    if jsonb_array_length(v_list) = 0 then
      v_reactions := v_reactions - emoji;
    else
      v_reactions := jsonb_set(v_reactions, array[emoji], v_list, true);
    end if;
  else
    v_list := v_list || to_jsonb(v_uid::text);
    v_reactions := jsonb_set(v_reactions, array[emoji], v_list, true);
  end if;

  update public.messages
     set reactions = v_reactions
   where id = msg_id
   returning reactions into v_reactions;

  return v_reactions;
end;
$$;

revoke all on function public.toggle_message_reaction(uuid, text) from public, anon;
grant execute on function public.toggle_message_reaction(uuid, text) to authenticated;


-- ----------------------------------------------------------------------------
-- 5. Read receipts RPCs
-- ----------------------------------------------------------------------------
-- Recipients mark incoming messages from one peer as delivered/read.
-- SECURITY DEFINER lets the recipient update status/read_at without granting
-- them a broad UPDATE policy on the messages table.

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

  if p_peer_id is null or p_peer_id = v_uid then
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

  if p_peer_id is null or p_peer_id = v_uid then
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

revoke all on function public.mark_messages_delivered(uuid) from public, anon;
revoke all on function public.mark_messages_read(uuid) from public, anon;
grant execute on function public.mark_messages_delivered(uuid) to authenticated;
grant execute on function public.mark_messages_read(uuid) to authenticated;


-- ----------------------------------------------------------------------------
-- 6. Realtime
-- ----------------------------------------------------------------------------
-- Make sure UPDATE events (reactions, read receipts, edits, soft-deletes) are
-- published. REPLICA IDENTITY FULL lets Realtime evaluate RLS and deliver the
-- complete old/new row for UPDATE events.
alter table public.messages replica identity full;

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

-- Ask PostgREST to pick up the new columns and functions immediately.
notify pgrst, 'reload schema';


-- ----------------------------------------------------------------------------
-- Verification (optional — run manually)
-- ----------------------------------------------------------------------------
-- select column_name, data_type, column_default
--   from information_schema.columns
--  where table_schema = 'public' and table_name = 'messages'
--  order by ordinal_position;
--
-- select tablename, policyname, cmd, qual, with_check
--   from pg_policies
--  where schemaname = 'public' and tablename = 'messages';
--
-- select proname, prosecdef, proacl
--   from pg_proc
--  where pronamespace = 'public'::regnamespace
--    and proname in ('toggle_message_reaction', 'mark_messages_delivered', 'mark_messages_read');
