import { isKnownBlocked } from './blocks';
import { supabase } from './supabase';
import type { AvatarVisibility } from './types';

type PrivacyProfile = {
  id: string;
  avatar_url?: string | null;
  avatar_visibility?: AvatarVisibility | null;
  avatar_exceptions?: string[] | null;
};

/**
 * Returns whether `viewerId` is allowed to see `target`'s profile photo.
 * - visibility 'everyone' + exceptions [A]: everyone except A can see it.
 * - visibility 'nobody' + exceptions [A]: only A can see it.
 * The viewer always sees their own photo.
 */
export function canSeeAvatar(
  viewerId: string | null | undefined,
  target: PrivacyProfile,
): boolean {
  if (!target.avatar_url) return false;
  if (viewerId && viewerId === target.id) return true;
  const exceptions = Array.isArray(target.avatar_exceptions)
    ? target.avatar_exceptions.filter((id): id is string => typeof id === 'string')
    : [];
  const listed = Boolean(viewerId && exceptions.includes(viewerId));
  return target.avatar_visibility === 'nobody' ? listed : !listed;
}

export function visibleAvatarUri(
  viewerId: string | null | undefined,
  target: PrivacyProfile,
): string | null {
  if (isKnownBlocked(target.id)) return null;
  return canSeeAvatar(viewerId, target) ? (target.avatar_url ?? null) : null;
}

/**
 * Fetches server-enforced avatar URLs for a set of profiles using the
 * `get_visible_avatars` SECURITY DEFINER RPC. Falls back to the local rule when
 * the migration has not been applied yet.
 */
export async function fetchVisibleAvatars(
  ids: string[],
): Promise<Record<string, string | null>> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length === 0) return {};
  const { data, error } = await supabase.rpc('get_visible_avatars', { p_profile_ids: unique });
  if (error || !data || typeof data !== 'object') return {};
  const result: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    result[key] = typeof value === 'string' ? value : null;
  }
  return result;
}
