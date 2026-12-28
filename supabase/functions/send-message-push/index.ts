// Supabase Edge Function: send-message-push
//
// Called by the `on_message_insert_push` and `on_chat_request_insert_push`
// database triggers (via pg_net). Reads the recipient's `notifications_enabled`
// flag and `push_tokens`, then delivers an Expo push notification to their
// devices — recipient only, never the sender.
//
// Required function secret:
//   supabase secrets set PUSH_FUNCTION_SECRET=<same value stored in Supabase Vault>
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected automatically.
// Deploy with:
//   supabase functions deploy send-message-push --no-verify-jwt

import { createClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const PUSH_FUNCTION_SECRET = Deno.env.get('PUSH_FUNCTION_SECRET') ?? '';
const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

type MessageRow = {
  id: string;
  sender_id: string;
  receiver_id: string;
  content: string | null;
  media_type: 'image' | 'video' | null;
};

type ChatRequestRow = {
  id: string;
  requester_id: string;
  recipient_id: string;
  status: string;
  intro_message: string | null;
  via_invite: boolean;
};

type ProfileRow = {
  id: string;
  display_name: string | null;
  email: string;
  notifications_enabled: boolean | null;
};

type PushTokenRow = {
  expo_token: string;
};

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function displayName(profile: Pick<ProfileRow, 'display_name' | 'email'> | null): string {
  return (
    profile?.display_name?.trim() ||
    profile?.email?.split('@')[0] ||
    'Someone'
  );
}

function messageBody(message: Pick<MessageRow, 'content' | 'media_type'>): string {
  const raw = message.content ?? '';
  const match = raw.match(/^\[\[msg:([^\]]+)\]\]/);
  let text = raw;
  if (match) {
    try {
      const parsed = JSON.parse(decodeURIComponent(match[1])) as { text?: unknown; isDeleted?: unknown };
      if (parsed.isDeleted === true) return 'Message deleted';
      text = typeof parsed.text === 'string' ? parsed.text : '';
    } catch {
      // Fall back to raw content.
    }
  } else {
    text = raw.replace(/^\[\[reply:[A-Za-z0-9-]+\]\]\s?/, '');
  }

  const trimmed = text.trim();
  if (trimmed) return trimmed.length > 160 ? `${trimmed.slice(0, 157)}…` : trimmed;
  if (message.media_type === 'video') return '🎬 Video';
  if (message.media_type === 'image') return '🖼️ Photo';
  return 'New message';
}

async function isBlockedPair(
  admin: ReturnType<typeof createClient>,
  userA: string,
  userB: string,
): Promise<boolean> {
  const { data: blocks } = await admin
    .from('blocks')
    .select('id')
    .or(
      `and(blocker_id.eq.${userA},blocked_id.eq.${userB}),` +
        `and(blocker_id.eq.${userB},blocked_id.eq.${userA})`,
    )
    .limit(1);
  return Boolean(blocks && blocks.length > 0);
}

async function canChat(
  admin: ReturnType<typeof createClient>,
  userA: string,
  userB: string,
): Promise<boolean> {
  const { data, error } = await admin.rpc('can_chat_between', {
    p_user_a: userA,
    p_user_b: userB,
  });
  // If the migration is not applied yet, fall back to the block check only.
  if (error) return !(await isBlockedPair(admin, userA, userB));
  return data === true;
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const auth = request.headers.get('Authorization') ?? '';
  if (!PUSH_FUNCTION_SECRET || auth !== `Bearer ${PUSH_FUNCTION_SECRET}`) {
    return json({ error: 'Unauthorized' }, 401);
  }

  let payload: { messageId?: unknown; requestId?: unknown };
  try {
    payload = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }
  const messageId = typeof payload.messageId === 'string' ? payload.messageId : '';
  const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
  if (!messageId && !requestId) return json({ error: 'Missing messageId or requestId' }, 400);

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let actorId: string;
  let recipientId: string;
  let title: string;
  let body: string;
  let data: Record<string, unknown>;

  if (requestId) {
    const { data: row, error } = await admin
      .from('chat_requests')
      .select('id, requester_id, recipient_id, status, intro_message, via_invite')
      .eq('id', requestId)
      .maybeSingle<ChatRequestRow>();
    if (error || !row) return json({ error: 'Chat request not found' }, 404);
    if (row.status !== 'pending') return json({ ok: true, skipped: 'request already answered' });

    actorId = row.requester_id;
    recipientId = row.recipient_id;
    if (await isBlockedPair(admin, actorId, recipientId)) {
      return json({ ok: true, skipped: 'blocked' });
    }

    const { data: requester } = await admin
      .from('profiles')
      .select('id, display_name, email')
      .eq('id', actorId)
      .maybeSingle<ProfileRow>();
    const name = displayName(requester ?? null);
    title = `${name} sent you a chat request`;
    const intro = row.intro_message?.trim();
    body = intro ? intro.slice(0, 160) : 'Tap to accept or decline';
    data = { peerId: actorId, requestId: row.id, screen: 'chat-request' };
  } else {
    const { data: message, error: messageError } = await admin
      .from('messages')
      .select('id, sender_id, receiver_id, content, media_type')
      .eq('id', messageId)
      .maybeSingle<MessageRow>();
    if (messageError || !message) return json({ error: 'Message not found' }, 404);

    actorId = message.sender_id;
    recipientId = message.receiver_id;
    if (!(await canChat(admin, actorId, recipientId))) {
      return json({ ok: true, skipped: 'no chat permission' });
    }

    const { data: sender } = await admin
      .from('profiles')
      .select('id, display_name, email')
      .eq('id', actorId)
      .maybeSingle<ProfileRow>();
    title = displayName(sender ?? null);
    body = messageBody(message);
    data = { peerId: actorId, messageId: message.id, screen: 'chat' };
  }

  const [{ data: recipient }, { data: tokens }] = await Promise.all([
    admin
      .from('profiles')
      .select('id, display_name, email, notifications_enabled')
      .eq('id', recipientId)
      .maybeSingle<ProfileRow>(),
    admin.from('push_tokens').select('expo_token').eq('user_id', recipientId),
  ]);

  if (!recipient || recipient.notifications_enabled === false) {
    return json({ ok: true, skipped: 'notifications disabled' });
  }

  const tokenRows = (tokens ?? []) as PushTokenRow[];
  if (tokenRows.length === 0) return json({ ok: true, skipped: 'no push tokens' });

  const expoMessages = tokenRows.map(({ expo_token }) => ({
    to: expo_token,
    sound: 'default',
    title,
    body,
    priority: 'high',
    channelId: 'varta-messages',
    data,
  }));

  try {
    const response = await fetch(EXPO_PUSH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(expoMessages),
    });
    const result = await response.text();
    return json({ ok: response.ok, sent: expoMessages.length, result }, response.ok ? 200 : 502);
  } catch (error) {
    return json(
      { error: error instanceof Error ? error.message : 'Expo push request failed' },
      502,
    );
  }
});
