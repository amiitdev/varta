// Supabase Edge Function: admin-users
//
// Admin-only user management. Every request is authenticated with the caller's
// Supabase access token, then checked against public.app_admins before any
// service-role operation runs. Non-admins always receive 403.
//
// Actions (POST JSON body with `action`):
//   list        { page?, perPage?, query? }   -> { users, page, perPage, total, hasMore }
//   delete      { userId }                    -> permanently deletes auth user (+ cascade)
//   ban         { userId, banned: true }      -> bans sign-in for ~100 years
//   unban       { userId, banned: false }     -> lifts a ban
//   send-reset  { userId }                    -> emails the recovery code to the user
//   set-admin   { userId, isAdmin }           -> promote / demote an admin
//
// Every mutation is appended to public.admin_audit_log.
// Deploy with:
//   supabase functions deploy admin-users
// (JWT verification stays ON; SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are
// injected automatically by the Edge Runtime.)

import { createClient, type SupabaseClient, type User } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

const BAN_FOREVER = '876000h'; // ~100 years
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

type ProfileLite = {
  id: string;
  display_name: string | null;
  avatar_url: string | null;
  email: string | null;
  created_at: string | null;
};

type ActionBody = {
  action?: string;
  userId?: string;
  page?: number;
  perPage?: number;
  query?: string;
  isAdmin?: boolean;
  banned?: boolean;
};

type UserDto = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  createdAt: string | null;
  lastSignInAt: string | null;
  bannedUntil: string | null;
  isAdmin: boolean;
  isSelf: boolean;
};

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

function errorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return fallback;
}

function isMissingSchemaError(message: string): boolean {
  return /does not exist|schema cache|Could not find the table|Could not find the function/i.test(message);
}

function readUserId(body: ActionBody): string | null {
  const raw = typeof body.userId === 'string' ? body.userId.trim() : '';
  return UUID_PATTERN.test(raw) ? raw : null;
}

async function getAuthUser(admin: SupabaseClient, userId: string): Promise<User | null> {
  const { data, error } = await admin.auth.admin.getUserById(userId);
  if (error || !data?.user) return null;
  return data.user;
}

async function isAdminUser(admin: SupabaseClient, userId: string): Promise<boolean> {
  const { data, error } = await admin
    .from('app_admins')
    .select('user_id')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

async function logAction(
  admin: SupabaseClient,
  adminId: string,
  action: string,
  targetUserId: string | null,
  details: Record<string, unknown> = {},
): Promise<void> {
  const { error } = await admin.from('admin_audit_log').insert({
    admin_id: adminId,
    action,
    target_user_id: targetUserId,
    details,
  });
  if (error) console.error('[admin-users] audit log failed:', error.message);
}

function toDto(user: User, profile: ProfileLite | null, isAdmin: boolean, isSelf: boolean): UserDto {
  const email = user.email ?? profile?.email ?? '';
  const displayName =
    profile?.display_name?.trim() || (email ? email.split('@')[0] : '') || 'User';
  return {
    id: user.id,
    email,
    displayName,
    avatarUrl: profile?.avatar_url ?? null,
    createdAt: profile?.created_at ?? user.created_at ?? null,
    lastSignInAt: user.last_sign_in_at ?? null,
    bannedUntil: user.banned_until ?? null,
    isAdmin,
    isSelf,
  };
}

async function listUsers(
  admin: SupabaseClient,
  body: ActionBody,
  callerId: string,
): Promise<Response> {
  const page = Math.max(1, Math.floor(Number(body.page) || 1));
  const perPage = Math.min(50, Math.max(1, Math.floor(Number(body.perPage) || 20)));
  const query = typeof body.query === 'string' ? body.query.trim() : '';

  const { data: adminRows, error: adminListError } = await admin
    .from('app_admins')
    .select('user_id');
  if (adminListError) throw adminListError;
  const adminIds = new Set((adminRows ?? []).map((row) => row.user_id as string));

  if (query) {
    // Keep PostgREST's `or` filter syntax intact: strip wildcards / separators.
    const escaped = query.replace(/[%_,()*\\]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!escaped) return json({ error: 'Search query is empty' }, 400);

    const from = (page - 1) * perPage;
    const { data: profiles, error: profileError, count } = await admin
      .from('profiles')
      .select('id, display_name, avatar_url, email, created_at', { count: 'exact' })
      .or(`display_name.ilike.%${escaped}%,email.ilike.%${escaped}%`)
      .order('created_at', { ascending: false })
      .range(from, from + perPage - 1);
    if (profileError) throw profileError;

    const profileRows = (profiles ?? []) as ProfileLite[];
    const authUsers = await Promise.all(
      profileRows.map(async (profile) => {
        const user = await getAuthUser(admin, profile.id);
        return user ? toDto(user, profile, adminIds.has(user.id), user.id === callerId) : null;
      }),
    );
    const users = authUsers.filter((user): user is UserDto => user !== null);
    const total = typeof count === 'number' ? count : users.length;
    return json({ ok: true, users, page, perPage, total, hasMore: from + perPage < total });
  }

  const { data: listData, error: listError } = await admin.auth.admin.listUsers({ page, perPage });
  if (listError) throw listError;

  const authUsers = listData?.users ?? [];
  const total = typeof listData?.total === 'number' ? listData.total : authUsers.length;

  const profileById = new Map<string, ProfileLite>();
  if (authUsers.length > 0) {
    const { data: profiles, error: profileError } = await admin
      .from('profiles')
      .select('id, display_name, avatar_url, email, created_at')
      .in(
        'id',
        authUsers.map((user) => user.id),
      );
    if (profileError) throw profileError;
    for (const profile of (profiles ?? []) as ProfileLite[]) {
      profileById.set(profile.id, profile);
    }
  }

  const users = authUsers.map((user) =>
    toDto(user, profileById.get(user.id) ?? null, adminIds.has(user.id), user.id === callerId),
  );
  return json({ ok: true, users, page, perPage, total, hasMore: page * perPage < total });
}

async function handleDelete(
  admin: SupabaseClient,
  callerId: string,
  body: ActionBody,
): Promise<Response> {
  const userId = readUserId(body);
  if (!userId) return json({ error: 'A valid userId is required.' }, 400);
  if (userId === callerId) {
    return json({ error: 'You cannot delete your own account from the admin panel.' }, 400);
  }
  const target = await getAuthUser(admin, userId);
  if (!target) return json({ error: 'User not found.' }, 404);
  if (await isAdminUser(admin, userId)) {
    return json({ error: 'Remove admin access before deleting this account.' }, 400);
  }

  const { error } = await admin.auth.admin.deleteUser(userId);
  if (error) return json({ error: error.message }, 500);

  await logAction(admin, callerId, 'delete', userId, { email: target.email ?? null });
  return json({ ok: true });
}

async function handleBan(
  admin: SupabaseClient,
  callerId: string,
  body: ActionBody,
): Promise<Response> {
  const userId = readUserId(body);
  if (!userId) return json({ error: 'A valid userId is required.' }, 400);
  const banned = body.banned === true;
  if (userId === callerId) {
    return json({ error: 'You cannot ban your own account.' }, 400);
  }
  const target = await getAuthUser(admin, userId);
  if (!target) return json({ error: 'User not found.' }, 404);
  if (banned && (await isAdminUser(admin, userId))) {
    return json({ error: 'Admins cannot be banned. Remove admin access first.' }, 400);
  }

  const { error } = await admin.auth.admin.updateUserById(userId, {
    ban_duration: banned ? BAN_FOREVER : 'none',
  });
  if (error) return json({ error: error.message }, 500);

  await logAction(admin, callerId, banned ? 'ban' : 'unban', userId, {
    email: target.email ?? null,
  });
  return json({ ok: true });
}

async function handleSendReset(
  admin: SupabaseClient,
  callerId: string,
  body: ActionBody,
): Promise<Response> {
  const userId = readUserId(body);
  if (!userId) return json({ error: 'A valid userId is required.' }, 400);
  const target = await getAuthUser(admin, userId);
  if (!target) return json({ error: 'User not found.' }, 404);
  if (!target.email) return json({ error: 'This account has no email address.' }, 400);

  const { error } = await admin.auth.resetPasswordForEmail(target.email);
  if (error) return json({ error: error.message }, 500);

  await logAction(admin, callerId, 'send-reset', userId, { email: target.email });
  return json({ ok: true, email: target.email });
}

async function handleSetAdmin(
  admin: SupabaseClient,
  callerId: string,
  body: ActionBody,
): Promise<Response> {
  const userId = readUserId(body);
  if (!userId) return json({ error: 'A valid userId is required.' }, 400);
  const makeAdmin = body.isAdmin === true;
  if (userId === callerId) {
    return json({ error: 'You cannot change your own admin access.' }, 400);
  }
  const target = await getAuthUser(admin, userId);
  if (!target) return json({ error: 'User not found.' }, 404);

  if (makeAdmin) {
    const { error } = await admin
      .from('app_admins')
      .upsert({ user_id: userId }, { onConflict: 'user_id', ignoreDuplicates: true });
    if (error) return json({ error: error.message }, 500);
  } else {
    const { count, error: countError } = await admin
      .from('app_admins')
      .select('user_id', { count: 'exact', head: true });
    if (countError) return json({ error: countError.message }, 500);
    if ((count ?? 0) <= 1) {
      return json({ error: 'Cannot remove the last admin.' }, 400);
    }
    const { error } = await admin.from('app_admins').delete().eq('user_id', userId);
    if (error) return json({ error: error.message }, 500);
  }

  await logAction(admin, callerId, makeAdmin ? 'promote-admin' : 'demote-admin', userId, {
    email: target.email ?? null,
  });
  return json({ ok: true });
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const authHeader = request.headers.get('Authorization') ?? '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return json({ error: 'Missing access token' }, 401);

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: userData, error: userError } = await admin.auth.getUser(token);
  if (userError || !userData.user) {
    return json({ error: 'Invalid or expired session' }, 401);
  }
  const caller = userData.user;

  // Caller must be in public.app_admins (service-role read, never client-side).
  const { data: adminRow, error: adminError } = await admin
    .from('app_admins')
    .select('user_id')
    .eq('user_id', caller.id)
    .maybeSingle();
  if (adminError) {
    const hint = isMissingSchemaError(adminError.message)
      ? ' Run supabase_admin_migration.sql first.'
      : '';
    return json({ error: `${adminError.message}${hint}` }, 500);
  }
  if (!adminRow) return json({ error: 'Admin access required' }, 403);

  let body: ActionBody;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return json({ error: 'Invalid JSON body' }, 400);
    }
    body = parsed as ActionBody;
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  try {
    switch (typeof body.action === 'string' ? body.action : '') {
      case 'list':
        return await listUsers(admin, body, caller.id);
      case 'delete':
        return await handleDelete(admin, caller.id, body);
      case 'ban':
      case 'unban':
        return await handleBan(admin, caller.id, body);
      case 'send-reset':
        return await handleSendReset(admin, caller.id, body);
      case 'set-admin':
        return await handleSetAdmin(admin, caller.id, body);
      default:
        return json({ error: 'Unknown action' }, 400);
    }
  } catch (unexpected) {
    const message = errorMessage(unexpected, 'Admin request failed.');
    if (isMissingSchemaError(message)) {
      return json({ error: `${message} Run supabase_admin_migration.sql first.` }, 500);
    }
    return json({ error: message }, 500);
  }
});
