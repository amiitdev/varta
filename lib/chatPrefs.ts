import { supabase } from './supabase';

export interface ChatPrefs {
  /** peerId -> ISO timestamp; messages at or before this are hidden for me only. */
  clears: Record<string, string>;
  /** Individual message ids hidden for me only. */
  hiddenMessageIds: string[];
}

type UserLike = { user_metadata?: Record<string, unknown> } | null | undefined;

export function readChatPrefs(user: UserLike): ChatPrefs {
  const meta = user?.user_metadata ?? {};
  const rawClears = meta.chat_clears;
  const clears: Record<string, string> = {};
  if (rawClears && typeof rawClears === 'object' && !Array.isArray(rawClears)) {
    for (const [key, value] of Object.entries(rawClears as Record<string, unknown>)) {
      if (typeof value === 'string') clears[key] = value;
    }
  }
  const rawHidden = meta.hidden_messages;
  const hiddenMessageIds = Array.isArray(rawHidden)
    ? rawHidden.filter((id): id is string => typeof id === 'string')
    : [];
  return { clears, hiddenMessageIds };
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
    },
  });
  if (error) throw error;
}
