import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import type { RealtimeChannel } from '@supabase/supabase-js';

import { fetchMyBlockedIds, hasServerBlockSupport } from './blocks';
import { supabase } from './supabase';

/**
 * Marks all incoming messages as delivered whenever this device is online,
 * even if the user has not opened the individual chat yet (WhatsApp-style:
 * one grey tick = unsent/offline, two grey = delivered, two blue = read).
 * Blocked senders are never acknowledged, so they only see one grey tick.
 */
export function useIncomingDeliverySync(userId: string | null): void {
  const busy = useRef(false);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    let blockedIds = new Set<string>();
    let serverEnforced = false;

    const ack = async (senderId?: string) => {
      if (busy.current) return;
      if (senderId && blockedIds.has(senderId)) return;
      // Without server enforcement the blanket RPC would also acknowledge
      // blocked senders, so avoid it and let per-peer acknowledgements run.
      if (!serverEnforced && blockedIds.size > 0 && !senderId) return;
      busy.current = true;
      try {
        await supabase.rpc('mark_all_messages_delivered');
      } catch {
        // Retry on the next insert / app active event.
      } finally {
        busy.current = false;
      }
    };

    void Promise.all([
      fetchMyBlockedIds(userId),
      hasServerBlockSupport(userId),
    ]).then(([ids, supported]) => {
      if (!active) return;
      blockedIds = new Set(ids);
      serverEnforced = supported;
      void ack();
    });

    const channel: RealtimeChannel = supabase
      .channel(`delivery-ack:${userId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages', filter: `receiver_id=eq.${userId}` },
        (payload) => {
          const incoming = payload.new as { sender_id?: string };
          void ack(incoming.sender_id);
        },
      )
      .subscribe();

    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void ack();
    });

    return () => {
      active = false;
      sub.remove();
      void supabase.removeChannel(channel);
    };
  }, [userId]);
}
