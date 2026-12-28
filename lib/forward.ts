import { encodeForwardedContent, parseMessageContent } from './messageContent';
import { supabase } from './supabase';
import type { MediaType, Message } from './types';

export interface ForwardPayload {
  content: string | null;
  media_url: string | null;
  media_type: MediaType | null;
}

/**
 * Builds the copied payload for a forwarded message: text (or media caption)
 * is tagged with `isForwarded`, and any reply quote is dropped so the new
 * message doesn't reference a conversation the recipient can't see.
 */
export function buildForwardPayload(message: Message): ForwardPayload | null {
  const parsed = parseMessageContent(message.content);
  if (parsed.isDeleted) return null;
  const text = parsed.text;
  if (!text && !message.media_url) return null;

  return {
    content: encodeForwardedContent(text),
    media_url: message.media_url ?? null,
    media_type: message.media_type ?? null,
  };
}

/** Forwards one message to each selected user as a fresh outgoing message. */
export async function forwardMessageToUsers(
  message: Message,
  senderId: string,
  recipientIds: string[],
): Promise<number> {
  const payload = buildForwardPayload(message);
  if (!payload) return 0;

  const unique = Array.from(new Set(recipientIds.filter((id) => Boolean(id) && id !== senderId)));
  if (unique.length === 0) return 0;

  const rows = unique.map((receiverId) => ({
    sender_id: senderId,
    receiver_id: receiverId,
    content: payload.content,
    media_url: payload.media_url,
    media_type: payload.media_type,
  }));

  const { error } = await supabase.from('messages').insert(rows);
  if (error) throw error;
  return rows.length;
}
