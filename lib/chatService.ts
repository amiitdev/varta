import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from './supabase';
import { deletedContent, encodeEnvelope, parseMessageContent } from './messageContent';
import type { Message, ReactionMap, UIMessage } from './types';

/** Emoji offered in the long-press reaction bar. */
export const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'] as const;

/** Sender edit window (WhatsApp-style: 15 minutes). */
export const EDIT_WINDOW_MS = 15 * 60 * 1000;

function normalizeReactions(value: unknown): ReactionMap {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: ReactionMap = {};
  for (const [emoji, users] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(users)) continue;
    const ids = users.filter((id): id is string => typeof id === 'string');
    if (ids.length > 0) result[emoji] = ids;
  }
  return result;
}

/** Optimistic local update matching the toggle_message_reaction RPC semantics. */
export function toggleReactionLocally(
  reactions: ReactionMap | undefined,
  emoji: string,
  userId: string,
): ReactionMap {
  const current = reactions ?? {};
  const existing = Array.isArray(current[emoji]) ? current[emoji] : [];
  const nextList = existing.includes(userId)
    ? existing.filter((id) => id !== userId)
    : [...existing, userId];

  if (nextList.length === 0) {
    const { [emoji]: _removed, ...rest } = current;
    return rest;
  }
  return { ...current, [emoji]: nextList };
}

/* -------------------------------------------------------------------------- */
/*                              Database actions                              */
/* -------------------------------------------------------------------------- */

/** Atomically toggle the current user's reaction on a message. */
export async function toggleMessageReaction(messageId: string, emoji: string): Promise<ReactionMap> {
  const { data, error } = await supabase.rpc('toggle_message_reaction', {
    msg_id: messageId,
    emoji,
  });
  if (error) throw error;
  return normalizeReactions(data);
}

/** Batch-mark all incoming messages from `peerId` as delivered. */
export async function markMessagesDelivered(peerId: string): Promise<number> {
  const { data, error } = await supabase.rpc('mark_messages_delivered', { p_peer_id: peerId });
  if (error) throw error;
  return typeof data === 'number' ? data : 0;
}

/** Batch-mark all incoming messages from `peerId` as read. */
export async function markMessagesRead(peerId: string): Promise<number> {
  const { data, error } = await supabase.rpc('mark_messages_read', { p_peer_id: peerId });
  if (error) throw error;
  return typeof data === 'number' ? data : 0;
}

/** Edit a sent message's stored content and stamp is_edited / edited_at. */
export async function editMessage(messageId: string, content: string): Promise<Message> {
  const { data, error } = await supabase
    .from('messages')
    .update({
      content,
      is_edited: true,
      edited_at: new Date().toISOString(),
    })
    .eq('id', messageId)
    .select('*')
    .maybeSingle();

  if (error) throw error;
  if (!data) throw new Error('Message not found or you do not have permission to edit it.');
  return data as Message;
}

/** Soft-delete a message for both participants (sender only, enforced by RLS). */
export async function deleteMessageForEveryone(messageId: string): Promise<Message> {
  const { data, error } = await supabase
    .from('messages')
    .update({
      content: deletedContent(),
      media_url: null,
      media_type: null,
    })
    .eq('id', messageId)
    .select('*')
    .maybeSingle();

  if (error) throw error;
  if (!data) {
    throw new Error('Message could not be deleted. It may no longer exist or you may not be its sender.');
  }
  return data as Message;
}

/** True when the signed-in user may edit this message right now. */
export function canEditMessage(message: UIMessage, currentUserId: string | null): boolean {
  if (!currentUserId || message.sender_id !== currentUserId) return false;
  if (message.localState) return false;

  const parsed = parseMessageContent(message.content);
  if (parsed.isDeleted || parsed.text.trim().length === 0) return false;

  const createdAt = Date.parse(message.created_at);
  if (Number.isNaN(createdAt)) return false;
  return Date.now() - createdAt <= EDIT_WINDOW_MS;
}

/**
 * Build the stored content for an edited message while preserving any reply
 * metadata embedded in the existing envelope.
 */
export function buildEditedContent(originalContent: string | null, newText: string): string {
  const text = newText.trim();
  const parsed = parseMessageContent(originalContent);
  if (parsed.replyToMessageId || parsed.replyPreview || parsed.isForwarded) {
    return encodeEnvelope({
      text,
      replyToMessageId: parsed.replyToMessageId,
      replyPreview: parsed.replyPreview,
      isForwarded: parsed.isForwarded,
    });
  }
  return text;
}

/* -------------------------------------------------------------------------- */
/*                            Realtime room channel                           */
/* -------------------------------------------------------------------------- */

export function roomChannelName(a: string, b: string): string {
  return `chat:${[a, b].sort().join(':')}`;
}

export interface ChatRoomHandlers {
  onIncomingMessage?: (message: Message) => void;
  onOwnMessage?: (message: Message) => void;
  onMessageUpdate?: (message: Message) => void;
  onPeerTyping?: (isTyping: boolean) => void;
  /** Fired every time the channel (re)subscribes, so callers can backfill. */
  onSubscribed?: () => void;
}

export interface ChatRoomChannel {
  /** Broadcast the local user's typing state to the room. */
  sendTyping: (isTyping: boolean) => void;
  /** Whether the peer currently has an active Realtime presence entry. */
  peerOnline: boolean;
}

/**
 * Owns the single Realtime channel for a 1-on-1 conversation:
 *  - postgres_changes INSERT/UPDATE events for messages in the room
 *  - Broadcast `typing` events ({ userId, isTyping })
 *  - Presence tracking for online/offline status
 *
 * Nothing here (typing / presence) touches Postgres.
 */
export function useChatRoomChannel(
  me: string | null,
  peerId: string | null,
  handlers: ChatRoomHandlers,
): ChatRoomChannel {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  const channelRef = useRef<RealtimeChannel | null>(null);
  const [peerOnline, setPeerOnline] = useState(false);

  useEffect(() => {
    if (!me || !peerId) {
      setPeerOnline(false);
      return;
    }

    let active = true;
    setPeerOnline(false);

    const channel = supabase.channel(roomChannelName(me, peerId), {
      config: {
        presence: { key: me },
        broadcast: { self: false },
      },
    });

    const setPresence = () => {
      if (!active) return;
      const state = channel.presenceState() as Record<string, Array<{ userId?: string }>>;
      const online = Object.entries(state).some(
        ([key, entries]) =>
          key === peerId || entries.some((entry) => entry?.userId === peerId),
      );
      setPeerOnline(online);
      if (!online) handlersRef.current.onPeerTyping?.(false);
    };

    channel
      // Incoming messages addressed to me.
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages', filter: `receiver_id=eq.${me}` },
        (payload) => {
          if (!active) return;
          const incoming = payload.new as Message;
          if (incoming.sender_id !== peerId) return;
          handlersRef.current.onIncomingMessage?.(incoming);
        },
      )
      // Messages I send from this or another device.
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages', filter: `sender_id=eq.${me}` },
        (payload) => {
          if (!active) return;
          const incoming = payload.new as Message;
          if (incoming.receiver_id !== peerId) return;
          handlersRef.current.onOwnMessage?.(incoming);
        },
      )
      // Live UPDATE events: reactions, read receipts, edits, soft-deletes.
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'messages' },
        (payload) => {
          if (!active) return;
          const updated = payload.new as Message;
          const inRoom =
            (updated.sender_id === me && updated.receiver_id === peerId) ||
            (updated.sender_id === peerId && updated.receiver_id === me);
          if (!inRoom) return;
          handlersRef.current.onMessageUpdate?.(updated);
        },
      )
      // Typing broadcasts (zero DB writes).
      .on('broadcast', { event: 'typing' }, (payload) => {
        if (!active) return;
        const data = (payload as { payload?: { userId?: string; isTyping?: boolean } }).payload;
        if (!data || data.userId !== peerId) return;
        handlersRef.current.onPeerTyping?.(Boolean(data.isTyping));
      })
      // Presence sync: who is currently online in this room.
      .on('presence', { event: 'sync' }, setPresence)
      .subscribe((status) => {
        if (!active) return;
        if (status === 'SUBSCRIBED') {
          channelRef.current = channel;
          void Promise.resolve(
            channel.track({ userId: me, online_at: new Date().toISOString() }),
          ).catch(() => {});
          setPresence();
          handlersRef.current.onSubscribed?.();
        }
      });

    channelRef.current = channel;

    const appStateSub = AppState.addEventListener('change', (state) => {
      if (!active) return;
      if (state === 'active') {
        void Promise.resolve(
          channel.track({ userId: me, online_at: new Date().toISOString() }),
        ).catch(() => {});
      } else {
        void Promise.resolve(channel.untrack()).catch(() => {});
      }
    });

    return () => {
      active = false;
      appStateSub.remove();
      if (channelRef.current === channel) channelRef.current = null;
      void supabase.removeChannel(channel);
    };
  }, [me, peerId]);

  const sendTyping = useCallback(
    (isTyping: boolean) => {
      const channel = channelRef.current;
      if (!channel || !me) return;
      void Promise.resolve(
        channel.send({
          type: 'broadcast',
          event: 'typing',
          payload: { userId: me, isTyping },
        }),
      ).catch(() => {});
    },
    [me],
  );

  return { sendTyping, peerOnline };
}

/* -------------------------------------------------------------------------- */
/*                            Typing broadcast hook                           */
/* -------------------------------------------------------------------------- */

/**
 * Debounces typing broadcasts: sends `true` while the user types, and resets to
 * `false` after 2 seconds of inactivity (or immediately via `stopTyping()`).
 */
export function useTypingBroadcast(
  sendTyping: (isTyping: boolean) => void,
  debounceMs = 2000,
): {
  notifyTyping: (isTyping: boolean) => void;
  stopTyping: () => void;
} {
  const sendTypingRef = useRef(sendTyping);
  sendTypingRef.current = sendTyping;

  const stopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastStartSentRef = useRef(0);

  const stopTyping = useCallback(() => {
    if (stopTimerRef.current) {
      clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
    if (lastStartSentRef.current !== 0) {
      lastStartSentRef.current = 0;
      sendTypingRef.current(false);
    }
  }, []);

  const notifyTyping = useCallback(
    (isTyping: boolean) => {
      if (!isTyping) {
        stopTyping();
        return;
      }

      const now = Date.now();
      if (now - lastStartSentRef.current > 1200) {
        lastStartSentRef.current = now;
        sendTypingRef.current(true);
      }

      if (stopTimerRef.current) clearTimeout(stopTimerRef.current);
      stopTimerRef.current = setTimeout(() => {
        stopTimerRef.current = null;
        lastStartSentRef.current = 0;
        sendTypingRef.current(false);
      }, debounceMs);
    },
    [debounceMs, stopTyping],
  );

  useEffect(() => {
    return () => {
      if (stopTimerRef.current) {
        clearTimeout(stopTimerRef.current);
        stopTimerRef.current = null;
      }
      if (lastStartSentRef.current !== 0) {
        lastStartSentRef.current = 0;
        sendTypingRef.current(false);
      }
    };
  }, []);

  return { notifyTyping, stopTyping };
}
