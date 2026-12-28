import { isMessageHiddenForMe, readChatPrefs } from './chatPrefs';
import { getExistingCachedMediaUri } from './mediaCache';
import { parseMessageContent } from './messageContent';
import { supabase } from './supabase';
import type { MediaType, Message } from './types';

export interface SharedMediaItem {
  id: string;
  mediaUrl: string;
  mediaType: MediaType;
  createdAt: string;
  senderId: string;
  content: string | null;
}

const MEDIA_LIMIT = 300;

/**
 * Loads images & videos exchanged in the 1-on-1 chat with `peerId`, newest
 * first. Applies the same visibility rules as the chat screen (soft-deletes,
 * "delete for me" / cleared chat preferences and blocks) so the contact-info
 * gallery never shows media the user can no longer see in the conversation.
 */
export async function fetchSharedMedia(
  me: string,
  peerId: string,
  prefs = readChatPrefs(null),
): Promise<SharedMediaItem[]> {
  const { data, error } = await supabase
    .from('messages')
    .select('*')
    .or(
      `and(sender_id.eq.${me},receiver_id.eq.${peerId}),and(sender_id.eq.${peerId},receiver_id.eq.${me})`,
    )
    .not('media_url', 'is', null)
    .order('created_at', { ascending: false })
    .limit(MEDIA_LIMIT);

  if (error) throw error;
  return toSharedMediaItems((data ?? []) as Message[], peerId, prefs);
}

/** Applies the chat's visibility rules to raw message rows. */
export function toSharedMediaItems(
  rows: Message[],
  peerId: string,
  prefs = readChatPrefs(null),
): SharedMediaItem[] {
  const result: SharedMediaItem[] = [];
  for (const message of rows) {
    if (!message.media_url || !message.media_type) continue;
    if (parseMessageContent(message.content).isDeleted) continue;
    if (isMessageHiddenForMe(message, peerId, prefs)) continue;
    result.push({
      id: message.id,
      mediaUrl: message.media_url,
      mediaType: message.media_type,
      createdAt: message.created_at,
      senderId: message.sender_id,
      content: message.content,
    });
  }
  return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Prefer the locally cached file when available, otherwise stream the URL. */
export function sharedMediaDisplayUri(item: SharedMediaItem): string {
  return getExistingCachedMediaUri(item.mediaUrl) ?? item.mediaUrl;
}

/** True when this media message belongs to the signed-in user. */
export function isOwnSharedMedia(item: SharedMediaItem, me: string | null): boolean {
  return Boolean(me && item.senderId === me);
}
