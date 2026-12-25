-- ============================================================================
-- Expo Chat — Voice & Video Calling (v1.0.0)
-- ============================================================================
-- Adds the `calls` table, strict RLS, state-transition RPC and Realtime
-- publication used by the in-app calling feature (LiveKit Cloud + Supabase).
--
-- Safe to re-run on an existing project. Apply after supabase_setup.sql and
-- supabase_features_migration.sql.
-- ============================================================================

-- Service-role-only config fallback used by the livekit-token Edge Function
-- when LIVEKIT_* are not present in Edge Function secrets. RLS is enabled with
-- no policies and anon/authenticated privileges are revoked, so clients can
-- never read these values; the Edge Function uses the service role.
create table if not exists public.app_config (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
alter table public.app_config enable row level security;
revoke all on table public.app_config from anon, authenticated;
revoke all on table public.app_config from public;

create table if not exists public.calls (
  id uuid primary key default gen_random_uuid(),
  caller_id uuid not null references public.profiles(id) on delete cascade,
  callee_id uuid not null references public.profiles(id) on delete cascade,
  room_name text not null unique,
  kind text not null check (kind in ('voice', 'video')),
  status text not null default 'ringing' check (
    status in ('ringing', 'accepted', 'declined', 'declined_busy', 'cancelled', 'ended', 'missed')
  ),
  created_at timestamptz not null default now(),
  answered_at timestamptz,
  ended_at timestamptz,
  constraint calls_distinct_participants check (caller_id <> callee_id)
);

create index if not exists calls_caller_created_idx
  on public.calls (caller_id, created_at desc);
create index if not exists calls_callee_created_idx
  on public.calls (callee_id, created_at desc);

alter table public.calls enable row level security;
alter table public.calls replica identity full;

-- Realtime delivers INSERT/UPDATE rows to the callee's global incoming-call
-- listener and to the active call screen.
do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'calls'
  ) then
    alter publication supabase_realtime add table public.calls;
  end if;
end
$$;

-- Participants can read their own calls and start new ringing calls as
-- themselves. Updates (accept/decline/cancel/end/missed) go through the
-- security-definer RPC below, so there is no client UPDATE/DELETE policy.
drop policy if exists "calls_select_participants" on public.calls;
create policy "calls_select_participants"
  on public.calls
  for select
  to authenticated
  using (auth.uid() = caller_id or auth.uid() = callee_id);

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
  );

-- Atomic, role-aware call state machine.
--   ringing  -> accepted   (callee only; no other accepted call)
--   ringing  -> declined  (callee), declined_busy (callee), missed (either)
--   ringing  -> cancelled (caller)
--   accepted -> ended     (either participant)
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
    -- A callee can only be in one accepted call at a time.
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

-- Retain call metadata for 30 days alongside the existing messages purge.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule(
      'purge-old-calls',
      '15 3 * * *',
      $cron$delete from public.calls where created_at < now() - interval '30 days'$cron$
    );
  end if;
exception
  when others then
    raise notice 'purge-old-calls not scheduled: %', sqlerrm;
end
$$;
