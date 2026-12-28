// Supabase Edge Function: livekit-token
//
// Mints a short-lived LiveKit Cloud access token for a participant of a call.
// The LiveKit API secret NEVER leaves the server:
//   - verifies the caller's Supabase session via the Auth server
//   - loads the call with the service-role client and checks participation
//   - signs an HS256 LiveKit JWT with the room-scoped video grant
//
// Required LiveKit configuration (either Supabase Edge Function secrets
// LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET, or the private
// public.app_config table readable only by the service role):
//   LIVEKIT_URL=wss://<your-project>.livekit.cloud
//   LIVEKIT_API_KEY=<key>
//   LIVEKIT_API_SECRET=<secret>
//
// Deploy with JWT verification ON (default):
//   supabase functions deploy livekit-token
//
// Request:  POST { "callId": "<calls.id>" }
// Response: { token, url, roomName, identity, call }

import { createClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const LIVEKIT_URL = (Deno.env.get('LIVEKIT_URL') ?? '').replace(/\/+$/, '');
const LIVEKIT_API_KEY = Deno.env.get('LIVEKIT_API_KEY') ?? '';
const LIVEKIT_API_SECRET = Deno.env.get('LIVEKIT_API_SECRET') ?? '';

const TOKEN_TTL_SECONDS = 60 * 60 * 2; // 2-hour room token

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

type CallRow = {
  id: string;
  caller_id: string;
  callee_id: string;
  room_name: string;
  kind: 'voice' | 'video';
  status: string;
  created_at: string;
  answered_at: string | null;
  ended_at: string | null;
};

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

function base64Url(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function signLiveKitJwt(payload: Record<string, unknown>, secret: string): Promise<string> {
  const header = { alg: 'HS256', typ: 'JWT' };
  const unsigned = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(payload))}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(unsigned));
  return `${unsigned}.${base64Url(new Uint8Array(signature))}`;
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405);
  }

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return json({ error: 'Server auth is not configured.' }, 500);
  }

  // 1. Verify the Supabase access token with the Auth server.
  const authHeader = request.headers.get('Authorization') ?? '';
  const accessToken = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!accessToken) {
    return json({ error: 'Missing Authorization header.' }, 401);
  }

  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // LiveKit config: environment secrets take precedence; the private
  // app_config table (service-role only, RLS with no policies) is a fallback
  // so credentials can be rotated without redeploying this function.
  let livekitUrl = LIVEKIT_URL;
  let livekitApiKey = LIVEKIT_API_KEY;
  let livekitApiSecret = LIVEKIT_API_SECRET;
  if (!livekitUrl || !livekitApiKey || !livekitApiSecret) {
    const { data: rows, error: configError } = await admin
      .from('app_config')
      .select('key, value')
      .in('key', ['livekit_url', 'livekit_api_key', 'livekit_api_secret']);
    if (configError) {
      console.error('[livekit-token] config lookup failed:', configError.message);
    }
    const config = new Map((rows ?? []).map((row) => [row.key as string, row.value as string]));
    livekitUrl = livekitUrl || (config.get('livekit_url') ?? '');
    livekitApiKey = livekitApiKey || (config.get('livekit_api_key') ?? '');
    livekitApiSecret = livekitApiSecret || (config.get('livekit_api_secret') ?? '');
    livekitUrl = livekitUrl.replace(/\/+$/, '');
  }

  if (!livekitUrl || !livekitApiKey || !livekitApiSecret) {
    return json(
      { error: 'Calling is not configured yet. Add LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET to Supabase Edge Function secrets.' },
      503,
    );
  }

  const { data: userData, error: userError } = await admin.auth.getUser(accessToken);
  const user = userData?.user;
  if (userError || !user) {
    return json({ error: 'Invalid or expired session.' }, 401);
  }

  // 2. Validate the request body.
  let body: { callId?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  const callId = typeof body.callId === 'string' ? body.callId.trim() : '';
  if (!callId) {
    return json({ error: 'callId is required.' }, 400);
  }

  // 3. Load the call and verify the caller participates in it.
  const { data: callData, error: callError } = await admin
    .from('calls')
    .select('*')
    .eq('id', callId)
    .maybeSingle();

  if (callError) {
    console.error('[livekit-token] call lookup failed:', callError.message);
    return json({ error: 'Could not load this call.' }, 500);
  }
  const call = callData as CallRow | null;
  if (!call) {
    return json({ error: 'Call not found.' }, 404);
  }

  const isCaller = call.caller_id === user.id;
  const isCallee = call.callee_id === user.id;
  if (!isCaller && !isCallee) {
    return json({ error: 'You are not a participant in this call.' }, 403);
  }

  // Server-enforced chat permission: no LiveKit room token without an accepted
  // chat request and an unblocked pair (migration #9).
  const { data: allowed, error: permissionError } = await admin.rpc('can_chat_between', {
    p_user_a: call.caller_id,
    p_user_b: call.callee_id,
  });
  if (!permissionError && allowed !== true) {
    return json({ error: 'An accepted chat request is required before calling.' }, 403);
  }

  // The caller may join while ringing (waiting room experience); the callee
  // may only join after accepting. Finished calls can never be joined.
  if (call.status !== 'ringing' && call.status !== 'accepted') {
    return json({ error: `This call is ${call.status}.` }, 409);
  }
  if (isCallee && call.status !== 'accepted') {
    return json({ error: 'Accept the call before joining.' }, 409);
  }

  // 4. Fetch the participant's profile for display name / avatar metadata.
  const { data: profile } = await admin
    .from('profiles')
    .select('display_name, email, avatar_url')
    .eq('id', user.id)
    .maybeSingle();

  const displayName =
    (profile?.display_name as string | null | undefined)?.trim() ||
    (profile?.email as string | null | undefined)?.split('@')[0] ||
    (isCaller ? 'Caller' : 'Guest');

  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: livekitApiKey,
    sub: user.id,
    name: displayName,
    nbf: now - 10,
    iat: now,
    exp: now + TOKEN_TTL_SECONDS,
    metadata: JSON.stringify({ avatarUrl: profile?.avatar_url ?? null }),
    video: {
      roomJoin: true,
      room: call.room_name,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
      canUpdateOwnMetadata: true,
    },
  };

  const token = await signLiveKitJwt(payload, livekitApiSecret);

  return json({
    token,
    url: livekitUrl,
    roomName: call.room_name,
    identity: user.id,
    call,
  });
});
