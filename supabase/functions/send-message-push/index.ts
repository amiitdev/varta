// Supabase Edge Function: send-message-push
//
// Called by the `on_message_insert_push` database trigger (via pg_net) whenever
// a message is inserted. Reads the recipient's `notifications_enabled` flag and
// `push_tokens`, then delivers an Expo push notification to their devices.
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

Deno.serve(async (request) => {
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const auth = request.headers.get('Authorization') ?? '';
  if (!PUSH_FUNCTION_SECRET || auth !== `Bearer ${PUSH_FUNCTION_SECRET}`) {
    return json({ error: 'Unauthorized' }, 401);
  }

  let payload: { messageId?: unknown };
  try {
    payload = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }
  const messageId = typeof payload.messageId === 'string' ? payload.messageId : '';
  if (!messageId) return json({ error: 'Missing messageId' }, 400);

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: message, error: messageError } = await admin
    .from('messages')
    .select('id, sender_id, receiver_id, content, media_type')
    .eq('id', messageId)
    .maybeSingle<MessageRow>();
  if (messageError || !message) return json({ error: 'Message not found' }, 404);

  // Never notify either side of a block (checks both directions).
  const { data: blocks } = await admin
    .from('blocks')
    .select('id')
    .or(
      `and(blocker_id.eq.${message.sender_id},blocked_id.eq.${message.receiver_id}),` +
        `and(blocker_id.eq.${message.receiver_id},blocked_id.eq.${message.sender_id})`,
    )
    .limit(1);
  if (blocks && blocks.length > 0) {
    return json({ ok: true, skipped: 'blocked' });
  }

  const [{ data: receiver }, { data: sender }, { data: tokens }] = await Promise.all([
    admin
      .from('profiles')
      .select('id, display_name, email, notifications_enabled')
      .eq('id', message.receiver_id)
      .maybeSingle<ProfileRow>(),
    admin
      .from('profiles')
      .select('id, display_name, email')
      .eq('id', message.sender_id)
      .maybeSingle<ProfileRow>(),
    admin.from('push_tokens').select('expo_token').eq('user_id', message.receiver_id),
  ]);

  if (!receiver || receiver.notifications_enabled === false) {
    return json({ ok: true, skipped: 'notifications disabled' });
  }

  const tokenRows = (tokens ?? []) as PushTokenRow[];
  if (tokenRows.length === 0) return json({ ok: true, skipped: 'no push tokens' });

  const senderName =
    sender?.display_name?.trim() ||
    sender?.email?.split('@')[0] ||
    'Someone';
  const title = senderName;
  const body = messageBody(message);

  const expoMessages = tokenRows.map(({ expo_token }) => ({
    to: expo_token,
    sound: 'default',
    title,
    body,
    priority: 'high',
    channelId: 'varta-messages',
    data: {
      peerId: message.sender_id,
      messageId: message.id,
      screen: 'chat',
    },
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
