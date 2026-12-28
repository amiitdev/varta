import { removeOutboxEntriesForPeer } from './outbox';
import { supabase } from './supabase';

export interface ChatPrefs {
  /** peerId -> ISO timestamp; messages at or before this are hidden for me only. */
  clears: Record<string, string>;
  /** Individual message ids hidden for me only. */
  hiddenMessageIds: string[];
  /** Message ids pinned for me only (shown in a banner at the top of the chat). */
  pinnedMessageIds: string[];
  /** Message ids starred for me only. */
  starredMessageIds: string[];
  /** Automatically translate incoming text messages into translateLanguage. */
  autoTranslate: boolean;
  /** Target language code for translation (e.g. 'en', 'hi'). */
  translateLanguage: string | null;
}

type UserLike = { user_metadata?: Record<string, unknown> } | null | undefined;

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === 'string').slice(-500)
    : [];
}

export function readChatPrefs(user: UserLike): ChatPrefs {
  const meta = user?.user_metadata ?? {};
  const rawClears = meta.chat_clears;
  const clears: Record<string, string> = {};
  if (rawClears && typeof rawClears === 'object' && !Array.isArray(rawClears)) {
    for (const [key, value] of Object.entries(rawClears as Record<string, unknown>)) {
      if (typeof value === 'string') clears[key] = value;
    }
  }
  return {
    clears,
    hiddenMessageIds: stringArray(meta.hidden_messages),
    pinnedMessageIds: stringArray(meta.pinned_messages),
    starredMessageIds: stringArray(meta.starred_messages),
    autoTranslate: meta.auto_translate === true,
    translateLanguage: typeof meta.translate_language === 'string' ? meta.translate_language : null,
  };
}

export function isMessageHiddenForMe(
  message: { id: string; created_at: string },
  peerId: string | null | undefined,
  prefs: ChatPrefs,
): boolean {
  if (prefs.hiddenMessageIds.includes(message.id)) return true;
  if (!peerId) return false;
  const clearedAt = prefs.clears[peerId];
  if (!clearedAt) return false;
  const clearedMs = Date.parse(clearedAt);
  const messageMs = Date.parse(message.created_at);
  return !Number.isNaN(clearedMs) && !Number.isNaN(messageMs) && messageMs <= clearedMs;
}

export async function saveChatPrefs(prefs: ChatPrefs): Promise<void> {
  const { error } = await supabase.auth.updateUser({
    data: {
      chat_clears: prefs.clears,
      hidden_messages: prefs.hiddenMessageIds,
      pinned_messages: prefs.pinnedMessageIds,
      starred_messages: prefs.starredMessageIds,
      auto_translate: prefs.autoTranslate,
      translate_language: prefs.translateLanguage,
    },
  });
  if (error) throw error;
}

/**
 * Clears a conversation for this device: hides every message up to `clearedAt`
 * and discards any queued offline messages for that peer, so the next message
 * starts a brand-new conversation from the top of the chat UI.
 */
export async function clearChatForPeer(
  prefs: ChatPrefs,
  peerId: string,
): Promise<string> {
  const clearedAt = new Date().toISOString();
  await saveChatPrefs({ ...prefs, clears: { ...prefs.clears, [peerId]: clearedAt } });
  await removeOutboxEntriesForPeer(peerId);
  return clearedAt;
}
