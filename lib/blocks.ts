import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from './supabase';

const LOCAL_KEY_PREFIX = 'varta.blocks.v1:';

/** In-memory mirror of the signed-in user's block list for synchronous UI checks. */
let cachedBlockedIds = new Set<string>();

/** True when this device knows the signed-in user blocked `peerId`. */
export function isKnownBlocked(peerId: string | null | undefined): boolean {
  return Boolean(peerId && cachedBlockedIds.has(peerId));
}

type QueryError = { code?: string; message?: string } | null | undefined;

function isMissingBlocksSupport(error: QueryError): boolean {
  if (!error) return false;
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    error.code === 'PGRST202' ||
    /Could not find the table|schema cache|relation "public\.blocks" does not exist|function public\.is_blocked_between/i.test(
      error.message ?? '',
    )
  );
}

function localKey(me: string): string {
  return `${LOCAL_KEY_PREFIX}${me}`;
}

export async function readLocalBlocks(me: string): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(localKey(me));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === 'string')
      : [];
  } catch {
    return [];
  }
}

async function writeLocalBlocks(me: string, ids: string[]): Promise<void> {
  try {
    await AsyncStorage.setItem(localKey(me), JSON.stringify(Array.from(new Set(ids))));
  } catch {
    // Server remains the source of truth when storage is unavailable.
  }
}

/**
 * User IDs blocked by the signed-in user. Uses the server `blocks` table when
 * the migration has been applied, and falls back to an on-device list otherwise.
 */
export async function fetchMyBlockedIds(me: string): Promise<string[]> {
  const { data, error } = await supabase
    .from('blocks')
    .select('blocked_id')
    .eq('blocker_id', me);

  if (error) {
    if (!isMissingBlocksSupport(error)) {
      console.warn('[blocks] Failed to load blocks:', error.message);
    }
    const local = await readLocalBlocks(me);
    cachedBlockedIds = new Set(local);
    return local;
  }

  const ids = ((data ?? []) as Array<{ blocked_id: string }>)
    .map((row) => row.blocked_id)
    .filter((id): id is string => typeof id === 'string');
  cachedBlockedIds = new Set(ids);
  await writeLocalBlocks(me, ids);
  return ids;
}

/** Blocks `peerId` for `me` (server-enforced when the migration is applied). */
export async function blockPeer(me: string, peerId: string): Promise<void> {
  const previous = await readLocalBlocks(me);
  const next = [...previous, peerId];
  cachedBlockedIds = new Set(next);
  await writeLocalBlocks(me, next);
  try {
    const { error } = await supabase
      .from('blocks')
      .upsert(
        { blocker_id: me, blocked_id: peerId },
        { onConflict: 'blocker_id,blocked_id', ignoreDuplicates: true },
      );
    if (error && !isMissingBlocksSupport(error)) throw error;
  } catch (unexpected) {
    cachedBlockedIds = new Set(previous);
    await writeLocalBlocks(me, previous);
    throw unexpected;
  }
}

/** Removes a block created by `me` for `peerId`. */
export async function unblockPeer(me: string, peerId: string): Promise<void> {
  const previous = await readLocalBlocks(me);
  const next = previous.filter((id) => id !== peerId);
  cachedBlockedIds = new Set(next);
  await writeLocalBlocks(me, next);
  try {
    const { error } = await supabase
      .from('blocks')
      .delete()
      .eq('blocker_id', me)
      .eq('blocked_id', peerId);
    if (error && !isMissingBlocksSupport(error)) throw error;
  } catch (unexpected) {
    cachedBlockedIds = new Set(previous);
    await writeLocalBlocks(me, previous);
    throw unexpected;
  }
}

let serverBlockSupport: boolean | null = null;

/** Whether the `is_blocked_between` server RPC (blocks migration) is available. */
export async function hasServerBlockSupport(me: string): Promise<boolean> {
  if (serverBlockSupport !== null) return serverBlockSupport;
  const { error } = await supabase.rpc('is_blocked_between', {
    p_user_a: me,
    p_user_b: me,
  });
  serverBlockSupport = !error;
  return serverBlockSupport;
}

/** True when either user has blocked the other (checks the server RPC if present). */
export async function isBlockedBetween(me: string, peerId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('is_blocked_between', {
    p_user_a: me,
    p_user_b: peerId,
  });
  if (!error && typeof data === 'boolean') return data;
  const mine = await fetchMyBlockedIds(me);
  return mine.includes(peerId);
}
