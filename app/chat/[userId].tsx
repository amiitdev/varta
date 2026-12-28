import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentRef } from 'react';
import {
  ActivityIndicator,
  Animated,
  AppState,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import type {
  NativeScrollEvent,
  NativeSyntheticEvent,
  StyleProp,
  TextInputInstance,
  TextStyle,
} from 'react-native';

import { encodeEnvelope, parseMessageContent, type ReplyPreview } from '../../lib/messageContent';
import { forwardMessageToUsers } from '../../lib/forward';
import { blockPeer, fetchMyBlockedIds, isBlockedBetween, unblockPeer } from '../../lib/blocks';
import {
  canRetryDeclinedRequest,
  cancelChatRequest,
  getRequestStatus,
  MAX_INTRO_LENGTH,
  respondToChatRequest,
  sendChatRequest,
  validateIntroMessage,
  type ChatRequestState,
} from '../../lib/chatRequests';
import {
  clearChatForPeer,
  readChatPrefs,
  saveChatPrefs,
  type ChatPrefs,
} from '../../lib/chatPrefs';
import { showToast } from '../../lib/toast';
import { showAlert, confirmAction } from '../../lib/alert';
import { forceLocalSignOut, isAccountRemovedError } from '../../lib/accountSession';
import { useCall } from '../../lib/CallContext';
import type { CallKind } from '../../lib/calls';
import { Avatar } from '../../components/Avatar';
import { ChatSearchBar, ChatSearchResults } from '../../components/ChatSearch';
import { ImageLightbox } from '../../components/ImageLightbox';
import { ChatOptionsSheet, type ChatOptionItem } from '../../components/ChatOptionsSheet';
import { CallMenu } from '../../components/CallMenu';
import { ForwardSheet } from '../../components/ForwardSheet';
import { setActiveNativeChat } from '../../lib/nativeNotifications';
import {
  discardOutboxEntriesForPair,
  enqueueOutbox,
  getOutboxEntries,
  getOutboxEntriesForPair,
  isNetworkError,
  outboxEntryToMessage,
  removeOutboxEntry,
  updateOutboxEntry,
  type OutboxEntry,
} from '../../lib/outbox';
import { visibleAvatarUri } from '../../lib/privacy';
import { getExistingCachedMediaUri } from '../../lib/mediaCache';
import { withProfileSource } from '../../lib/profiles';
import { MessageBubble, type MediaSize, type MessageAnchor } from '../../components/MessageBubble';
import { MessageInfoSheet } from '../../components/MessageInfoSheet';
import { MessageListSheet } from '../../components/MessageListSheet';
import { ReactionBar, ReactionDetailsModal } from '../../components/ReactionBar';
import { TranslateModal } from '../../components/TranslateModal';
import {
  buildEditedContent,
  canEditMessage,
  deleteMessageForEveryone,
  editMessage,
  markMessagesDelivered,
  markMessagesRead,
  toggleMessageReaction,
  toggleReactionLocally,
  useChatRoomChannel,
  useTypingBroadcast,
} from '../../lib/chatService';
import { toPickedAttachment, uploadMediaToCloudinary, validatePickedMedia } from '../../lib/cloudinary';
import {
  dayKey,
  formatBytes,
  formatDateSeparator,
  formatLastSeen,
  formatMessageInfoTime,
  formatShortDate,
  messagePreview,
  profileDisplayName,
} from '../../lib/format';
import { useLastSeenHeartbeat, usePeerLastSeenUpdates } from '../../lib/lastSeen';
import { useResponsiveLayout } from '../../lib/layout';
import { supabase } from '../../lib/supabase';
import { colors, radius, createThemedStyles } from '../../lib/theme';
import { getDeviceLanguage, languageName, translateText } from '../../lib/translate';
import type { MediaType, Message, PickedAttachment, Profile, UIMessage } from '../../lib/types';
import { useTheme } from '../../lib/ThemeContext';

const PAGE_SIZE = 50;
const MAX_MESSAGE_LENGTH = 4000;

function replyPreview(message: Pick<Message, 'content' | 'media_type'>): string {
  const parsed = parseMessageContent(message.content);
  if (parsed.isDeleted) return 'Deleted message';
  const text = parsed.text.trim();
  if (text) return text;
  if (message.media_type === 'video') return '🎬 Video';
  if (message.media_type === 'image') return '🖼️ Photo';
  return 'Message';
}

function timestampMs(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function compareMessagesDesc(a: Message, b: Message): number {
  const diff = timestampMs(b.created_at) - timestampMs(a.created_at);
  if (diff !== 0) return diff;
  return b.id.localeCompare(a.id);
}

/** Merges incoming rows into the list, deduplicating by message id. */
function mergeMessages(existing: UIMessage[], incoming: Message[]): UIMessage[] {
  if (incoming.length === 0) return existing;

  const map = new Map<string, UIMessage>();
  for (const message of existing) map.set(message.id, message);

  let changed = false;
  for (const message of incoming) {
    if (!map.has(message.id)) changed = true;
    map.set(message.id, message);
  }
  if (!changed) return existing;

  return Array.from(map.values()).sort(compareMessagesDesc);
}

export default function ChatScreen() {
  useTheme();
  const router = useRouter();
  const { startOutgoingCall } = useCall();
  const insets = useSafeAreaInsets();
  const {
    horizontalPadding,
    isCompact,
    keyboardBehavior,
    width: windowWidth,
    height: windowHeight,
  } = useResponsiveLayout();
  const mediaSize = useMemo<MediaSize>(() => {
    const width = Math.min(240, Math.max(160, Math.round(windowWidth * 0.62)));
    return { width, height: Math.round(width * 0.75) };
  }, [windowWidth]);
  const params = useLocalSearchParams<{
    userId?: string | string[];
    search?: string | string[];
    via?: string | string[];
  }>();
  const rawPeerId = params.userId;
  const peerId = Array.isArray(rawPeerId) ? rawPeerId[0] : rawPeerId;

  const [me, setMe] = useState<string | null>(null);
  const [peer, setPeer] = useState<Profile | null>(null);
  const [messages, setMessages] = useState<UIMessage[]>([]);
  const messagesRef = useRef<UIMessage[]>([]);
  messagesRef.current = messages;
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const [text, setText] = useState('');
  const [attachment, setAttachment] = useState<PickedAttachment | null>(null);
  const [sending, setSending] = useState(false);
  const [uploadingType, setUploadingType] = useState<MediaType | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const sendingRef = useRef(false);
  const outboxFlushingRef = useRef(false);

  const [replyTarget, setReplyTarget] = useState<UIMessage | null>(null);
  const [editingTarget, setEditingTarget] = useState<UIMessage | null>(null);
  const draftBeforeEditRef = useRef('');
  const [deletingChat, setDeletingChat] = useState(false);
  const [peerTyping, setPeerTyping] = useState(false);
  const [replyCache, setReplyCache] = useState<Record<string, Message>>({});
  const inputRef = useRef<TextInputInstance>(null);
  const peerInboxChannelRef = useRef<RealtimeChannel | null>(null);
  const peerTypingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [lightbox, setLightbox] = useState<{ uri: string; messageId: string } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Message[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchActiveIndex, setSearchActiveIndex] = useState(0);
  const [forwardTarget, setForwardTarget] = useState<UIMessage | null>(null);
  const [myBlueTicks, setMyBlueTicks] = useState(true);
  const [clearedAt, setClearedAt] = useState<string | null>(null);
  const [blockedByMe, setBlockedByMe] = useState(false);
  const [blockedEitherWay, setBlockedEitherWay] = useState(false);
  const blockedRef = useRef(false);
  const [requestState, setRequestState] = useState<ChatRequestState>({
    status: 'none',
    request: null,
    canChat: false,
    serverEnforced: true,
    cooldownUntil: null,
  });
  const requestStateRef = useRef<ChatRequestState>(requestState);
  requestStateRef.current = requestState;
  const [requestLoading, setRequestLoading] = useState(true);
  const [introText, setIntroText] = useState('');
  const [requestBusy, setRequestBusy] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [callMenuOpen, setCallMenuOpen] = useState(false);
  const [blocking, setBlocking] = useState(false);

  const peerName = profileDisplayName(peer);
  const peerAvatarUri = peer ? visibleAvatarUri(me, peer) : null;
  const canChat = !blockedEitherWay && requestState.canChat;
  const canChatRef = useRef(canChat);
  canChatRef.current = canChat;
  const flatListRef = useRef<FlatList<UIMessage>>(null);
  const listAreaRef = useRef<ComponentRef<typeof View>>(null);
  const hiddenIdsRef = useRef<Set<string>>(new Set());
  const clearedAtRef = useRef<string | null>(null);
  const [selectedMessage, setSelectedMessage] = useState<UIMessage | null>(null);
  const [selectedAnchor, setSelectedAnchor] = useState<MessageAnchor | null>(null);
  const [infoMessage, setInfoMessage] = useState<UIMessage | null>(null);
  const [translateTarget, setTranslateTarget] = useState<UIMessage | null>(null);
  const [listSheet, setListSheet] = useState<'pinned' | 'starred' | null>(null);
  const [pinnedIds, setPinnedIds] = useState<string[]>([]);
  const [starredIds, setStarredIds] = useState<string[]>([]);
  const [autoTranslate, setAutoTranslate] = useState(false);
  const [translateLanguage, setTranslateLanguage] = useState<string>(getDeviceLanguage);
  const [translations, setTranslations] = useState<Record<string, string>>({});
  const autoTranslatePendingRef = useRef<Set<string>>(new Set());
  const [reactionDetails, setReactionDetails] = useState<{ messageId: string; emoji: string } | null>(null);
  const [isFocused, setIsFocused] = useState(false);
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  const readSyncRef = useRef(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingScrollIdRef = useRef<string | null>(null);
  const jumpStartedRef = useRef<string | null>(null);
  const jumpRefiningRef = useRef(false);
  const jumpAttemptsRef = useRef(0);
  // Increasing scroll offset on an inverted FlatList moves rows DOWN visually,
  // so centering a row requires subtracting its vertical error.
  const jumpSignRef = useRef(-1);
  const lastJumpErrorRef = useRef<number | null>(null);
  const rowRefs = useRef<Map<string, ComponentRef<typeof View>>>(new Map());
  const scrollOffsetRef = useRef(0);
  const [showJumpLatest, setShowJumpLatest] = useState(false);
  const [showJumpOldest, setShowJumpOldest] = useState(false);
  const jumpLatestAnim = useRef(new Animated.Value(0)).current;
  const jumpOldestAnim = useRef(new Animated.Value(0)).current;
  const arrowBobAnim = useRef(new Animated.Value(0)).current;

  // Contact info's "Search" shortcut opens the chat's search bar directly.
  useEffect(() => {
    const param = Array.isArray(params.search) ? params.search[0] : params.search;
    if (param === '1') {
      setSearchOpen(true);
      setSearchQuery('');
      setSearchResults([]);
    }
  }, [params.search]);

  function isCreatedBeforeClear(createdAt: string): boolean {
    if (!clearedAtRef.current) return false;
    const cleared = Date.parse(clearedAtRef.current);
    const created = Date.parse(createdAt);
    return !Number.isNaN(cleared) && !Number.isNaN(created) && created <= cleared;
  }

  function isVisibleMessage(message: Message): boolean {
    if (blockedRef.current) return false;
    if (hiddenIdsRef.current.has(message.id)) return false;
    if (isCreatedBeforeClear(message.created_at)) return false;
    return true;
  }

  function scrollToNewest(animated = false) {
    pendingScrollIdRef.current = null;
    jumpStartedRef.current = null;
    requestAnimationFrame(() => {
      flatListRef.current?.scrollToOffset({ offset: 0, animated });
      scrollOffsetRef.current = 0;
      setShowJumpLatest(false);
    });
  }

  function applyPrefs(prefs: ChatPrefs) {
    setPinnedIds(prefs.pinnedMessageIds);
    setStarredIds(prefs.starredMessageIds);
    setAutoTranslate(prefs.autoTranslate);
    setTranslateLanguage(prefs.translateLanguage ?? getDeviceLanguage());
  }

  async function patchPrefs(patch: Partial<ChatPrefs>): Promise<ChatPrefs> {
    const { data } = await supabase.auth.getUser();
    const next: ChatPrefs = { ...readChatPrefs(data.user), ...patch };
    await saveChatPrefs(next);
    applyPrefs(next);
    return next;
  }

  /* ------------------------- Realtime room handlers ------------------------- */

  function handleIncomingMessage(incoming: Message) {
    if (peerTypingTimerRef.current) {
      clearTimeout(peerTypingTimerRef.current);
      peerTypingTimerRef.current = null;
    }
    setPeerTyping(false);
    setMessages((previous) =>
      mergeMessages(previous, isVisibleMessage(incoming) ? [incoming] : []),
    );
  }

  function handleOwnMessage(incoming: Message) {
    setMessages((previous) =>
      mergeMessages(previous, isVisibleMessage(incoming) ? [incoming] : []),
    );
  }

  function handleMessageUpdate(updated: Message) {
    setMessages((previous) =>
      previous.map((m) => (m.id === updated.id ? { ...updated, localState: m.localState } : m)),
    );
    setReplyCache((previous) =>
      previous[updated.id] ? { ...previous, [updated.id]: updated } : previous,
    );
  }

  function handlePeerTyping(typing: boolean) {
    if (peerTypingTimerRef.current) {
      clearTimeout(peerTypingTimerRef.current);
      peerTypingTimerRef.current = null;
    }
    if (typing) {
      setPeerTyping(true);
      peerTypingTimerRef.current = setTimeout(() => {
        peerTypingTimerRef.current = null;
        setPeerTyping(false);
      }, 4500);
    } else {
      setPeerTyping(false);
    }
  }

  function resyncLatest() {
    if (!me || !peerId) return;
    void supabase
      .from('messages')
      .select('*')
      .or(
        `and(sender_id.eq.${me},receiver_id.eq.${peerId}),and(sender_id.eq.${peerId},receiver_id.eq.${me})`,
      )
      .order('created_at', { ascending: false })
      .limit(PAGE_SIZE)
      .then(({ data, error }) => {
        if (error || !data) return;
        setMessages((previous) =>
          mergeMessages(previous, (data as Message[]).filter(isVisibleMessage)),
        );
      });
  }

  const { sendTyping: sendRoomTyping, peerOnline } = useChatRoomChannel(me, peerId ?? null, {
    onIncomingMessage: handleIncomingMessage,
    onOwnMessage: handleOwnMessage,
    onMessageUpdate: handleMessageUpdate,
    onPeerTyping: handlePeerTyping,
    onSubscribed: resyncLatest,
  });

  function sendTypingEvent(typing: boolean) {
    if (!me || blockedRef.current || !canChatRef.current) return;
    // Room channel broadcast ({ isTyping }, zero DB writes).
    sendRoomTyping(typing);
    // Inbox channel broadcast read by the Chats list's "typing…" preview.
    const peerInboxChannel = peerInboxChannelRef.current;
    if (peerInboxChannel) {
      void Promise.resolve(
        peerInboxChannel.send({
          type: 'broadcast',
          event: 'typing',
          payload: { userId: me, typing },
        }),
      ).catch(() => {});
    }
  }

  const { notifyTyping, stopTyping } = useTypingBroadcast(sendTypingEvent);
  useLastSeenHeartbeat(me);
  usePeerLastSeenUpdates(peerId, (updated) => setPeer(updated));

  const loadRequestState = useCallback(async () => {
    if (!me || !peerId) return;
    try {
      const next = await getRequestStatus(peerId);
      const wasAllowed = requestStateRef.current.canChat;
      setRequestState(next);
      requestStateRef.current = next;
      if (!next.canChat || blockedRef.current) {
        await discardOutboxEntriesForPair(me, peerId);
        setMessages((previous) => previous.filter((m) => m.localState !== 'pending'));
      } else if (!wasAllowed) {
        const queued = (await getOutboxEntriesForPair(me, peerId))
          .filter((entry) => !isCreatedBeforeClear(entry.createdAt))
          .map(outboxEntryToMessage);
        if (queued.length > 0) {
          setMessages((previous) => mergeMessages(previous, queued));
        }
      }
    } catch (error) {
      if (isAccountRemovedError(error)) {
        await forceLocalSignOut();
        return;
      }
      console.warn('[chat] Could not load chat request state:', error);
    } finally {
      setRequestLoading(false);
    }
  }, [me, peerId]);

  useEffect(() => {
    setRequestLoading(true);
    void loadRequestState();
  }, [loadRequestState]);

  // Live permission transitions: the instant the recipient accepts or declines,
  // the UI reveals or hides the composer and call controls.
  useEffect(() => {
    if (!me || !peerId) return;
    let active = true;
    const pair = [me, peerId].sort().join(':');
    const handleChange = (payload: { new?: Record<string, unknown>; old?: Record<string, unknown> }) => {
      if (!active) return;
      const row = payload.new as { requester_id?: string; recipient_id?: string } | undefined;
      if (row?.requester_id && row?.recipient_id) {
        const other = row.requester_id === me ? row.recipient_id : row.requester_id;
        if (other !== peerId) return;
      }
      void loadRequestState();
    };
    const channel = supabase
      .channel(`chat-request:${pair}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_requests' }, handleChange)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'chat_requests' }, handleChange)
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'chat_requests' }, handleChange)
      .subscribe((status) => {
        if (active && status === 'SUBSCRIBED') void loadRequestState();
      });
    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [me, peerId, loadRequestState]);

  // Blocking invalidates the request permission and any queued offline sends.
  useEffect(() => {
    if (!me || !peerId || !blockedEitherWay) return;
    void discardOutboxEntriesForPair(me, peerId);
    setMessages((previous) => previous.filter((m) => m.localState !== 'pending'));
  }, [me, peerId, blockedEitherWay]);

  // 1. Resolve the signed-in user.
  useEffect(() => {
    let cancelled = false;
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (cancelled) return;
        const userId = data.session?.user.id ?? null;
        setMe(userId);
        const prefs = readChatPrefs(data.session?.user);
        applyPrefs(prefs);
        hiddenIdsRef.current = new Set(prefs.hiddenMessageIds);
        const savedClearedAt = peerId ? prefs.clears[peerId] ?? null : null;
        clearedAtRef.current = savedClearedAt;
        setClearedAt(savedClearedAt);
        if (userId && peerId) {
          void Promise.all([
            fetchMyBlockedIds(userId),
            isBlockedBetween(userId, peerId),
          ]).then(([mine, either]) => {
            setBlockedByMe(mine.includes(peerId));
            blockedRef.current = either;
            setBlockedEitherWay(either);
          }).catch(() => {});
        }
        if (!userId) {
          setLoadingInitial(false);
          setLoadError('You are not signed in.');
        } else {
          // Own read-receipt preference.
          void supabase
            .from('profiles')
            .select('blue_ticks')
            .eq('id', userId)
            .maybeSingle()
            .then(({ data: own }) => {
              if (cancelled || !own) return;
              if (typeof own.blue_ticks === 'boolean') setMyBlueTicks(own.blue_ticks);
            });
          if (!peerId) {
            setLoadingInitial(false);
            setLoadError('Missing chat recipient.');
          }
        }
      })
      .catch(() => {
        if (cancelled) return;
        setLoadingInitial(false);
        setLoadError('Could not restore your session.');
      });
    return () => {
      cancelled = true;
    };
  }, [peerId]);

  // 2. Load the other participant's profile.
  useEffect(() => {
    if (!peerId) return;
    let cancelled = false;
    setProfileError(null);
    withProfileSource((table) =>
      supabase.from(table).select('*').eq('id', peerId).maybeSingle(),
    ).then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          console.warn('[chat] Profile lookup failed:', error.message);
          setProfileError(error.message ?? 'Could not load this profile.');
          return;
        }
        if (data) {
          setPeer(data as Profile);
        } else {
          setProfileError('This user no longer exists.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [peerId, attempt]);

  // 3. Load the latest page of conversation history (newest first for the inverted list).
  useEffect(() => {
    if (!me || !peerId) return;
    let cancelled = false;
    setLoadingInitial(true);
    setLoadError(null);

    (async () => {
      try {
        const { data, error } = await supabase
          .from('messages')
          .select('*')
          .or(
            `and(sender_id.eq.${me},receiver_id.eq.${peerId}),and(sender_id.eq.${peerId},receiver_id.eq.${me})`,
          )
          .order('created_at', { ascending: false })
          .limit(PAGE_SIZE);
        if (error) throw error;
        if (cancelled) return;

        const rows = ((data ?? []) as Message[]).filter(isVisibleMessage);
        const queued = (requestStateRef.current.canChat && !blockedRef.current
          ? await getOutboxEntries()
          : [])
          .filter(
            (entry) =>
              entry.senderId === me &&
              entry.receiverId === peerId &&
              !isCreatedBeforeClear(entry.createdAt),
          )
          .map(outboxEntryToMessage);
        if (cancelled) return;
        setMessages((previous) => mergeMessages(previous, [...rows, ...queued]));
        setHasMore(rows.length === PAGE_SIZE);
      } catch (unexpected) {
        if (cancelled) return;
        setLoadError(unexpected instanceof Error ? unexpected.message : 'Failed to load messages.');
      } finally {
        if (!cancelled) setLoadingInitial(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [me, peerId, attempt]);

  const loadOlder = useCallback(async () => {
    if (!me || !peerId || loadingInitial || loadingOlder || !hasMore) return;
    const oldest = messages[messages.length - 1];
    if (!oldest) return;

    setLoadingOlder(true);
    try {
      const { data, error } = await supabase
        .from('messages')
        .select('*')
        .or(
          `and(sender_id.eq.${me},receiver_id.eq.${peerId}),and(sender_id.eq.${peerId},receiver_id.eq.${me})`,
        )
        .order('created_at', { ascending: false })
        .lt('created_at', oldest.created_at)
        .limit(PAGE_SIZE);
      if (error) throw error;
      if (isCreatedBeforeClear(oldest.created_at)) {
        setHasMore(false);
        return;
      }
      const rows = ((data ?? []) as Message[]).filter(isVisibleMessage);
      setMessages((previous) => mergeMessages(previous, rows));
      setHasMore(rows.length === PAGE_SIZE);
    } catch (error) {
      console.warn('[chat] Failed to load older messages:', error);
    } finally {
      setLoadingOlder(false);
    }
  }, [me, peerId, loadingInitial, loadingOlder, hasMore, messages]);

  // 4. Outbox channel that delivers my typing state to the peer's Chats list.
  useEffect(() => {
    if (!me || !peerId) return;
    const channel = supabase
      .channel(`typing-inbox:${peerId}`, { config: { broadcast: { self: false } } })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          peerInboxChannelRef.current = channel;
        }
      });

    return () => {
      if (peerInboxChannelRef.current === channel) {
        peerInboxChannelRef.current = null;
      }
      void supabase.removeChannel(channel);
    };
  }, [me, peerId]);

  // 5. Fetch quoted messages that are not part of the loaded page.
  useEffect(() => {
    const missing = Array.from(
      new Set(
        messages
          .map((message) => parseMessageContent(message.content).replyToMessageId)
          .filter(
            (id): id is string =>
              typeof id === 'string' &&
              id.length > 0 &&
              !messages.some((message) => message.id === id) &&
              !replyCache[id],
          ),
      ),
    );
    if (missing.length === 0) return;

    let cancelled = false;
    void supabase
      .from('messages')
      .select('*')
      .in('id', missing)
      .then(({ data, error }) => {
        if (error) {
          console.warn('[chat] Failed to load replied messages:', error);
          return;
        }
        if (cancelled || !data) return;
        setReplyCache((previous) => {
          const next = { ...previous };
          for (const row of data as Message[]) {
            if (isVisibleMessage(row)) next[row.id] = row;
          }
          return next;
        });
      });

    return () => {
      cancelled = true;
    };
  }, [messages, replyCache]);

  // 6. Typing / presence lifecycle + latest clear/block state on focus.
  useFocusEffect(
    useCallback(() => {
      setIsFocused(true);
      void setActiveNativeChat(peerId ?? null);
      let active = true;
      if (me && peerId) {
        void Promise.all([
          supabase.auth.getUser().then(({ data }) => readChatPrefs(data.user)),
          fetchMyBlockedIds(me),
          isBlockedBetween(me, peerId),
        ]).then(([prefs, mine, either]) => {
          if (!active) return;
          applyPrefs(prefs);
          const nextClearedAt = prefs.clears[peerId] ?? null;
          setBlockedByMe(mine.includes(peerId));
          blockedRef.current = either;
          setBlockedEitherWay(either);
          if (nextClearedAt !== clearedAtRef.current) {
            clearedAtRef.current = nextClearedAt;
            setClearedAt(nextClearedAt);
            hiddenIdsRef.current = new Set(prefs.hiddenMessageIds);
            setMessages([]);
            setReplyCache({});
            setHasMore(false);
            scrollToNewest();
          }
        }).catch(() => {});
      }
      return () => {
        active = false;
        setIsFocused(false);
        void setActiveNativeChat(null);
      };
    }, [me, peerId]),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      setAppActive(state === 'active');
    });
    return () => subscription.remove();
  }, []);

  // When the recipient is actively viewing this chat, batch-mark incoming
  // unread messages as read. The sender's ticks turn blue via Realtime UPDATE.
  // If the user turned blue ticks off, only delivery is acknowledged so the
  // sender never sees blue read receipts from them.
  useEffect(() => {
    if (!me || !peerId || !isFocused || !appActive) return;
    const hasUnread = messages.some(
      (m) =>
        m.sender_id === peerId &&
        m.receiver_id === me &&
        !m.localState &&
        (myBlueTicks ? m.status !== 'read' : m.status === 'sent'),
    );
    if (!hasUnread || readSyncRef.current || blockedRef.current) return;

    readSyncRef.current = true;
    const sync = myBlueTicks
      ? markMessagesRead(peerId).then((updatedCount) => {
          if (updatedCount <= 0 || blockedRef.current) return;
          const readAt = new Date().toISOString();
          setMessages((previous) =>
            previous.map((m) =>
              m.sender_id === peerId && m.receiver_id === me && m.status !== 'read'
                ? { ...m, status: 'read', read_at: m.read_at ?? readAt }
                : m,
            ),
          );
        })
      : markMessagesDelivered(peerId).then((updatedCount) => {
          if (updatedCount <= 0 || blockedRef.current) return;
          setMessages((previous) =>
            previous.map((m) =>
              m.sender_id === peerId && m.receiver_id === me && m.status === 'sent'
                ? { ...m, status: 'delivered' }
                : m,
            ),
          );
        });

    void sync
      .catch((error) => {
        console.warn('[chat] Failed to sync message status:', error);
      })
      .finally(() => {
        readSyncRef.current = false;
      });
  }, [me, peerId, isFocused, appActive, messages, myBlueTicks]);

  // Reset typing state when switching rooms.
  useEffect(() => {
    setPeerTyping(false);
  }, [me, peerId]);

  // Floating scroll arrows: gentle bobbing animation + fade-in/out visibility.
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(arrowBobAnim, {
          toValue: -5,
          duration: 850,
          useNativeDriver: true,
        }),
        Animated.timing(arrowBobAnim, {
          toValue: 0,
          duration: 850,
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [arrowBobAnim]);

  useEffect(() => {
    Animated.timing(jumpLatestAnim, {
      toValue: showJumpLatest ? 1 : 0,
      duration: 180,
      useNativeDriver: true,
    }).start();
  }, [jumpLatestAnim, showJumpLatest]);

  useEffect(() => {
    Animated.timing(jumpOldestAnim, {
      toValue: showJumpOldest ? 1 : 0,
      duration: 180,
      useNativeDriver: true,
    }).start();
  }, [jumpOldestAnim, showJumpOldest]);

  // Clear pending timers on unmount.
  useEffect(() => {
    return () => {
      if (peerTypingTimerRef.current) clearTimeout(peerTypingTimerRef.current);
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      pendingScrollIdRef.current = null;
      jumpStartedRef.current = null;
    };
  }, []);

  /* ------------------------------- Actions -------------------------------- */

  function closeMessageMenu() {
    setSelectedMessage(null);
    setSelectedAnchor(null);
  }

  function openMessageMenu(message: UIMessage, anchor?: MessageAnchor) {
    setSelectedMessage(message);
    setSelectedAnchor(anchor ?? null);
  }

  function openInfoMenu(message: UIMessage) {
    closeMessageMenu();
    setInfoMessage(message);
  }

  async function togglePinMessage(message: UIMessage) {
    const wasPinned = pinnedIds.includes(message.id);
    const next = wasPinned
      ? pinnedIds.filter((id) => id !== message.id)
      : [...pinnedIds, message.id].slice(-200);
    try {
      await patchPrefs({ pinnedMessageIds: next });
      showToast(wasPinned ? 'Message unpinned.' : 'Message pinned.', 'success', wasPinned ? 'Unpinned' : 'Pinned');
    } catch {
      showToast('Could not update pinned messages.', 'error', 'Error');
    }
  }

  async function toggleStarMessage(message: UIMessage) {
    const wasStarred = starredIds.includes(message.id);
    const next = wasStarred
      ? starredIds.filter((id) => id !== message.id)
      : [...starredIds, message.id].slice(-200);
    try {
      await patchPrefs({ starredMessageIds: next });
      showToast(wasStarred ? 'Star removed.' : 'Message starred.', 'success', wasStarred ? 'Unstarred' : 'Starred');
    } catch {
      showToast('Could not update starred messages.', 'error', 'Error');
    }
  }

  async function copyMessage(message: UIMessage) {
    const parsed = parseMessageContent(message.content);
    const value = parsed.text.trim() || (message.media_type === 'image' ? '🖼️ Photo' : message.media_type === 'video' ? '🎬 Video' : '');
    if (!value) return;
    try {
      await Clipboard.setStringAsync(value);
      showToast('Copied to clipboard.', 'success', 'Copied');
    } catch {
      showToast('Could not copy message.', 'error', 'Copy failed');
    }
  }

  function openTranslateForMessage(message: UIMessage) {
    setInfoMessage(null);
    setTranslateTarget(message);
  }

  async function updateTranslateLanguage(code: string) {
    setTranslateLanguage(code);
    setTranslations({});
    try {
      await patchPrefs({ translateLanguage: code });
    } catch {
      // Keep the in-memory language even if saving fails.
    }
  }

  async function updateAutoTranslate(enabled: boolean) {
    setAutoTranslate(enabled);
    try {
      await patchPrefs({ autoTranslate: enabled, translateLanguage });
    } catch {
      // Keep the in-memory state even if saving fails.
    }
  }

  function handleToggleReaction(message: UIMessage, emoji: string) {
    if (!me || message.localState) return;
    if (parseMessageContent(message.content).isDeleted) return;

    const previous = message.reactions ?? {};
    const next = toggleReactionLocally(previous, emoji, me);
    setMessages((items) =>
      items.map((item) => (item.id === message.id ? { ...item, reactions: next } : item)),
    );

    void toggleMessageReaction(message.id, emoji)
      .then((serverReactions) => {
        setMessages((items) =>
          items.map((item) =>
            item.id === message.id ? { ...item, reactions: serverReactions } : item,
          ),
        );
      })
      .catch((error) => {
        setMessages((items) =>
          items.map((item) =>
            item.id === message.id ? { ...item, reactions: previous } : item,
          ),
        );
        showAlert(
          'Could not update reaction',
          error instanceof Error ? error.message : 'Please try again.',
        );
      });
  }

  function handleTextChange(value: string) {
    setText(value);
    if (sendingRef.current || !me || editingTarget) return;
    notifyTyping(value.trim().length > 0);
  }

  function startReply(message: UIMessage) {
    if (message.localState || parseMessageContent(message.content).isDeleted || !me) {
      return;
    }
    if (editingTarget) cancelEdit();
    closeMessageMenu();
    setInfoMessage(null);
    setReplyTarget(message);
    setTimeout(() => inputRef.current?.focus(), 60);
  }

  function startEdit(message: UIMessage) {
    if (!me) return;
    if (!canEditMessage(message, me)) {
      closeMessageMenu();
      showToast(
        'Messages can only be edited within 15 minutes of sending.',
        'info',
        'Cannot edit',
      );
      return;
    }

    const parsed = parseMessageContent(message.content);
    draftBeforeEditRef.current = text;
    stopTyping();
    closeMessageMenu();
    setInfoMessage(null);
    setReplyTarget(null);
    setAttachment(null);
    setEditingTarget(message);
    setText(parsed.text);
    setTimeout(() => inputRef.current?.focus(), 120);
  }

  function cancelEdit() {
    setEditingTarget(null);
    setText(draftBeforeEditRef.current);
    draftBeforeEditRef.current = '';
  }

  async function saveEdit() {
    const target = editingTarget;
    if (!target || !me) return;

    const trimmed = text.trim();
    if (!trimmed) {
      showAlert('Message cannot be empty', 'Type some text before saving your edit.');
      return;
    }

    const content = buildEditedContent(target.content, trimmed);
    const editedAt = new Date().toISOString();
    const previous = target;

    sendingRef.current = true;
    setSending(true);
    stopTyping();
    setEditingTarget(null);
    draftBeforeEditRef.current = '';
    setText('');
    setMessages((items) =>
      items.map((item) =>
        item.id === target.id
          ? { ...item, content, is_edited: true, edited_at: editedAt }
          : item,
      ),
    );

    try {
      const saved = await editMessage(target.id, content);
      setMessages((items) => items.map((item) => (item.id === saved.id ? saved : item)));
      showToast('Message edited.', 'success', 'Edited');
    } catch (error) {
      setMessages((items) =>
        items.map((item) => (item.id === previous.id ? previous : item)),
      );
      setEditingTarget(previous);
      setText(trimmed);
      showAlert(
        'Could not edit message',
        error instanceof Error ? error.message : 'Please try again.',
      );
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  function deleteForMe(message: UIMessage) {
    if (!me) return;
    confirmAction({
      title: 'Delete message for me?',
      message: 'Are you sure? This message will be hidden from this chat on your device only.',
      confirmText: 'Delete for me',
      destructive: true,
      onConfirm: () => {
        // Let the info/actions modal dismiss before showing the native alert.
        setTimeout(() => void performDeleteForMe(message), 80);
      },
    });
  }

  async function performDeleteForMe(message: UIMessage) {
    if (!me) return;
    try {
      const { data } = await supabase.auth.getSession();
      const prefs = readChatPrefs(data.session?.user);
      const nextIds = Array.from(new Set([...prefs.hiddenMessageIds, message.id])).slice(-800);
      await saveChatPrefs({ ...prefs, hiddenMessageIds: nextIds });
      hiddenIdsRef.current.add(message.id);
      setMessages((previous) => previous.filter((item) => item.id !== message.id));
      if (replyTarget?.id === message.id) setReplyTarget(null);
      if (editingTarget?.id === message.id) {
        setEditingTarget(null);
        setText('');
        draftBeforeEditRef.current = '';
      }
      closeMessageMenu();
      showToast('Message deleted for you only.', 'success', 'Deleted for me');
    } catch (error) {
      showAlert('Could not delete message', error instanceof Error ? error.message : 'Please try again.');
    }
  }

  function deleteForEveryone(message: UIMessage) {
    if (!me || message.sender_id !== me) return;
    confirmAction({
      title: 'Delete message for everyone?',
      message:
        'Are you sure? This message will be deleted for both you and the recipient and cannot be undone.',
      confirmText: 'Delete for everyone',
      destructive: true,
      onConfirm: () => {
        setTimeout(() => void performDeleteForEveryone(message), 80);
      },
    });
  }

  async function performDeleteForEveryone(message: UIMessage) {
    if (!me || message.sender_id !== me) return;
    try {
      const updated = await deleteMessageForEveryone(message.id);
      setMessages((previous) =>
        previous.map((item) => (item.id === updated.id ? updated : item)),
      );
      setReplyCache((previous) =>
        previous[updated.id] ? { ...previous, [updated.id]: updated } : previous,
      );
      if (replyTarget?.id === message.id) setReplyTarget(null);
      if (editingTarget?.id === message.id) {
        setEditingTarget(null);
        setText('');
        draftBeforeEditRef.current = '';
      }
      closeMessageMenu();
      showToast('Message deleted for everyone.', 'success', 'Deleted');
    } catch (error) {
      showAlert(
        'Could not delete for everyone',
        error instanceof Error ? error.message : 'Please try again.',
      );
    }
  }

  function highlightMessage(messageId: string) {
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    setHighlightId(messageId);
    highlightTimerRef.current = setTimeout(() => {
      setHighlightId(null);
      highlightTimerRef.current = null;
    }, 1400);
  }

  function finishJump() {
    pendingScrollIdRef.current = null;
    jumpStartedRef.current = null;
    jumpRefiningRef.current = false;
    lastJumpErrorRef.current = null;
  }

  function scheduleRefine(messageId: string, delay: number) {
    jumpRefiningRef.current = false;
    setTimeout(() => refineJumpToMessage(messageId), delay);
  }

  function handleListScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    scrollOffsetRef.current = contentOffset.y;
    // Inverted FlatList: offset 0 = newest message (bottom), max offset = oldest (top).
    setShowJumpLatest(contentOffset.y > 60);
    setShowJumpOldest(
      contentOffset.y + layoutMeasurement.height < contentSize.height - 60 || hasMore,
    );
  }

  /** Loads remaining older history (up to 10 pages) and scrolls to the uppermost message. */
  async function scrollToOldest() {
    finishJump();
    if (!me || !peerId) return;
    let oldest = messagesRef.current[messagesRef.current.length - 1]?.created_at;
    let hasOlderPages = hasMore;
    for (let page = 0; page < 10 && hasOlderPages; page++) {
      if (!oldest) break;
      const { data, error } = await supabase
        .from('messages')
        .select('*')
        .or(
          `and(sender_id.eq.${me},receiver_id.eq.${peerId}),and(sender_id.eq.${peerId},receiver_id.eq.${me})`,
        )
        .order('created_at', { ascending: false })
        .lt('created_at', oldest)
        .limit(PAGE_SIZE);
      if (error || !data || data.length === 0) break;
      const rows = data as Message[];
      setMessages((previous) => mergeMessages(previous, rows.filter(isVisibleMessage)));
      const pageOldest = rows[rows.length - 1]?.created_at;
      if (!pageOldest || rows.length < PAGE_SIZE || isCreatedBeforeClear(pageOldest)) {
        hasOlderPages = false;
        setHasMore(false);
        break;
      }
      oldest = pageOldest;
    }
    setTimeout(() => flatListRef.current?.scrollToEnd({ animated: true }), 120);
  }

  function coarseScrollToIndex(list: FlatList<UIMessage>, messageId: string) {
    const index = messagesRef.current.findIndex((message) => message.id === messageId);
    if (index < 0) return;
    list.scrollToIndex({ index, animated: false, viewPosition: 0.5 });
  }

  /** Measures the target row and corrects the scroll offset until it is centered. */
  function refineJumpToMessage(messageId: string) {
    if (pendingScrollIdRef.current !== messageId || jumpRefiningRef.current) return;
    const list = flatListRef.current;
    if (!list) return;
    jumpRefiningRef.current = true;
    jumpAttemptsRef.current += 1;

    const row = rowRefs.current.get(messageId);
    if (!row) {
      // Not rendered yet: retry the coarse jump (with freshly measured averages)
      // until the target enters the render window.
      if (jumpAttemptsRef.current < 20) {
        coarseScrollToIndex(list, messageId);
        scheduleRefine(messageId, 90);
      } else {
        finishJump();
      }
      return;
    }

    const listArea = listAreaRef.current;
    if (!listArea || typeof listArea.measureInWindow !== 'function' || typeof row.measureInWindow !== 'function') {
      if (jumpAttemptsRef.current < 20) scheduleRefine(messageId, 80);
      else finishJump();
      return;
    }
    listArea.measureInWindow((lx, ly, lw, lh) => {
      row.measureInWindow((rx, ry, rw, rh) => {
        if (pendingScrollIdRef.current !== messageId) return;
        const error = ry + rh / 2 - (ly + lh / 2);
        if (Math.abs(error) <= 60 || jumpAttemptsRef.current >= 20) {
          finishJump();
          return;
        }
        // Flip direction if the previous correction moved the target further away.
        if (
          lastJumpErrorRef.current != null &&
          Math.abs(error) > Math.abs(lastJumpErrorRef.current) + 40
        ) {
          jumpSignRef.current *= -1;
        }
        lastJumpErrorRef.current = error;
        const nextOffset = Math.max(
          0,
          scrollOffsetRef.current + jumpSignRef.current * error * 0.85,
        );
        scrollOffsetRef.current = nextOffset;
        list.scrollToOffset({ offset: nextOffset, animated: false });
        scheduleRefine(messageId, 70);
      });
    });
  }

  /** Attempts an instant jump to a message; returns false if the list isn't ready yet. */
  function attemptScrollToMessage(messageId: string): boolean {
    const list = flatListRef.current;
    if (!list) return false;
    const index = messagesRef.current.findIndex((message) => message.id === messageId);
    if (index < 0) return false;
    if (jumpStartedRef.current === messageId) return true;
    jumpStartedRef.current = messageId;
    jumpAttemptsRef.current = 0;
    jumpSignRef.current = -1;
    lastJumpErrorRef.current = null;
    highlightMessage(messageId);
    coarseScrollToIndex(list, messageId);
    scheduleRefine(messageId, 100);
    return true;
  }

  function scrollToOriginal(messageId: string) {
    if (pendingScrollIdRef.current !== messageId) {
      pendingScrollIdRef.current = messageId;
      jumpStartedRef.current = null;
    }
    if (attemptScrollToMessage(messageId)) return;
    // The message list unmounts while search results are shown, so retry as soon
    // as it mounts (and once more after layout settles) to jump directly to it.
    requestAnimationFrame(() => {
      if (pendingScrollIdRef.current === messageId) attemptScrollToMessage(messageId);
    });
    setTimeout(() => {
      if (pendingScrollIdRef.current === messageId) attemptScrollToMessage(messageId);
    }, 180);
  }

  useEffect(() => {
    if (searchOpen) return;
    const pendingId = pendingScrollIdRef.current;
    if (pendingId) attemptScrollToMessage(pendingId);
  }, [searchOpen, messages]);

  function handleScrollToIndexFailed(info: {
    index: number;
    highestMeasuredFrameIndex: number;
    averageItemLength: number;
  }) {
    const pendingId = pendingScrollIdRef.current;
    if (!pendingId) return;
    flatListRef.current?.scrollToOffset({
      offset: Math.max(0, info.index * info.averageItemLength),
      animated: false,
    });
    scheduleRefine(pendingId, 100);
  }

  const clearAttachment = useCallback(() => {
    if (sendingRef.current) return;
    setAttachment(null);
  }, []);

  async function pickAttachment() {
    if (sendingRef.current || editingTarget) return;
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images', 'videos'],
        allowsEditing: false,
        allowsMultipleSelection: false,
        quality: 1,
        videoMaxDuration: 60,
      });

      if (result.canceled || result.assets.length === 0) return;

      const picked = toPickedAttachment(result.assets[0]);
      if (!picked) {
        showAlert('Unsupported file', 'Please choose an image or a video.');
        return;
      }

      const validationError = validatePickedMedia(picked);
      if (validationError) {
        showAlert('Cannot attach this file', validationError);
        return;
      }

      setAttachment(picked);
    } catch (error) {
      showAlert(
        'Could not open your library',
        error instanceof Error ? error.message : 'Please try again.',
      );
    }
  }

  async function handleSend() {
    if (sendingRef.current || !me || !peerId || blockedEitherWay || !canChat) return;
    if (editingTarget) {
      await saveEdit();
      return;
    }

    const content = text.trim();
    if (!content && !attachment) return;

    stopTyping();
    const pendingReply =
      replyTarget && !replyTarget.localState ? replyTarget : null;
    const pendingAttachment = attachment;
    let storedContent: string | null = content || null;
    if (pendingReply) {
      const replySnapshot: ReplyPreview = {
        messageId: pendingReply.id,
        senderName: pendingReply.sender_id === me ? 'You' : peerName,
        textSnippet: replyPreview(pendingReply),
      };
      storedContent = encodeEnvelope({
        text: content,
        replyToMessageId: pendingReply.id,
        replyPreview: replySnapshot,
      });
    }

    sendingRef.current = true;
    setSending(true);

    const tempId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const optimistic: UIMessage = {
      id: tempId,
      sender_id: me,
      receiver_id: peerId,
      content: storedContent,
      media_url: pendingAttachment ? pendingAttachment.uri : null,
      media_type: pendingAttachment ? pendingAttachment.type : null,
      created_at: new Date().toISOString(),
      reactions: {},
      status: 'sent',
      read_at: null,
      is_edited: false,
      edited_at: null,
      localState: 'sending',
    };

    setMessages((previous) => mergeMessages(previous, [optimistic]));
    setText('');
    setReplyTarget(null);
    setAttachment(null);
    scrollToNewest();

    let mediaUrl: string | null = null;
    let mediaType: MediaType | null = null;

    try {
      if (pendingAttachment) {
        setUploadingType(pendingAttachment.type);
        setUploadProgress(0);
        const uploaded = await uploadMediaToCloudinary(
          pendingAttachment.uri,
          pendingAttachment.type,
          (progress) => {
            setUploadProgress(progress);
          },
        );
        mediaUrl = uploaded.url;
        mediaType = uploaded.type;
      }

      const { data, error } = await supabase
        .from('messages')
        .insert({
          sender_id: me,
          receiver_id: peerId,
          content: storedContent,
          media_url: mediaUrl,
          media_type: mediaType,
        })
        .select()
        .single();

      if (error) throw error;

      const saved = data as Message;
      setMessages((previous) =>
        mergeMessages(previous.filter((message) => message.id !== tempId), [saved]),
      );
    } catch (error) {
      if (isNetworkError(error)) {
        // WhatsApp-style offline outbox: keep the bubble with a single grey tick
        // and retry automatically once the network is back.
        await enqueueOutbox({
          tempId,
          senderId: me,
          receiverId: peerId,
          content: storedContent,
          createdAt: optimistic.created_at,
          attachment: pendingAttachment,
          mediaUrl,
          mediaType,
        });
        setMessages((previous) =>
          previous.map((m) =>
            m.id === tempId
              ? {
                  ...m,
                  localState: 'pending',
                  media_url: mediaUrl ?? m.media_url,
                  media_type: mediaType ?? m.media_type,
                }
              : m,
          ),
        );
        showToast('No internet — will send when you are back online.', 'info', 'Waiting for network');
      } else {
        // Server rejection: roll back and restore the draft.
        setMessages((previous) => previous.filter((message) => message.id !== tempId));
        setAttachment(pendingAttachment);
        setText(content);
        setReplyTarget(pendingReply);
        const message = error instanceof Error ? error.message : 'Please try again.';
        const hint = /reply_to_id|schema cache|column .* does not exist/i.test(message)
          ? ' Run supabase_features_migration.sql in the Supabase SQL Editor, then try again.'
          : '';
        showAlert('Message not sent', `${message}${hint}`);
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
      setUploadingType(null);
      setUploadProgress(null);
    }
  }

  const flushOutbox = useCallback(async () => {
    if (!me || !peerId || outboxFlushingRef.current || !canChatRef.current) return;
    outboxFlushingRef.current = true;
    try {
      const allQueued = await getOutboxEntries();
      const stale = allQueued.filter(
        (entry) =>
          entry.senderId === me &&
          entry.receiverId === peerId &&
          isCreatedBeforeClear(entry.createdAt),
      );
      for (const entry of stale) await removeOutboxEntry(entry.tempId);
      const queued = allQueued.filter(
        (entry: OutboxEntry) =>
          entry.senderId === me &&
          entry.receiverId === peerId &&
          !isCreatedBeforeClear(entry.createdAt),
      );
      for (const entry of queued) {
        let mediaUrl = entry.mediaUrl ?? null;
        let mediaType = entry.mediaType ?? null;
        try {
          if (!mediaUrl && entry.attachment) {
            const uploaded = await uploadMediaToCloudinary(entry.attachment.uri, entry.attachment.type);
            mediaUrl = uploaded.url;
            mediaType = uploaded.type;
            await updateOutboxEntry(entry.tempId, { mediaUrl, mediaType });
            setMessages((previous) =>
              previous.map((m) =>
                m.id === entry.tempId ? { ...m, media_url: mediaUrl, media_type: mediaType } : m,
              ),
            );
          }
          const { data, error } = await supabase
            .from('messages')
            .insert({
              sender_id: entry.senderId,
              receiver_id: entry.receiverId,
              content: entry.content,
              media_url: mediaUrl,
              media_type: mediaType,
            })
            .select()
            .single();
          if (error) throw error;
          await removeOutboxEntry(entry.tempId);
          setMessages((previous) =>
            mergeMessages(previous.filter((m) => m.id !== entry.tempId), [data as Message]),
          );
        } catch (error) {
          if (isNetworkError(error)) break;
          await removeOutboxEntry(entry.tempId);
          setMessages((previous) => previous.filter((m) => m.id !== entry.tempId));
          showAlert('Message not sent', error instanceof Error ? error.message : 'Please try again.');
        }
      }
    } finally {
      outboxFlushingRef.current = false;
    }
  }, [me, peerId]);

  useEffect(() => {
    if (!me || !peerId || !appActive || !canChat) return;
    const hasPending = messages.some((m) => m.localState === 'pending');
    if (!hasPending) return;
    void flushOutbox();
    const timer = setInterval(() => void flushOutbox(), 4000);
    return () => clearInterval(timer);
  }, [me, peerId, appActive, canChat, messages, flushOutbox]);

  function confirmDeleteChat() {
    if (!me || !peerId || deletingChat) return;
    confirmAction({
      title: 'Clear this chat?',
      message: `Messages with ${peerName} will be hidden for you only — ${peerName} keeps their copy.`,
      confirmText: 'Clear for me',
      destructive: true,
      onConfirm: () => {
        void deleteConversation();
      },
    });
  }

  async function deleteConversation() {
    if (!me || !peerId || deletingChat) return;
    setDeletingChat(true);
    try {
      const { data } = await supabase.auth.getSession();
      const prefs = readChatPrefs(data.session?.user);
      const nextClearedAt = await clearChatForPeer(prefs, peerId);
      clearedAtRef.current = nextClearedAt;
      setClearedAt(nextClearedAt);
      setPeerTyping(false);
      setReplyTarget(null);
      setEditingTarget(null);
      setAttachment(null);
      draftBeforeEditRef.current = '';
      closeMessageMenu();
      setMessages([]);
      setReplyCache({});
      setHasMore(false);
      scrollToNewest();
      showToast('Chat cleared. New messages will start a fresh chat.', 'success', 'Done');
      if (router.canGoBack()) router.back();
      else router.replace('/(tabs)');
    } catch (error) {
      showAlert('Could not clear chat', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setDeletingChat(false);
    }
  }

  function confirmBlockPeer() {
    if (!me || !peerId || blocking) return;
    confirmAction({
      title: blockedByMe ? `Unblock ${peerName}?` : `Block ${peerName}?`,
      message: blockedByMe
        ? `${peerName} will be able to message and call you again.`
        : `Blocked contacts can't send you messages or call you, and this chat will be hidden from your list.`,
      confirmText: blockedByMe ? 'Unblock' : 'Block',
      destructive: !blockedByMe,
      onConfirm: () => { void toggleBlockPeer(); },
    });
  }

  async function toggleBlockPeer() {
    if (!me || !peerId || blocking) return;
    const shouldBlock = !blockedByMe;
    setBlocking(true);
    try {
      if (shouldBlock) {
        await blockPeer(me, peerId);
        setBlockedByMe(true);
        blockedRef.current = true;
        setBlockedEitherWay(true);
        showToast(`${peerName} blocked.`, 'success', 'Done');
        if (router.canGoBack()) router.back();
        else router.replace('/(tabs)');
      } else {
        await unblockPeer(me, peerId);
        setBlockedByMe(false);
        const either = await isBlockedBetween(me, peerId);
        blockedRef.current = either;
        setBlockedEitherWay(either);
        showToast(`${peerName} unblocked.`, 'success', 'Done');
        setAttempt((value) => value + 1);
      }
    } catch (error) {
      showAlert(
        shouldBlock ? 'Could not block user' : 'Could not unblock user',
        error instanceof Error ? error.message : 'Please try again.',
      );
    } finally {
      setBlocking(false);
    }
  }

  function handleStartCall(kind: CallKind) {
    if (!peerId || !peer || blockedEitherWay || !canChat) return;
    void startOutgoingCall(peerId, kind).catch((error) => {
      showAlert(
        'Could not start call',
        error instanceof Error ? error.message : 'Please try again.',
      );
    });
  }

  const viaInvite = Array.isArray(params.via) ? params.via[0] === 'invite' : params.via === 'invite';

  async function handleSendChatRequest() {
    if (!peerId || requestBusy || blockedEitherWay) return;
    setRequestError(null);
    try {
      const intro = validateIntroMessage(introText);
      setRequestBusy(true);
      const row = await sendChatRequest(peerId, intro, viaInvite);
      setIntroText('');
      setRequestState({
        status: 'pending_outgoing',
        request: row,
        canChat: false,
        serverEnforced: true,
        cooldownUntil: null,
      });
      requestStateRef.current = {
        status: 'pending_outgoing',
        request: row,
        canChat: false,
        serverEnforced: true,
        cooldownUntil: null,
      };
      showToast('Chat request sent.', 'success', 'Done');
    } catch (error) {
      setRequestError(error instanceof Error ? error.message : 'Could not send chat request.');
    } finally {
      setRequestBusy(false);
    }
  }

  function promptCancelRequest() {
    const req = requestState.request;
    if (!req || requestBusy) return;
    confirmAction({
      title: 'Cancel chat request?',
      message: `Your request to ${peerName} will be removed.`,
      confirmText: 'Cancel request',
      destructive: true,
      onConfirm: () => { void handleCancelRequest(req.id); },
    });
  }

  async function handleCancelRequest(requestId: string) {
    setRequestBusy(true);
    try {
      await cancelChatRequest(requestId);
      setRequestState({
        status: 'none',
        request: null,
        canChat: false,
        serverEnforced: true,
        cooldownUntil: null,
      });
      requestStateRef.current = {
        status: 'none',
        request: null,
        canChat: false,
        serverEnforced: true,
        cooldownUntil: null,
      };
      showToast('Chat request cancelled.', 'success', 'Done');
    } catch (error) {
      showAlert('Could not cancel request', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setRequestBusy(false);
    }
  }

  async function handleRespondRequest(decision: 'accepted' | 'declined') {
    const req = requestState.request;
    if (!req || requestBusy) return;
    setRequestBusy(true);
    try {
      const updated = await respondToChatRequest(req.id, decision);
      const next: ChatRequestState = {
        status: decision,
        request: updated,
        canChat: decision === 'accepted',
        serverEnforced: true,
        cooldownUntil:
          decision === 'declined'
            ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
            : null,
      };
      setRequestState(next);
      requestStateRef.current = next;
      if (decision === 'declined' && me && peerId) {
        await discardOutboxEntriesForPair(me, peerId);
        setMessages((previous) => previous.filter((m) => m.localState !== 'pending'));
      }
      showToast(
        decision === 'accepted' ? `You and ${peerName} can now chat.` : 'Chat request declined.',
        'success',
        'Done',
      );
    } catch (error) {
      showAlert(
        decision === 'accepted' ? 'Could not accept request' : 'Could not decline request',
        error instanceof Error ? error.message : 'Please try again.',
      );
    } finally {
      setRequestBusy(false);
    }
  }

  function promptDeclineRequest() {
    confirmAction({
      title: 'Decline chat request?',
      message: `${peerName} won't be able to message or call you. They can request again after 24 hours.`,
      confirmText: 'Decline',
      destructive: true,
      onConfirm: () => { void handleRespondRequest('declined'); },
    });
  }

  async function handleRetryDeclinedRequest() {
    const req = requestState.request;
    if (!peerId || !req || requestBusy) return;
    setRequestBusy(true);
    setRequestError(null);
    try {
      await cancelChatRequest(req.id);
      const row = await sendChatRequest(peerId, null, viaInvite);
      const next: ChatRequestState = {
        status: 'pending_outgoing',
        request: row,
        canChat: false,
        serverEnforced: true,
        cooldownUntil: null,
      };
      setRequestState(next);
      requestStateRef.current = next;
      showToast('Chat request sent.', 'success', 'Done');
    } catch (error) {
      setRequestError(error instanceof Error ? error.message : 'Could not send chat request.');
    } finally {
      setRequestBusy(false);
    }
  }

  async function handleForward(recipientIds: string[]) {
    const target = forwardTarget;
    if (!target || !me || recipientIds.length === 0) return;
    const count = await forwardMessageToUsers(target, me, recipientIds);
    if (count > 0) {
      showToast(`Forwarded to ${count} ${count === 1 ? 'chat' : 'chats'}`, 'success', 'Done');
    }
  }

  const messageById = useMemo(() => {
    const map = new Map<string, Message>();
    for (const message of messages) map.set(message.id, message);
    for (const [id, message] of Object.entries(replyCache)) {
      if (!map.has(id) && isVisibleMessage(message)) map.set(id, message);
    }
    return map;
  }, [messages, replyCache]);

  // Auto-translate the most recent incoming text messages when enabled.
  useEffect(() => {
    if (!autoTranslate || !translateLanguage || !peerId) return;
    const candidates = messages
      .filter((m) =>
        m.sender_id === peerId &&
        !m.localState &&
        !parseMessageContent(m.content).isDeleted &&
        parseMessageContent(m.content).text.trim().length > 0,
      )
      .slice(0, 12);

    for (const message of candidates) {
      const key = `${message.id}:${translateLanguage}`;
      if (translations[key] || autoTranslatePendingRef.current.has(key)) continue;
      autoTranslatePendingRef.current.add(key);
      void translateText(parseMessageContent(message.content).text.trim(), translateLanguage)
        .then((result) => {
          setTranslations((prev) => ({ ...prev, [key]: result.text }));
        })
        .catch(() => {})
        .finally(() => {
          autoTranslatePendingRef.current.delete(key);
        });
    }
  }, [autoTranslate, translateLanguage, peerId, messages, translations]);

  // Full-conversation search (not limited to the currently loaded page).
  useEffect(() => {
    if (!searchOpen || !searchQuery.trim() || !me || !peerId) {
      setSearchResults([]);
      setSearchActiveIndex(0);
      setSearchLoading(false);
      return;
    }

    let cancelled = false;
    setSearchLoading(true);
    const query = searchQuery.trim();
    const needle = query.toLowerCase();
    const filterText = (m: Message) =>
      isVisibleMessage(m) && parseMessageContent(m.content).text.toLowerCase().includes(needle);
    const local = messages.filter(filterText);

    const timer = setTimeout(() => {
      const escaped = query.replace(/[%_,\\]/g, '\\$&');
      void Promise.resolve(
        supabase
          .from('messages')
          .select('*')
          .or(
            `and(sender_id.eq.${me},receiver_id.eq.${peerId}),and(sender_id.eq.${peerId},receiver_id.eq.${me})`,
          )
          .ilike('content', `%${escaped}%`)
          .order('created_at', { ascending: false })
          .limit(100),
      )
        .then(({ data }) => {
          if (cancelled) return;
          const remote = ((data ?? []) as Message[]).filter(filterText);
          const merged = new Map<string, Message>();
          for (const row of remote) merged.set(row.id, row);
          for (const row of local) merged.set(row.id, row);
          setSearchResults(Array.from(merged.values()).sort(compareMessagesDesc));
          setSearchActiveIndex(0);
        })
        .catch(() => {
          if (!cancelled) setSearchResults(local);
        })
        .finally(() => {
          if (!cancelled) setSearchLoading(false);
        });
    }, 220);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchOpen, searchQuery, me, peerId, messages]);

  async function jumpToMessage(id: string) {
    pendingScrollIdRef.current = id;
    setSearchOpen(false);
    if (messagesRef.current.some((m) => m.id === id)) {
      scrollToOriginal(id);
      return;
    }
    if (!me || !peerId) return;
    let oldest = messagesRef.current[messagesRef.current.length - 1]?.created_at;
    for (let page = 0; page < 10; page++) {
      if (!oldest) break;
      const { data, error } = await supabase
        .from('messages')
        .select('*')
        .or(
          `and(sender_id.eq.${me},receiver_id.eq.${peerId}),and(sender_id.eq.${peerId},receiver_id.eq.${me})`,
        )
        .order('created_at', { ascending: false })
        .lt('created_at', oldest)
        .limit(PAGE_SIZE);
      if (error || !data || data.length === 0) break;
      const pageRows = data as Message[];
      const rows = pageRows.filter(isVisibleMessage);
      setMessages((previous) => mergeMessages(previous, rows));
      if (rows.some((row) => row.id === id)) {
        setTimeout(() => scrollToOriginal(id), 150);
        return;
      }
      oldest = pageRows[pageRows.length - 1]?.created_at ?? oldest;
      if (pageRows.length < PAGE_SIZE) break;
    }
    showToast('This message is older than the loaded history.', 'info', 'Search');
  }

  const canSend =
    (text.trim().length > 0 || attachment != null) && !sending && !blockedEitherWay && canChat;
  const pinnedMessages = useMemo(() => {
    const result: Message[] = [];
    for (const id of [...pinnedIds].reverse()) {
      const message = messageById.get(id);
      if (message) result.push(message);
    }
    return result;
  }, [pinnedIds, messageById]);
  const starredMessages = useMemo(() => {
    const result: Message[] = [];
    for (const id of [...starredIds].reverse()) {
      const message = messageById.get(id);
      if (message) result.push(message);
    }
    return result;
  }, [starredIds, messageById]);
  const pinnedBannerMessage = pinnedMessages[0] ?? null;

  const options: ChatOptionItem[] = [
    {
      key: 'search',
      label: 'Search messages',
      icon: 'search-outline',
      onPress: () => {
        setOptionsOpen(false);
        setSearchOpen(true);
        setSearchQuery('');
        setSearchResults([]);
      },
    },
    {
      key: 'contact',
      label: 'View contact',
      icon: 'person-outline',
      onPress: () => {
        setOptionsOpen(false);
        if (peerId) router.push({ pathname: '/contact/[userId]', params: { userId: peerId } });
      },
    },
    {
      key: 'pinned',
      label: `Pinned messages${pinnedMessages.length > 0 ? ` (${pinnedMessages.length})` : ''}`,
      icon: 'pin-outline',
      onPress: () => { setOptionsOpen(false); setListSheet('pinned'); },
    },
    {
      key: 'starred',
      label: `Starred messages${starredMessages.length > 0 ? ` (${starredMessages.length})` : ''}`,
      icon: 'star-outline',
      onPress: () => { setOptionsOpen(false); setListSheet('starred'); },
    },
    {
      key: 'block',
      label: blockedByMe ? `Unblock ${peerName}` : `Block ${peerName}`,
      icon: blockedByMe ? 'checkmark-circle-outline' : 'ban-outline',
      destructive: !blockedByMe,
      onPress: () => { setOptionsOpen(false); confirmBlockPeer(); },
    },
    {
      key: 'clear',
      label: 'Clear chat',
      icon: 'trash-outline',
      destructive: true,
      onPress: () => { setOptionsOpen(false); confirmDeleteChat(); },
    },
  ];
  const displayError = loadError ?? profileError;
  const showEmptyState =
    !loadingInitial && !displayError && !requestLoading && canChat && messages.length === 0;

  // Prefer the freshest realtime version of the selected message.
  const activeSelected = selectedMessage
    ? messages.find((item) => item.id === selectedMessage.id) ?? selectedMessage
    : null;
  const activeInfoMessage = infoMessage
    ? messages.find((item) => item.id === infoMessage.id) ?? infoMessage
    : null;
  const lightboxMessage = lightbox
    ? messages.find((item) => item.id === lightbox.messageId) ?? null
    : null;
  const reactionDetailMessage = reactionDetails
    ? messages.find((item) => item.id === reactionDetails.messageId) ?? null
    : null;
  const activeSelectedParsed = activeSelected
    ? parseMessageContent(activeSelected.content)
    : null;
  const activeSelectedDeleted = Boolean(activeSelectedParsed?.isDeleted);
  const showReactionBar =
    activeSelected != null &&
    !activeSelected.localState &&
    !activeSelectedDeleted;
  const reactionBarTop = selectedAnchor
    ? Math.max(insets.top + 8, Math.min(selectedAnchor.y - 66, windowHeight - 360))
    : Math.max(insets.top + 72, 100);

  const showPermissionCard =
    !canChat &&
    !blockedEitherWay &&
    !requestLoading &&
    !displayError &&
    (requestState.status === 'none' || requestState.status === 'declined');

  const declinedByMe =
    requestState.status === 'declined' && requestState.request?.requester_id === me;

  const permissionCard = showPermissionCard ? (
    <View style={[styles.overlay, styles.gateOverlay]} pointerEvents="box-none">
      <View style={[styles.gateCard, { paddingHorizontal: isCompact ? 18 : 24 }]}>
        <View style={styles.gateIcon}>
          <Ionicons
            name={requestState.status === 'declined' ? 'hand-left-outline' : 'lock-closed-outline'}
            size={28}
            color={colors.primaryText}
          />
        </View>
        {requestState.status === 'declined' ? (
          <>
            <Text style={styles.gateTitle}>Chat request declined</Text>
            <Text style={styles.overlayText}>
              {declinedByMe
                ? canRetryDeclinedRequest(requestState.request)
                  ? `You can send ${peerName} a new chat request now.`
                  : `Wait 24 hours before sending ${peerName} another chat request.`
                : `${peerName} declined your chat request. Messaging and calling are not available.`}
            </Text>
            {declinedByMe && canRetryDeclinedRequest(requestState.request) ? (
              <Pressable
                style={({ pressed }) => [styles.gatePrimaryButton, pressed && styles.pressed]}
                disabled={requestBusy}
                onPress={() => void handleRetryDeclinedRequest()}
                accessibilityRole="button"
              >
                {requestBusy ? (
                  <ActivityIndicator size="small" color={colors.textOnPrimary} />
                ) : (
                  <Text style={styles.gatePrimaryButtonText}>Send a new request</Text>
                )}
              </Pressable>
            ) : null}
          </>
        ) : (
          <>
            <Text style={styles.gateTitle}>Say hello before chatting</Text>
            <Text style={styles.overlayText}>
              Send a chat request to {peerName} before messaging or calling. You can include one short intro message.
            </Text>
            {viaInvite ? (
              <Text style={styles.gateNote}>Opened from {peerName}'s invite link</Text>
            ) : null}
            <TextInput
              style={styles.gateInput}
              value={introText}
              onChangeText={(value) => {
                setIntroText(value);
                setRequestError(null);
              }}
              placeholder="Intro message (optional)"
              placeholderTextColor={colors.textMuted}
              multiline
              maxLength={MAX_INTRO_LENGTH}
              editable={!requestBusy}
              textAlignVertical="top"
              accessibilityLabel="Optional text-only intro message"
            />
            <View style={styles.gateInputFooter}>
              <Text style={styles.gateCounter}>{introText.length}/{MAX_INTRO_LENGTH} · Text only, no links</Text>
              <Pressable
                style={({ pressed }) => [
                  styles.gatePrimaryButton,
                  pressed && styles.pressed,
                  requestBusy && styles.disabled,
                ]}
                disabled={requestBusy}
                onPress={() => void handleSendChatRequest()}
                accessibilityRole="button"
                accessibilityLabel="Send chat request"
              >
                {requestBusy ? (
                  <ActivityIndicator size="small" color={colors.textOnPrimary} />
                ) : (
                  <>
                    <Ionicons name="paper-plane-outline" size={16} color={colors.textOnPrimary} />
                    <Text style={styles.gatePrimaryButtonText}>Send request</Text>
                  </>
                )}
              </Pressable>
            </View>
            {requestError ? <Text style={styles.gateError}>{requestError}</Text> : null}
          </>
        )}
      </View>
    </View>
  ) : null;

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      {/* WhatsApp-style header: profile block on the left, call & menu on the right */}
      <View style={[styles.header, { paddingHorizontal: isCompact ? 4 : 8 }]}>
        <Pressable
          style={({ pressed }) => [styles.headerIconButton, pressed && styles.pressed]}
          onPress={() => {
            if (router.canGoBack()) {
              router.back();
            } else {
              router.replace('/(tabs)');
            }
          }}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          hitSlop={6}
        >
          <Ionicons name="arrow-back" size={22} color={colors.text} />
        </Pressable>

        <Avatar
          name={peer ? peerName : '?'}
          uri={peerAvatarUri}
          size={38}
          onPress={() => {
            if (peerId) {
              router.push({
                pathname: '/contact/[userId]',
                params: { userId: peerId, online: peerOnline ? '1' : '0' },
              });
            }
          }}
          accessibilityLabel={`View ${peerName}'s contact info`}
        />

        <Pressable
          style={({ pressed }) => [styles.headerProfile, pressed && styles.pressed]}
          onPress={() => {
            if (peerId) {
              router.push({
                pathname: '/contact/[userId]',
                params: { userId: peerId, online: peerOnline ? '1' : '0' },
              });
            }
          }}
          accessibilityRole="button"
          accessibilityLabel={`View ${peerName}'s contact info`}
          hitSlop={4}
        >
          <Text style={styles.headerTitle} numberOfLines={1} maxFontSizeMultiplier={1.1}>
            {peer ? peerName : 'Chat'}
          </Text>
          <Text
            style={[styles.headerSubtitle, (peerTyping || peerOnline) && styles.headerSubtitleOnline]}
            numberOfLines={1}
            maxFontSizeMultiplier={1.1}
          >
            {peerTyping
              ? 'typing…'
              : peerOnline
                ? 'Online'
                : formatLastSeen(peer?.last_seen_at, peer?.hide_last_seen === true)}
          </Text>
        </Pressable>

        {/* Tap phone for voice, chevron for call options */}
        <View style={styles.callGroup}>
          <Pressable
            style={({ pressed }) => [
              styles.headerIconButton,
              pressed && styles.pressed,
              (!peer || deletingChat || !canChat) && styles.disabled,
            ]}
            onPress={() => handleStartCall('voice')}
            disabled={!peer || deletingChat || !canChat}
            accessibilityRole="button"
            accessibilityLabel={`Start voice call with ${peerName}`}
            hitSlop={4}
          >
            <Ionicons name="call" size={20} color={colors.text} />
          </Pressable>
          <Pressable
            style={({ pressed }) => [
              styles.callChevronButton,
              pressed && styles.pressed,
              (!peer || deletingChat || !canChat) && styles.disabled,
            ]}
            onPress={() => setCallMenuOpen(true)}
            disabled={!peer || deletingChat || !canChat}
            accessibilityRole="button"
            accessibilityLabel={`More call options for ${peerName}`}
            hitSlop={6}
          >
            <Ionicons name="chevron-down" size={11} color={colors.text} />
          </Pressable>
        </View>

        <Pressable
          style={({ pressed }) => [styles.headerIconButton, pressed && styles.pressed]}
          onPress={() => setOptionsOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={`More options for ${peerName}`}
          hitSlop={4}
        >
          <Ionicons name="ellipsis-vertical" size={20} color={colors.text} />
        </Pressable>
      </View>

      {searchOpen ? (
        <ChatSearchBar
          query={searchQuery}
          onQueryChange={setSearchQuery}
          resultCount={searchResults.length}
          activeIndex={searchActiveIndex}
          loading={searchLoading}
          onPrev={() =>
            setSearchActiveIndex((i) =>
              searchResults.length === 0 ? 0 : (i - 1 + searchResults.length) % searchResults.length,
            )
          }
          onNext={() =>
            setSearchActiveIndex((i) =>
              searchResults.length === 0 ? 0 : (i + 1) % searchResults.length,
            )
          }
          onClose={() => {
            setSearchOpen(false);
            setSearchQuery('');
            setSearchResults([]);
          }}
        />
      ) : null}

      <KeyboardAvoidingView style={styles.flex} behavior={keyboardBehavior}>
        {searchOpen && searchQuery.trim().length > 0 ? (
          <ChatSearchResults
            query={searchQuery}
            results={searchResults}
            loading={searchLoading}
            activeIndex={searchActiveIndex}
            myUserId={me}
            peerName={peerName}
            onSelect={(message) => void jumpToMessage(message.id)}
          />
        ) : (
        <View ref={listAreaRef} style={styles.listArea}>
          {pinnedBannerMessage ? (
            <View style={styles.pinnedBanner}>
              <Ionicons name="pin" size={15} color={colors.warning} />
              <Pressable
                style={styles.pinnedBannerBody}
                onPress={() => scrollToOriginal(pinnedBannerMessage.id)}
                accessibilityRole="button"
                accessibilityLabel="Jump to pinned message"
              >
                <Text style={styles.pinnedBannerTitle}>
                  Pinned · {pinnedBannerMessage.sender_id === me ? 'You' : peerName}
                </Text>
                <Text style={styles.pinnedBannerPreview} numberOfLines={1}>
                  {messagePreview(pinnedBannerMessage)}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => void togglePinMessage(pinnedBannerMessage)}
                style={styles.pinnedBannerClose}
                accessibilityRole="button"
                accessibilityLabel="Unpin message"
                hitSlop={8}
              >
                <Ionicons name="close" size={16} color={colors.textMuted} />
              </Pressable>
            </View>
          ) : null}
          <FlatList
            key={`${peerId}:${clearedAt ?? 'none'}`}
            ref={flatListRef}
            data={messages}
            inverted
            keyExtractor={(item) => item.id}
            onScroll={handleListScroll}
            scrollEventThrottle={16}
            onScrollToIndexFailed={handleScrollToIndexFailed}
            renderItem={({ item, index }) => {
              const parsedReplyId = parseMessageContent(item.content).replyToMessageId;
              const repliedMessage = parsedReplyId
                ? messageById.get(parsedReplyId) ?? null
                : null;
              const olderMessage = messages[index + 1];
              const showDateChip =
                !olderMessage || dayKey(olderMessage.created_at) !== dayKey(item.created_at);
              return (
                <View
                  ref={(node) => {
                    if (node) rowRefs.current.set(item.id, node);
                    else rowRefs.current.delete(item.id);
                  }}
                >
                  {showDateChip ? (
                    <View style={styles.dateChipWrap} pointerEvents="none">
                      <Text style={styles.dateChip} maxFontSizeMultiplier={1}>
                        {formatDateSeparator(item.created_at)}
                      </Text>
                    </View>
                  ) : null}
                  <MessageBubble
                    message={item}
                    isOwn={item.sender_id === me}
                    currentUserId={me}
                    mediaSize={mediaSize}
                    repliedMessage={repliedMessage}
                    replyAuthorName={repliedMessage?.sender_id === me ? 'You' : peerName}
                    highlighted={highlightId === item.id}
                    showBlueTicks={myBlueTicks}
                    isPinned={pinnedIds.includes(item.id)}
                    isStarred={starredIds.includes(item.id)}
                    shortDate={formatShortDate(item.created_at)}
                    translatedText={autoTranslate ? translations[`${item.id}:${translateLanguage}`] ?? null : null}
                    translatedLanguage={autoTranslate ? languageName(translateLanguage) : null}
                    onTap={openInfoMenu}
                    onMorePress={openInfoMenu}
                    onReply={startReply}
                    onLongPress={openMessageMenu}
                    onReactionPress={(message, emoji) =>
                      setReactionDetails({ messageId: message.id, emoji })
                    }
                    onQuotePress={scrollToOriginal}
                    onOpenImage={(uri) => setLightbox({ uri, messageId: item.id })}
                  />
                </View>
              );
            }}
            contentContainerStyle={[
              styles.messagesContent,
              { paddingHorizontal: isCompact ? 8 : 12 },
            ]}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
            onEndReached={() => void loadOlder()}
            onEndReachedThreshold={0.4}
            ListFooterComponent={
              loadingOlder ? (
                <View style={styles.olderLoader}>
                  <ActivityIndicator size="small" color={colors.primary} />
                </View>
              ) : undefined
            }
            showsVerticalScrollIndicator={false}
          />

          {/* WhatsApp-style animated arrows: jump to uppermost / latest message */}
          <View style={styles.jumpArrowsWrap} pointerEvents="box-none">
            <Animated.View
              pointerEvents={showJumpOldest ? 'auto' : 'none'}
              style={[
                styles.jumpArrowPosition,
                styles.jumpArrowUppermost,
                {
                  opacity: jumpOldestAnim,
                  transform: [
                    {
                      scale: jumpOldestAnim.interpolate({
                        inputRange: [0, 1],
                        outputRange: [0.7, 1],
                        extrapolate: 'clamp',
                      }),
                    },
                  ],
                },
              ]}
            >
              <Pressable
                onPress={() => void scrollToOldest()}
                style={({ pressed }) => [styles.jumpArrowButton, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Scroll to uppermost message"
                hitSlop={6}
              >
                <Animated.View
                  style={{
                    transform: [{ translateY: Animated.multiply(arrowBobAnim, -1) }],
                  }}
                >
                  <Ionicons name="arrow-up" size={19} color={colors.primaryText} />
                </Animated.View>
              </Pressable>
            </Animated.View>

            <Animated.View
              pointerEvents={showJumpLatest ? 'auto' : 'none'}
              style={[
                styles.jumpArrowPosition,
                styles.jumpArrowLatest,
                {
                  opacity: jumpLatestAnim,
                  transform: [
                    {
                      scale: jumpLatestAnim.interpolate({
                        inputRange: [0, 1],
                        outputRange: [0.7, 1],
                        extrapolate: 'clamp',
                      }),
                    },
                  ],
                },
              ]}
            >
              <Pressable
                onPress={() => scrollToNewest(true)}
                style={({ pressed }) => [styles.jumpArrowButton, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Scroll to latest message"
                hitSlop={6}
              >
                <Animated.View style={{ transform: [{ translateY: arrowBobAnim }] }}>
                  <Ionicons name="arrow-down" size={19} color={colors.primaryText} />
                </Animated.View>
              </Pressable>
            </Animated.View>
          </View>

          {loadingInitial ? (
            <View style={styles.overlay} pointerEvents="none">
              <ActivityIndicator size="large" color={colors.primary} />
              <Text style={styles.overlayText}>Loading messages…</Text>
            </View>
          ) : null}

          {displayError ? (
            <View style={styles.overlay}>
              <View style={styles.errorIcon}>
                <Ionicons name="alert-circle-outline" size={32} color={colors.danger} />
              </View>
              <Text style={styles.overlayTitle}>Could not load this chat</Text>
              <Text style={styles.overlayText}>{displayError}</Text>
              <Pressable
                style={({ pressed }) => [styles.retryButton, pressed && styles.pressed]}
                onPress={() => setAttempt((value) => value + 1)}
                accessibilityRole="button"
              >
                <Ionicons name="refresh" size={16} color={colors.textOnPrimary} />
                <Text style={styles.retryButtonText}>Try again</Text>
              </Pressable>
            </View>
          ) : null}

          {showEmptyState ? (
            <View style={styles.overlay} pointerEvents="none">
              <View style={styles.emptyIcon}>
                <Ionicons name="chatbubble-ellipses-outline" size={32} color={colors.primary} />
              </View>
              <Text style={styles.overlayTitle}>No messages yet</Text>
              <Text style={styles.overlayText}>Say hi to {peer ? peerName : 'them'} 👋</Text>
            </View>
          ) : null}
          {permissionCard}
        </View>
        )}

        {/* Pending attachment preview */}
        {attachment ? (
          <View
            style={[styles.attachmentBar, { marginHorizontal: isCompact ? 8 : 12 }]}
          >
            {attachment.type === 'image' ? (
              <Image source={{ uri: attachment.uri }} style={styles.attachmentThumb} contentFit="cover" />
            ) : (
              <View style={[styles.attachmentThumb, styles.videoThumb]}>
                <Ionicons name="videocam" size={22} color={colors.textOnPrimary} />
              </View>
            )}
            <View style={styles.attachmentInfo}>
              <Text style={styles.attachmentTitle} numberOfLines={1}>
                {attachment.type === 'image' ? 'Photo' : 'Video'} ready to send
              </Text>
              <Text style={styles.attachmentMeta} numberOfLines={1}>
                {[
                  attachment.fileName,
                  attachment.fileSize != null ? formatBytes(attachment.fileSize) : null,
                  attachment.type === 'video' && attachment.durationMs != null
                    ? `${Math.round(attachment.durationMs / 1000)}s`
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            </View>
            <Pressable
              onPress={clearAttachment}
              style={({ pressed }) => [styles.removeAttachment, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Remove attachment"
              hitSlop={8}
            >
              <Ionicons name="close" size={18} color={colors.textMuted} />
            </Pressable>
          </View>
        ) : null}

        {/* Upload indicator */}
        {sending && uploadProgress != null ? (
          <View style={[styles.uploadBar, { marginHorizontal: isCompact ? 8 : 12 }]}>
            <View style={styles.uploadRow}>
              <Ionicons name="cloud-upload-outline" size={16} color={colors.primaryText} />
              <Text style={styles.uploadText}>
                Uploading {uploadingType === 'video' ? 'video' : 'photo'}… {Math.round(uploadProgress * 100)}%
              </Text>
            </View>
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${Math.round(uploadProgress * 100)}%` }]} />
            </View>
          </View>
        ) : null}

        {/* Editing / reply banner above composer */}
        {editingTarget ? (
          <View
            style={[
              styles.replyComposerBar,
              styles.editComposerBar,
              { marginHorizontal: isCompact ? 8 : Math.max(horizontalPadding, 12) },
            ]}
          >
            <View style={[styles.replyComposerAccent, styles.editComposerAccent]} />
            <View style={styles.replyComposerBody}>
              <Text style={[styles.replyComposerTitle, styles.editComposerTitle]} numberOfLines={1}>
                Editing message
              </Text>
              <Text style={styles.replyComposerPreview} numberOfLines={1}>
                {parseMessageContent(editingTarget.content).text.trim() || 'Message'}
              </Text>
            </View>
            <Pressable
              onPress={cancelEdit}
              style={({ pressed }) => [styles.replyComposerClose, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Cancel editing"
              hitSlop={8}
            >
              <Ionicons name="close" size={18} color={colors.textMuted} />
            </Pressable>
          </View>
        ) : replyTarget ? (
          <View
            style={[
              styles.replyComposerBar,
              { marginHorizontal: isCompact ? 8 : Math.max(horizontalPadding, 12) },
            ]}
          >
            <View style={styles.replyComposerAccent} />
            <View style={styles.replyComposerBody}>
              <Text style={styles.replyComposerTitle} numberOfLines={1}>
                Replying to {replyTarget.sender_id === me ? 'yourself' : peerName}
              </Text>
              <Text style={styles.replyComposerPreview} numberOfLines={1}>
                {replyPreview(replyTarget)}
              </Text>
            </View>
            <Pressable
              onPress={() => setReplyTarget(null)}
              style={({ pressed }) => [styles.replyComposerClose, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel="Cancel reply"
              hitSlop={8}
            >
              <Ionicons name="close" size={18} color={colors.textMuted} />
            </Pressable>
          </View>
        ) : null}

        {blockedEitherWay ? (
          <View style={[styles.blockedBanner, { marginHorizontal: isCompact ? 8 : Math.max(horizontalPadding, 12) }]}>
            <Ionicons name="ban-outline" size={18} color={colors.danger} />
            <Text style={styles.blockedBannerText} numberOfLines={2}>
              {blockedByMe
                ? `You blocked ${peerName}. Unblock to chat again.`
                : `You can't send messages to ${peerName}.`}
            </Text>
            {blockedByMe ? (
              <Pressable
                onPress={confirmBlockPeer}
                disabled={blocking}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`Unblock ${peerName}`}
              >
                <Text style={styles.blockedBannerAction}>Unblock</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {canChat ? (
          /* Composer */
          <View
            style={[
              styles.composer,
              { paddingHorizontal: isCompact ? 8 : Math.max(horizontalPadding, 12) },
            ]}
          >
            <Pressable
              style={({ pressed }) => [
                styles.composerIconButton,
                pressed && styles.pressed,
                (sending || editingTarget != null || !canChat) && styles.disabled,
              ]}
              onPress={() => void pickAttachment()}
              disabled={sending || editingTarget != null || !canChat}
              accessibilityRole="button"
              accessibilityLabel="Attach photo or video"
            >
              <Ionicons name="attach" size={24} color={colors.primaryText} />
            </Pressable>

            <TextInput
              ref={inputRef}
              style={styles.composerInput}
              value={text}
              onChangeText={handleTextChange}
              placeholder={editingTarget ? 'Edit message…' : 'Type a message…'}
              placeholderTextColor={colors.textMuted}
              multiline
              maxLength={MAX_MESSAGE_LENGTH}
              editable={!sending && canChat}
              textAlignVertical="center"
              keyboardAppearance="dark"
              selectionColor={colors.primaryText}
              cursorColor={colors.primaryText}
            />

            <Pressable
              style={({ pressed }) => [
                styles.sendButton,
                !canSend && styles.sendButtonDisabled,
                pressed && canSend && styles.pressed,
              ]}
              onPress={() => void handleSend()}
              disabled={!canSend}
              accessibilityRole="button"
              accessibilityLabel={editingTarget ? 'Save edited message' : 'Send message'}
            >
              {sending && !editingTarget ? (
                <ActivityIndicator size="small" color={colors.textOnPrimary} />
              ) : (
                <Ionicons
                  name={editingTarget ? 'checkmark' : 'send'}
                  size={editingTarget ? 22 : 18}
                  color={canSend ? colors.textOnPrimary : colors.textMuted}
                />
              )}
            </Pressable>
          </View>
        ) : !blockedEitherWay && !requestLoading && requestState.request ? (
          /* Pending request states: outgoing banner / incoming intro + actions */
          <View
            style={[
              styles.gateBottom,
              { paddingHorizontal: isCompact ? 8 : Math.max(horizontalPadding, 12) },
            ]}
          >
            {requestState.request.intro_message ? (
              <View style={[
                styles.gateIntroWrap,
                requestState.status === 'pending_outgoing' ? styles.gateIntroOwn : null,
              ]}>
                <Text style={styles.gateIntroLabel}>
                  {requestState.status === 'pending_outgoing' ? 'Request sent' : 'Intro message'}
                </Text>
                <View style={[
                  styles.gateIntroBubble,
                  requestState.status === 'pending_outgoing' ? styles.gateIntroBubbleOwn : null,
                ]}>
                  <Text style={styles.gateIntroText}>{requestState.request.intro_message}</Text>
                </View>
              </View>
            ) : null}

            {requestState.status === 'pending_outgoing' ? (
              <View style={styles.gateBottomBar}>
                <Ionicons name="time-outline" size={18} color={colors.primaryText} />
                <Text style={styles.gateBottomText} numberOfLines={2}>
                  Waiting for {peerName} to accept your request
                </Text>
                <Pressable
                  style={({ pressed }) => [styles.gateSecondaryButton, pressed && styles.pressed]}
                  disabled={requestBusy}
                  onPress={promptCancelRequest}
                  accessibilityRole="button"
                  accessibilityLabel="Cancel chat request"
                >
                  <Text style={styles.gateSecondaryButtonText}>Cancel</Text>
                </Pressable>
              </View>
            ) : requestState.status === 'pending_incoming' ? (
              <View style={styles.gateBottomBar}>
                <Ionicons name="person-add-outline" size={18} color={colors.primaryText} />
                <Text style={styles.gateBottomText} numberOfLines={2}>
                  {peerName} wants to chat with you
                </Text>
              </View>
            ) : null}

            {requestState.status === 'pending_incoming' ? (
              <View style={styles.gateActionRow}>
                <Pressable
                  style={({ pressed }) => [styles.gateAcceptButton, pressed && styles.pressed]}
                  disabled={requestBusy}
                  onPress={() => void handleRespondRequest('accepted')}
                  accessibilityRole="button"
                  accessibilityLabel={`Accept chat request from ${peerName}`}
                >
                  {requestBusy ? (
                    <ActivityIndicator size="small" color={colors.textOnPrimary} />
                  ) : (
                    <>
                      <Ionicons name="checkmark" size={17} color={colors.textOnPrimary} />
                      <Text style={styles.gateAcceptText}>Accept</Text>
                    </>
                  )}
                </Pressable>
                <Pressable
                  style={({ pressed }) => [styles.gateDeclineButton, pressed && styles.pressed]}
                  disabled={requestBusy}
                  onPress={promptDeclineRequest}
                  accessibilityRole="button"
                  accessibilityLabel="Decline chat request"
                >
                  <Text style={styles.gateDeclineText}>Decline</Text>
                </Pressable>
                <Pressable
                  style={({ pressed }) => [styles.gateBlockButton, pressed && styles.pressed]}
                  disabled={requestBusy || blocking}
                  onPress={confirmBlockPeer}
                  accessibilityRole="button"
                  accessibilityLabel={`Block ${peerName}`}
                >
                  <Text style={styles.gateBlockText}>Block</Text>
                </Pressable>
              </View>
            ) : null}
          </View>
        ) : null}
      </KeyboardAvoidingView>

      {/* Floating reaction bar + message action sheet */}
      <Modal
        visible={activeSelected != null}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={closeMessageMenu}
      >
        <View style={[styles.menuOverlay, { paddingBottom: insets.bottom + 14 }]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={closeMessageMenu}
            accessibilityRole="button"
            accessibilityLabel="Close message actions"
          />
          {activeSelected && showReactionBar ? (
            <View
              pointerEvents="box-none"
              style={[styles.reactionBarWrap, { top: reactionBarTop }]}
            >
              <ReactionBar
                reactions={activeSelected.reactions}
                currentUserId={me}
                onSelect={(emoji) => {
                  const target = activeSelected;
                  closeMessageMenu();
                  handleToggleReaction(target, emoji);
                }}
              />
            </View>
          ) : null}
          <View style={styles.actionSheet}>
            {activeSelected &&
            !activeSelectedDeleted &&
            !activeSelected.localState ? (
              <Pressable
                style={styles.actionItem}
                onPress={() => {
                  const target = activeSelected;
                  closeMessageMenu();
                  setForwardTarget(target);
                }}
              >
                <Ionicons name="arrow-forward-outline" size={20} color={colors.primaryText} />
                <Text style={styles.actionText}>Forward</Text>
              </Pressable>
            ) : null}
            {activeSelected &&
            !activeSelectedDeleted &&
            !activeSelected.localState ? (
              <Pressable
                style={styles.actionItem}
                onPress={() => startReply(activeSelected)}
              >
                <Ionicons name="arrow-undo-outline" size={20} color={colors.primaryText} />
                <Text style={styles.actionText}>Reply</Text>
              </Pressable>
            ) : null}
            {activeSelected && canEditMessage(activeSelected, me) ? (
              <Pressable
                style={styles.actionItem}
                onPress={() => startEdit(activeSelected)}
              >
                <Ionicons name="create-outline" size={20} color={colors.primaryText} />
                <Text style={styles.actionText}>Edit</Text>
              </Pressable>
            ) : null}
            {activeSelected ? (
              <Pressable
                style={styles.actionItem}
                onPress={() => {
                  const target = activeSelected;
                  closeMessageMenu();
                  void deleteForMe(target);
                }}
              >
                <Ionicons name="eye-off-outline" size={20} color={colors.danger} />
                <Text style={[styles.actionText, styles.actionDanger]}>Delete for Me</Text>
              </Pressable>
            ) : null}
            {activeSelected?.sender_id === me &&
            !activeSelectedDeleted &&
            !activeSelected.localState ? (
              <Pressable
                style={styles.actionItem}
                onPress={() => {
                  const target = activeSelected;
                  closeMessageMenu();
                  void deleteForEveryone(target);
                }}
              >
                <Ionicons name="trash-outline" size={20} color={colors.danger} />
                <Text style={[styles.actionText, styles.actionDanger]}>Delete for Everyone</Text>
              </Pressable>
            ) : null}
            <Pressable
              style={[styles.actionItem, styles.actionCancel]}
              onPress={closeMessageMenu}
            >
              <Text style={styles.actionCancelText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* Small reaction details modal (tap a reaction pill to open) */}
      <ReactionDetailsModal
        visible={reactionDetails != null && reactionDetailMessage != null}
        reactions={reactionDetailMessage?.reactions}
        currentUserId={me}
        peerName={peerName}
        onToggle={(emoji) => {
          const target = reactionDetailMessage;
          setReactionDetails(null);
          if (target) handleToggleReaction(target, emoji);
        }}
        onClose={() => setReactionDetails(null)}
      />

      {/* Full-screen zoomable photo viewer */}
      <ImageLightbox
        visible={lightbox != null}
        uri={lightbox?.uri ?? null}
        senderName={lightboxMessage ? (lightboxMessage.sender_id === me ? 'You' : peerName) : undefined}
        dateLabel={lightboxMessage ? formatMessageInfoTime(lightboxMessage.created_at) : undefined}
        onClose={() => setLightbox(null)}
        onOpenInfo={() => {
          const target = lightboxMessage;
          setLightbox(null);
          if (target) setInfoMessage(target);
        }}
      />

      {/* Forward message to other users */}
      <ForwardSheet
        visible={forwardTarget != null}
        me={me}
        onClose={() => setForwardTarget(null)}
        onSend={handleForward}
      />

      {/* Tap-a-message info + actions popup */}
      <MessageInfoSheet
        visible={activeInfoMessage != null}
        message={activeInfoMessage}
        isOwn={activeInfoMessage?.sender_id === me}
        senderName={activeInfoMessage?.sender_id === me ? 'You' : peerName}
        isPinned={activeInfoMessage ? pinnedIds.includes(activeInfoMessage.id) : false}
        isStarred={activeInfoMessage ? starredIds.includes(activeInfoMessage.id) : false}
        canEdit={activeInfoMessage ? canEditMessage(activeInfoMessage, me) : false}
        showBlueTicks={myBlueTicks}
        onClose={() => setInfoMessage(null)}
        onTogglePin={(message) => { setInfoMessage(null); void togglePinMessage(message); }}
        onToggleStar={(message) => { setInfoMessage(null); void toggleStarMessage(message); }}
        onCopy={(message) => { setInfoMessage(null); void copyMessage(message); }}
        onTranslate={openTranslateForMessage}
        onForward={(message) => { setInfoMessage(null); setForwardTarget(message); }}
        onReply={startReply}
        onEdit={startEdit}
        onDeleteForMe={(message) => { setInfoMessage(null); void deleteForMe(message); }}
        onDeleteForEveryone={(message) => { setInfoMessage(null); void deleteForEveryone(message); }}
        onViewImage={(message) => {
          setInfoMessage(null);
          if (message.media_url) {
            setLightbox({
              uri: getExistingCachedMediaUri(message.media_url) ?? message.media_url,
              messageId: message.id,
            });
          }
        }}
        onReact={(message, emoji) => { setInfoMessage(null); handleToggleReaction(message, emoji); }}
      />

      {/* Translate any message into any language */}
      <TranslateModal
        visible={translateTarget != null}
        text={
          translateTarget
            ? parseMessageContent(translateTarget.content).text.trim() ||
              (translateTarget.media_type === 'video'
                ? '🎬 Video'
                : translateTarget.media_type === 'image'
                  ? '🖼️ Photo'
                  : '')
            : ''
        }
        initialTargetLanguage={translateLanguage}
        autoTranslate={autoTranslate}
        onTargetLanguageChange={(code) => void updateTranslateLanguage(code)}
        onAutoTranslateChange={(enabled) => void updateAutoTranslate(enabled)}
        onClose={() => setTranslateTarget(null)}
      />

      {/* Pinned / starred message lists */}
      <MessageListSheet
        visible={listSheet === 'pinned'}
        title="Pinned messages"
        icon="pin-outline"
        messages={pinnedMessages}
        myUserId={me}
        peer={peer}
        onSelect={(id) => { setListSheet(null); scrollToOriginal(id); }}
        onClose={() => setListSheet(null)}
      />
      <MessageListSheet
        visible={listSheet === 'starred'}
        title="Starred messages"
        icon="star-outline"
        messages={starredMessages}
        myUserId={me}
        peer={peer}
        onSelect={(id) => { setListSheet(null); scrollToOriginal(id); }}
        onClose={() => setListSheet(null)}
      />

      {/* Header three-dot menu */}
      <ChatOptionsSheet
        visible={optionsOpen}
        options={options}
        onClose={() => setOptionsOpen(false)}
      />

      <CallMenu
        visible={callMenuOpen}
        peerName={peerName}
        onVoiceCall={() => handleStartCall('voice')}
        onVideoCall={() => handleStartCall('video')}
        onClose={() => setCallMenuOpen(false)}
      />
    </SafeAreaView>
  );
}

/* -------------------------------------------------------------------------- */
/*                                   Styles                                   */
/* -------------------------------------------------------------------------- */

const styles = createThemedStyles(() => ({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  flex: {
    flex: 1,
  },
  pressed: {
    opacity: 0.7,
  },
  disabled: {
    opacity: 0.4,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 6,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    gap: 4,
  },
  headerIconButton: {
    width: 38,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerProfile: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
    gap: 1,
    paddingHorizontal: 4,
  },
  callGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 0,
    marginRight: 2,
  },
  callChevronButton: {
    width: 18,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.text,
    maxFontSizeMultiplier: 1.1,
  },
  headerSubtitle: {
    fontSize: 12,
    color: colors.textMuted,
    maxFontSizeMultiplier: 1.1,
  },
  headerSubtitleOnline: {
    color: colors.success,
    fontWeight: '700',
  },
  listArea: {
    flex: 1,
  },
  jumpArrowsWrap: {
    position: 'absolute',
    right: 12,
    bottom: 14,
    width: 40,
    height: 104,
  },
  jumpArrowPosition: {
    position: 'absolute',
    right: 0,
  },
  jumpArrowLatest: { bottom: 0 },
  jumpArrowUppermost: { bottom: 54 },
  jumpArrowButton: {
    width: 40,
    height: 40,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(18, 22, 30, 0.92)',
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOpacity: 0.45,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  pinnedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  pinnedBannerBody: { flex: 1, gap: 1 },
  pinnedBannerTitle: { fontSize: 11, fontWeight: '800', color: colors.warning },
  pinnedBannerPreview: { fontSize: 13, color: colors.text },
  pinnedBannerClose: {
    width: 28,
    height: 28,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  messagesContent: {
    paddingHorizontal: 12,
    paddingVertical: 12,
    gap: 5,
  },
  dateChipWrap: {
    alignItems: 'center',
    marginBottom: 6,
    marginTop: 4,
  },
  dateChip: {
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    fontSize: 10.5,
    fontWeight: '700',
    color: colors.textMuted,
    letterSpacing: 0.4,
    maxFontSizeMultiplier: 1,
  },
  olderLoader: {
    paddingVertical: 12,
    alignItems: 'center',
  },
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
    paddingHorizontal: 32,
    gap: 10,
  },
  overlayTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: colors.text,
    textAlign: 'center',
  },
  overlayText: {
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
    textAlign: 'center',
  },
  errorIcon: {
    width: 64,
    height: 64,
    borderRadius: 20,
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(248, 113, 113, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyIcon: {
    width: 64,
    height: 64,
    borderRadius: 20,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  retryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 6,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
  },
  retryButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.textOnPrimary,
  },
  attachmentBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: 12,
    marginBottom: 8,
    padding: 8,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  attachmentThumb: {
    width: 48,
    height: 48,
    borderRadius: radius.sm,
    backgroundColor: colors.primarySoft,
  },
  videoThumb: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
  },
  attachmentInfo: {
    flex: 1,
    gap: 2,
  },
  attachmentTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.text,
  },
  attachmentMeta: {
    fontSize: 12,
    color: colors.textMuted,
  },
  removeAttachment: {
    width: 30,
    height: 30,
    borderRadius: radius.pill,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  uploadBar: {
    marginBottom: 8,
    padding: 10,
    borderRadius: radius.md,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 8,
  },
  uploadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  uploadText: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.primaryText,
  },
  progressTrack: {
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  replyComposerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  replyComposerAccent: {
    width: 3,
    alignSelf: 'stretch',
    borderRadius: radius.pill,
    backgroundColor: colors.primaryText,
  },
  replyComposerBody: {
    flex: 1,
    gap: 2,
  },
  replyComposerTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.primaryText,
  },
  editComposerBar: {
    borderColor: 'rgba(52, 183, 241, 0.45)',
  },
  editComposerAccent: {
    backgroundColor: '#34B7F1',
  },
  editComposerTitle: {
    color: '#34B7F1',
  },
  replyComposerPreview: {
    fontSize: 13,
    color: colors.textMuted,
  },
  replyComposerClose: {
    width: 30,
    height: 30,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  blockedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: radius.md,
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.25)',
    marginBottom: 4,
  },
  blockedBannerText: { flex: 1, fontSize: 13, color: colors.danger },
  blockedBannerAction: { fontSize: 13, fontWeight: '800', color: colors.danger },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 8,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  composerIconButton: {
    width: 42,
    height: 42,
    borderRadius: radius.pill,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  composerInput: {
    flex: 1,
    minHeight: 42,
    maxHeight: 120,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 10,
    borderRadius: radius.lg,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
    fontSize: 15,
    lineHeight: 20,
    color: colors.text,
  },
  sendButton: {
    width: 42,
    height: 42,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendButtonDisabled: {
    backgroundColor: colors.surfaceRaised,
  },
  menuOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end', padding: 14 },
  reactionBarWrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: 3 },
  actionSheet: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: 8, gap: 4 },
  actionItem: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 13, borderRadius: radius.md },
  actionText: { fontSize: 15, fontWeight: '600', color: colors.text },
  actionDanger: { color: colors.danger },
  actionCancel: { justifyContent: 'center', marginTop: 4, backgroundColor: colors.surfaceRaised },
  actionCancelText: { fontSize: 15, fontWeight: '700', color: colors.textMuted },
  gateOverlay: { justifyContent: 'center', paddingHorizontal: 18 },
  gateCard: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 24,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  gateIcon: {
    width: 58,
    height: 58,
    borderRadius: radius.pill,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gateTitle: { fontSize: 18, fontWeight: '800', color: colors.text, textAlign: 'center' },
  gateNote: { fontSize: 12.5, color: colors.primaryText },
  gateInput: {
    width: '100%',
    minHeight: 74,
    maxHeight: 130,
    marginTop: 4,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: radius.md,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
    fontSize: 14,
    lineHeight: 20,
    color: colors.text,
  },
  gateInputFooter: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  gateCounter: { flex: 1, fontSize: 11.5, color: colors.textMuted },
  gatePrimaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  gatePrimaryButtonText: { fontSize: 14, fontWeight: '700', color: colors.textOnPrimary },
  gateError: { fontSize: 12.5, color: colors.danger, textAlign: 'center' },
  gateBottom: { gap: 10, paddingVertical: 10 },
  gateIntroWrap: { alignItems: 'flex-start', gap: 4 },
  gateIntroOwn: { alignItems: 'flex-end' },
  gateIntroLabel: { fontSize: 11, fontWeight: '700', color: colors.textMuted, paddingHorizontal: 4 },
  gateIntroBubble: {
    maxWidth: '85%',
    paddingVertical: 10,
    paddingHorizontal: 13,
    borderRadius: radius.lg,
    backgroundColor: colors.peerBubble,
    borderWidth: 1,
    borderColor: colors.border,
  },
  gateIntroBubbleOwn: { backgroundColor: colors.ownBubble, borderColor: 'transparent' },
  gateIntroText: { fontSize: 14, lineHeight: 20, color: colors.text },
  gateBottomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: radius.md,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.border,
  },
  gateBottomText: { flex: 1, fontSize: 13, color: colors.text },
  gateSecondaryButton: { paddingVertical: 6, paddingHorizontal: 12, borderRadius: radius.pill, backgroundColor: colors.surfaceRaised },
  gateSecondaryButtonText: { fontSize: 12.5, fontWeight: '700', color: colors.danger },
  gateActionRow: { flexDirection: 'row', gap: 8 },
  gateAcceptButton: {
    flex: 1.2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 12,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  gateAcceptText: { fontSize: 14, fontWeight: '700', color: colors.textOnPrimary },
  gateDeclineButton: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.border,
  },
  gateDeclineText: { fontSize: 14, fontWeight: '600', color: colors.text },
  gateBlockButton: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: colors.dangerSoft,
  },
  gateBlockText: { fontSize: 14, fontWeight: '600', color: colors.danger },
}));
