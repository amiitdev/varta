import AsyncStorage from '@react-native-async-storage/async-storage';
import type { MediaType, PickedAttachment, UIMessage } from './types';

const STORAGE_KEY = 'varta.outbox.v1';

export interface OutboxEntry {
  tempId: string;
  senderId: string;
  receiverId: string;
  content: string | null;
  createdAt: string;
  attachment?: PickedAttachment | null;
  mediaUrl?: string | null;
  mediaType?: MediaType | null;
}

let entries: OutboxEntry[] | null = null;
let loading: Promise<void> | null = null;

async function ensureLoaded(): Promise<void> {
  if (entries) return;
  if (!loading) {
    loading = AsyncStorage.getItem(STORAGE_KEY)
      .then((raw) => {
        try {
          const parsed = raw ? JSON.parse(raw) : [];
          entries = Array.isArray(parsed) ? (parsed as OutboxEntry[]) : [];
        } catch {
          entries = [];
        }
      })
      .catch(() => {
        entries = [];
      })
      .finally(() => {
        loading = null;
      });
  }
  await loading;
}

async function persist(): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(entries ?? []));
  } catch {
    // In-memory queue still works for this session.
  }
}

export async function getOutboxEntries(): Promise<OutboxEntry[]> {
  await ensureLoaded();
  return [...(entries ?? [])];
}

export async function enqueueOutbox(entry: OutboxEntry): Promise<void> {
  await ensureLoaded();
  if (!entries?.some((item) => item.tempId === entry.tempId)) {
    entries = [...(entries ?? []), entry];
    await persist();
  }
}

export async function removeOutboxEntry(tempId: string): Promise<void> {
  await ensureLoaded();
  entries = (entries ?? []).filter((item) => item.tempId !== tempId);
  await persist();
}

/** Drops every queued message involving `peerId` (used when clearing a chat). */
export async function removeOutboxEntriesForPeer(peerId: string): Promise<void> {
  await ensureLoaded();
  entries = (entries ?? []).filter(
    (item) => item.senderId !== peerId && item.receiverId !== peerId,
  );
  await persist();
}

/** Queued outgoing messages from `me` to `peerId`. */
export async function getOutboxEntriesForPair(me: string, peerId: string): Promise<OutboxEntry[]> {
  await ensureLoaded();
  return (entries ?? []).filter(
    (item) => item.senderId === me && item.receiverId === peerId,
  );
}

/**
 * Discards queued messages when permission is revoked (request declined or
 * blocked) so the offline outbox can never retry an unauthorized send.
 */
export async function discardOutboxEntriesForPair(me: string, peerId: string): Promise<void> {
  await ensureLoaded();
  entries = (entries ?? []).filter(
    (item) => !(item.senderId === me && item.receiverId === peerId),
  );
  await persist();
}

export async function updateOutboxEntry(
  tempId: string,
  patch: Partial<OutboxEntry>,
): Promise<void> {
  await ensureLoaded();
  entries = (entries ?? []).map((item) =>
    item.tempId === tempId ? { ...item, ...patch } : item,
  );
  await persist();
}

/** Renders a queued offline message as a bubble with a single grey tick. */
export function outboxEntryToMessage(entry: OutboxEntry): UIMessage {
  return {
    id: entry.tempId,
    sender_id: entry.senderId,
    receiver_id: entry.receiverId,
    content: entry.content,
    media_url: entry.mediaUrl ?? entry.attachment?.uri ?? null,
    media_type: entry.mediaType ?? entry.attachment?.type ?? null,
    created_at: entry.createdAt,
    reactions: {},
    status: 'sent',
    read_at: null,
    is_edited: false,
    edited_at: null,
    localState: 'pending',
  };
}

/** True for offline / transport failures (as opposed to server rejections). */
export function isNetworkError(error: unknown): boolean {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : typeof (error as { message?: unknown } | null)?.message === 'string'
          ? String((error as { message?: string }).message)
          : '';
  return /Network request failed|Failed to fetch|fetch failed|NetworkError|timed? ?out|ECONN|ENOTFOUND|EAI_AGAIN|socket|offline|not connected|internet/i.test(
    message,
  );
}
