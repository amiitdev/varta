import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { withProfileSource } from './profiles';
import { supabase } from './supabase';
import type { Profile } from './types';

const HEARTBEAT_MS = 60_000;
let lastTouchAt = 0;
let inFlight: Promise<void> | null = null;

/**
 * Updates `profiles.last_seen_at` for the signed-in user. Throttled so app
 * foregrounding, chat visits and the periodic heartbeat do not spam Postgres.
 * Silently ignores errors (e.g. before the SQL migration is applied).
 */
export function touchLastSeen(force = false): Promise<void> {
  const now = Date.now();
  if (!force && now - lastTouchAt < HEARTBEAT_MS) return Promise.resolve();
  if (inFlight) return inFlight;

  lastTouchAt = now;
  const pending = Promise.resolve(supabase.rpc('update_last_seen'))
    .then(() => undefined, () => undefined)
    .finally(() => {
      inFlight = null;
    });
  inFlight = pending;
  return pending;
}

/** Keeps the current user's last seen fresh whenever the app is active. */
export function useLastSeenHeartbeat(userId: string | null | undefined): void {
  useEffect(() => {
    if (!userId) return;
    void touchLastSeen(true);

    const interval = setInterval(() => {
      if (AppState.currentState === 'active') void touchLastSeen();
    }, HEARTBEAT_MS);

    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void touchLastSeen(true);
    });

    return () => {
      clearInterval(interval);
      subscription.remove();
    };
  }, [userId]);
}

/**
 * Refreshes a peer's privacy-filtered profile when their `last_seen_at` or
 * `hide_last_seen` setting changes. Always reads through `profile_directory`
 * so a hidden last seen is never revealed via Realtime payloads.
 */
export function usePeerLastSeenUpdates(
  peerId: string | null | undefined,
  onProfile: (profile: Profile) => void,
  /** Distinguishes channels when multiple screens observe the same peer. */
  channelPrefix = 'last-seen',
): void {
  const onProfileRef = useRef(onProfile);
  onProfileRef.current = onProfile;

  useEffect(() => {
    if (!peerId) return;
    let active = true;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    const topic = `${channelPrefix}:${peerId}`;

    // removeChannel() is async: on a fast remount the previous channel may
    // still be in the client's registry, and calling .on() on it throws.
    void (async () => {
      const stale = supabase.getChannels().find((candidate) => candidate.topic === `realtime:${topic}`);
      if (stale) await supabase.removeChannel(stale);
      if (!active) return;
      channel = supabase
        .channel(topic)
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'profiles',
            filter: `id=eq.${peerId}`,
          },
          () => {
            if (!active) return;
            void withProfileSource((table) =>
              supabase.from(table).select('*').eq('id', peerId).maybeSingle(),
            ).then(({ data }) => {
              if (active && data) onProfileRef.current(data as Profile);
            });
          },
        )
        .subscribe();
    })();

    return () => {
      active = false;
      if (channel) void supabase.removeChannel(channel);
    };
  }, [peerId, channelPrefix]);
}
