// Supabase Edge Function: delete-account
//
// Permanently deletes the calling user's account and all associated data.
// The client sends its own Supabase access token in the Authorization header.
// Because `profiles` is referenced by `messages`, `calls` and `push_tokens`
// with ON DELETE CASCADE, removing the auth user wipes the profile, messages,
// call history and device push tokens in one step.
//
// Deploy with:
//   supabase functions deploy delete-account
// (JWT verification stays ON; SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are
// injected automatically by the Edge Runtime.)

import { createClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (request) => {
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

  const userId = userData.user.id;

  // Best-effort cleanup of device tokens before the cascade removes them.
  await admin.from('push_tokens').delete().eq('user_id', userId);

  const { error: deleteError } = await admin.auth.admin.deleteUser(userId);
  if (deleteError) {
    return json({ error: deleteError.message }, 500);
  }

  return json({ ok: true });
});
