-- ============================================================================
-- Expo Chat — Privacy, Blue Ticks & Message Notifications
-- ============================================================================
-- Run once in: Supabase Dashboard -> SQL Editor -> New query -> Run
-- Apply after supabase_setup.sql, supabase_features_migration.sql and
-- supabase_calls_migration.sql. Safe to re-run.
--
-- Adds:
--   1. Profile privacy preferences (avatar visibility + exceptions,
--      hide_email, notifications_enabled, blue_ticks)
--   2. profile_directory view + get_visible_avatars() RPC so avatar and email
--      privacy are enforced on the server, not only in the client
--   3. push_tokens table (RLS: users manage their own device tokens)
--   4. pg_net trigger on messages INSERT -> send-message-push Edge Function
--
-- Push notification setup (one time):
--   a) Dashboard -> Integrations -> Cron (enables pg_cron) and Database ->
--      Extensions -> enable pg_net and vault (Supabase Vault).
--   b) Store two secrets in Vault (SQL Editor):
--        insert into vault.secrets (name, secret) values
--          ('SUPABASE_URL', 'https://YOUR_PROJECT_REF.supabase.co'),
--          ('PUSH_FUNCTION_SECRET', 'a-long-random-string');
--   c) Set the same secret for the Edge Function:
--        supabase secrets set PUSH_FUNCTION_SECRET=a-long-random-string
--      (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected automatically.)
--   d) Deploy:
--        supabase functions deploy send-message-push --no-verify-jwt
--   e) In app.json / eas.json make sure expo-notifications is configured and
--      a projectId (EAS project ID) is available for push tokens.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Profile preferences
-- ----------------------------------------------------------------------------
alter table public.profiles
  add column if not exists avatar_visibility text not null default 'everyone'
    check (avatar_visibility in ('everyone', 'nobody')),
  add column if not exists avatar_exceptions uuid[] not null default '{}'::uuid[],
  add column if not exists hide_email boolean not null default true,
  add column if not exists notifications_enabled boolean not null default true,
  add column if not exists blue_ticks boolean not null default true;

update public.profiles
   set avatar_exceptions = '{}'::uuid[]
 where avatar_exceptions is null;

alter table public.profiles
  alter column avatar_exceptions set not null;


-- Server-enforced directory used by all client profile reads:
--   * email is blank for other users when their `hide_email` is on (default)
--   * avatar_url is redacted based on avatar_visibility / avatar_exceptions
-- The signed-in user always sees their own real email and avatar.
create or replace view public.profile_directory with (security_invoker = false) as
select
  p.id,
  case
    when auth.uid() = p.id or coalesce(p.hide_email, true) = false then p.email
    else ''
  end as email,
  p.display_name,
  case
    when auth.uid() = p.id or p.avatar_url is null then p.avatar_url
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


-- ----------------------------------------------------------------------------
-- 2. Server-enforced profile photo visibility
-- ----------------------------------------------------------------------------
-- Returns { "<profile_id>": "<avatar_url or null>" } for the requesting user.
--   everyone + exceptions [A] -> visible to everyone except A
--   nobody   + exceptions [A] -> visible only to A
-- The owner always sees their own avatar.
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
-- 3. Device push tokens
-- ----------------------------------------------------------------------------
create table if not exists public.push_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  expo_token text not null unique,
  platform text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists push_tokens_user_id_idx
  on public.push_tokens (user_id);

alter table public.push_tokens enable row level security;

drop policy if exists "Users can read own push tokens" on public.push_tokens;
create policy "Users can read own push tokens"
  on public.push_tokens
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own push tokens" on public.push_tokens;
create policy "Users can insert own push tokens"
  on public.push_tokens
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own push tokens" on public.push_tokens;
create policy "Users can update own push tokens"
  on public.push_tokens
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own push tokens" on public.push_tokens;
create policy "Users can delete own push tokens"
  on public.push_tokens
  for delete
  to authenticated
  using (auth.uid() = user_id);

revoke all on public.push_tokens from anon;
grant select, insert, update, delete on public.push_tokens to authenticated;


-- ----------------------------------------------------------------------------
-- 4. Notify recipient when a message is sent (pg_net -> Edge Function)
-- ----------------------------------------------------------------------------
-- Safe when pg_net/vault are not enabled yet: the trigger simply no-ops.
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

drop trigger if exists on_message_insert_push on public.messages;
create trigger on_message_insert_push
  after insert on public.messages
  for each row
  execute function public.notify_new_message();

notify pgrst, 'reload schema';
