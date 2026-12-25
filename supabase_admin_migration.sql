-- ============================================================================
-- Varta — Admin role, audit log & recovery helpers
-- ============================================================================
-- Run this file once in Supabase Dashboard -> SQL Editor -> Run.
-- Requires supabase_setup.sql to have been applied first (public.profiles).
--
-- What it creates:
--   * public.app_admins        — allow-list of admin user ids (clients cannot read/write)
--   * public.is_admin()        — returns true when the CALLER is an admin (for RLS / UI)
--   * public.admin_audit_log   — append-only record of admin actions (service role only)
--
-- After running this file, bootstrap your first admin (replace the email):
--   insert into public.app_admins (user_id)
--   select id from auth.users where email = 'you@example.com'
--   on conflict (user_id) do nothing;
--
-- Admin operations (list/delete/ban/send reset/promote/demote) live in the
-- `admin-users` Edge Function, which uses the service role key after checking
-- that the caller's JWT belongs to public.app_admins.
-- ============================================================================


-- ----------------------------------------------------------------------------
-- 1. ADMIN ALLOW-LIST
-- ----------------------------------------------------------------------------
create table if not exists public.app_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.app_admins enable row level security;

-- No policies on purpose: only the service role (Edge Functions / SQL Editor)
-- may touch this table. Clients go through public.is_admin() instead.
revoke all on public.app_admins from public, anon, authenticated;


-- ----------------------------------------------------------------------------
-- 2. IS_ADMIN() — always evaluates the caller, never an arbitrary user id
-- ----------------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.app_admins
    where user_id = auth.uid()
  );
$$;

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;


-- ----------------------------------------------------------------------------
-- 3. ADMIN AUDIT LOG
-- ----------------------------------------------------------------------------
create table if not exists public.admin_audit_log (
  id bigint generated always as identity primary key,
  admin_id uuid references auth.users (id) on delete set null,
  action text not null,
  target_user_id uuid,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.admin_audit_log enable row level security;

create index if not exists admin_audit_log_created_at_idx
  on public.admin_audit_log (created_at desc);

-- Written/read only by Edge Functions using the service role. Read policy for
-- admins is intentionally omitted so the log cannot be tampered with client-side.
revoke all on public.admin_audit_log from public, anon, authenticated;
