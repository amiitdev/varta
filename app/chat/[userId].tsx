import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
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
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import type { StyleProp, TextInputInstance, TextStyle } from 'react-native';

import { encodeEnvelope, parseMessageContent, type ReplyPreview } from '../../lib/messageContent';
import { readChatPrefs, saveChatPrefs } from '../../lib/chatPrefs';
import { showToast } from '../../lib/toast';
import { showAlert, confirmAction } from '../../lib/alert';
import { useCall } from '../../lib/CallContext';
import type { CallKind } from '../../lib/calls';
import { Avatar } from '../../components/Avatar';
import { MessageBubble, type MediaSize, type MessageAnchor } from '../../components/MessageBubble';
import { ReactionBar, ReactionDetailsModal } from '../../components/ReactionBar';
import {
  buildEditedContent,
  canEditMessage,
  deleteMessageForEveryone,
  editMessage,
  markMessagesRead,
  toggleMessageReaction,
  toggleReactionLocally,
  useChatRoomChannel,
  useTypingBroadcast,
} from '../../lib/chatService';
import { toPickedAttachment, uploadMediaToCloudinary, validatePickedMedia } from '../../lib/cloudinary';
import { formatBytes, profileDisplayName } from '../../lib/format';
import { useResponsiveLayout } from '../../lib/layout';
import { supabase } from '../../lib/supabase';
import { colors, radius } from '../../lib/theme';
import type { MediaType, Message, PickedAttachment, Profile, UIMessage } from '../../lib/types';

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
  const params = useLocalSearchParams<{ userId?: string | string[] }>();
  const rawPeerId = params.userId;
  const peerId = Array.isArray(rawPeerId) ? rawPeerId[0] : rawPeerId;

  const [me, setMe] = useState<string | null>(null);
  const [peer, setPeer] = useState<Profile | null>(null);
  const [messages, setMessages] = useState<UIMessage[]>([]);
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

  const [replyTarget, setReplyTarget] = useState<UIMessage | null>(null);
  const [editingTarget, setEditingTarget] = useState<UIMessage | null>(null);
  const draftBeforeEditRef = useRef('');
  const [deletingChat, setDeletingChat] = useState(false);
  const [peerTyping, setPeerTyping] = useState(false);
  const [replyCache, setReplyCache] = useState<Record<string, Message>>({});
  const inputRef = useRef<TextInputInstance>(null);
  const peerInboxChannelRef = useRef<RealtimeChannel | null>(null);
  const peerTypingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [lightboxUri, setLightboxUri] = useState<string | null>(null);

  const peerName = profileDisplayName(peer);
  const flatListRef = useRef<FlatList<UIMessage>>(null);
  const hiddenIdsRef = useRef<Set<string>>(new Set());
  const clearedAtRef = useRef<string | null>(null);
  const [selectedMessage, setSelectedMessage] = useState<UIMessage | null>(null);
  const [selectedAnchor, setSelectedAnchor] = useState<MessageAnchor | null>(null);
  const [reactionDetails, setReactionDetails] = useState<{ messageId: string; emoji: string } | null>(null);
  const [isFocused, setIsFocused] = useState(false);
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  const readSyncRef = useRef(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  function isVisibleMessage(message: Message): boolean {
    if (hiddenIdsRef.current.has(message.id)) return false;
    if (clearedAtRef.current) {
      const cleared = Date.parse(clearedAtRef.current);
      const created = Date.parse(message.created_at);
      if (!Number.isNaN(cleared) && !Number.isNaN(created) && created <= cleared) return false;
    }
    return true;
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
    if (!me) return;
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
        hiddenIdsRef.current = new Set(prefs.hiddenMessageIds);
        clearedAtRef.current = peerId ? prefs.clears[peerId] ?? null : null;
        if (!userId) {
          setLoadingInitial(false);
          setLoadError('You are not signed in.');
        } else if (!peerId) {
          setLoadingInitial(false);
          setLoadError('Missing chat recipient.');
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
    supabase
      .from('profiles')
      .select('*')
      .eq('id', peerId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          console.warn('[chat] Profile lookup failed:', error.message);
          setProfileError(error.message);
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
        setMessages((previous) => mergeMessages(previous, rows));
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
          for (const row of data as Message[]) next[row.id] = row;
          return next;
        });
      });

    return () => {
      cancelled = true;
    };
  }, [messages, replyCache]);

  // 6. Typing / presence lifecycle: focus + foreground state.
  useFocusEffect(
    useCallback(() => {
      setIsFocused(true);
      return () => setIsFocused(false);
    }, []),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      setAppActive(state === 'active');
    });
    return () => subscription.remove();
  }, []);

  // When the recipient is actively viewing this chat, batch-mark incoming
  // unread messages as read. The sender's ticks turn blue via Realtime UPDATE.
  useEffect(() => {
    if (!me || !peerId || !isFocused || !appActive) return;
    const hasUnread = messages.some(
      (m) => m.sender_id === peerId && m.receiver_id === me && !m.localState && m.status !== 'read',
    );
    if (!hasUnread || readSyncRef.current) return;

    readSyncRef.current = true;
    void markMessagesRead(peerId)
      .then(() => {
        const readAt = new Date().toISOString();
        setMessages((previous) =>
          previous.map((m) =>
            m.sender_id === peerId && m.receiver_id === me && m.status !== 'read'
              ? { ...m, status: 'read', read_at: m.read_at ?? readAt }
              : m,
          ),
        );
      })
      .catch((error) => {
        console.warn('[chat] Failed to mark messages read:', error);
      })
      .finally(() => {
        readSyncRef.current = false;
      });
  }, [me, peerId, isFocused, appActive, messages]);

  // Reset typing state when switching rooms.
  useEffect(() => {
    setPeerTyping(false);
  }, [me, peerId]);

  // Clear pending timers on unmount.
  useEffect(() => {
    return () => {
      if (peerTypingTimerRef.current) clearTimeout(peerTypingTimerRef.current);
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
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

  function handleToggleReaction(message: UIMessage, emoji: string) {
    if (!me || message.localState === 'sending') return;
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
    if (message.localState === 'sending' || parseMessageContent(message.content).isDeleted || !me) {
      return;
    }
    if (editingTarget) cancelEdit();
    closeMessageMenu();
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

  async function deleteForMe(message: UIMessage) {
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

  async function deleteForEveryone(message: UIMessage) {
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

  function scrollToOriginal(messageId: string) {
    const index = messages.findIndex((message) => message.id === messageId);
    if (index < 0) return;
    flatListRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0.5 });
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    setHighlightId(messageId);
    highlightTimerRef.current = setTimeout(() => {
      setHighlightId(null);
      highlightTimerRef.current = null;
    }, 1100);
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
    if (sendingRef.current || !me || !peerId) return;
    if (editingTarget) {
      await saveEdit();
      return;
    }

    const content = text.trim();
    if (!content && !attachment) return;

    stopTyping();
    const pendingReply =
      replyTarget && replyTarget.localState !== 'sending' ? replyTarget : null;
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

    try {
      let mediaUrl: string | null = null;
      let mediaType: MediaType | null = null;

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
      // Roll back the optimistic bubble and restore the draft so the user can retry.
      setMessages((previous) => previous.filter((message) => message.id !== tempId));
      setAttachment(pendingAttachment);
      setText(content);
      setReplyTarget(pendingReply);
      const message = error instanceof Error ? error.message : 'Please try again.';
      const hint = /reply_to_id|schema cache|column .* does not exist/i.test(message)
        ? ' Run supabase_features_migration.sql in the Supabase SQL Editor, then try again.'
        : '';
      showAlert('Message not sent', `${message}${hint}`);
    } finally {
      sendingRef.current = false;
      setSending(false);
      setUploadingType(null);
      setUploadProgress(null);
    }
  }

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
      const clearedAt = new Date().toISOString();
      await saveChatPrefs({ ...prefs, clears: { ...prefs.clears, [peerId]: clearedAt } });
      clearedAtRef.current = clearedAt;
      setPeerTyping(false);
      setReplyTarget(null);
      setEditingTarget(null);
      setAttachment(null);
      draftBeforeEditRef.current = '';
      closeMessageMenu();
      setMessages([]);
      setReplyCache({});
      setHasMore(false);
      showToast('Chat cleared for you only.', 'success', 'Done');
      if (router.canGoBack()) router.back();
      else router.replace('/(tabs)');
    } catch (error) {
      showAlert('Could not clear chat', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setDeletingChat(false);
    }
  }

  function handleStartCall(kind: CallKind) {
    if (!peerId || !peer) return;
    void startOutgoingCall(peerId, kind).catch((error) => {
      showAlert(
        'Could not start call',
        error instanceof Error ? error.message : 'Please try again.',
      );
    });
  }

  const messageById = useMemo(() => {
    const map = new Map<string, Message>();
    for (const message of messages) map.set(message.id, message);
    for (const [id, message] of Object.entries(replyCache)) {
      if (!map.has(id)) map.set(id, message);
    }
    return map;
  }, [messages, replyCache]);

  const canSend = (text.trim().length > 0 || attachment != null) && !sending;
  const displayError = loadError ?? profileError;
  const showEmptyState = !loadingInitial && !displayError && messages.length === 0;

  // Prefer the freshest realtime version of the selected message.
  const activeSelected = selectedMessage
    ? messages.find((item) => item.id === selectedMessage.id) ?? selectedMessage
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
    activeSelected.localState !== 'sending' &&
    !activeSelectedDeleted;
  const reactionBarTop = selectedAnchor
    ? Math.max(insets.top + 8, Math.min(selectedAnchor.y - 66, windowHeight - 360))
    : Math.max(insets.top + 72, 100);

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      {/* Header */}
      <View style={[styles.header, { paddingHorizontal: isCompact ? 8 : 12 }]}>
        <Pressable
          style={({ pressed }) => [styles.headerButton, pressed && styles.pressed]}
          onPress={() => {
            if (router.canGoBack()) {
              router.back();
            } else {
              router.replace('/(tabs)');
            }
          }}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          hitSlop={8}
        >
          <Ionicons name="chevron-back" size={24} color={colors.text} />
        </Pressable>

        <Avatar name={peer ? peerName : '?'} uri={peer?.avatar_url} size={40} />

        <View style={styles.headerText}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            {peer ? peerName : 'Chat'}
          </Text>
          <Text
            style={[styles.headerSubtitle, (peerTyping || peerOnline) && styles.headerSubtitleOnline]}
            numberOfLines={1}
          >
            {peerTyping ? 'typing…' : peerOnline ? 'Online' : peer?.email ?? 'Offline'}
          </Text>
        </View>

        <Pressable
          style={({ pressed }) => [
            styles.headerButton,
            styles.headerCallButton,
            pressed && styles.pressed,
            (!peer || deletingChat) && styles.disabled,
          ]}
          onPress={() => handleStartCall('voice')}
          disabled={!peer || deletingChat}
          accessibilityRole="button"
          accessibilityLabel={`Start voice call with ${peerName}`}
          hitSlop={4}
        >
          <Ionicons name="call" size={18} color={colors.primaryText} />
        </Pressable>

        <Pressable
          style={({ pressed }) => [
            styles.headerButton,
            styles.headerCallButton,
            pressed && styles.pressed,
            (!peer || deletingChat) && styles.disabled,
          ]}
          onPress={() => handleStartCall('video')}
          disabled={!peer || deletingChat}
          accessibilityRole="button"
          accessibilityLabel={`Start video call with ${peerName}`}
          hitSlop={4}
        >
          <Ionicons name="videocam" size={19} color={colors.primaryText} />
        </Pressable>

        <Pressable
          style={({ pressed }) => [
            styles.headerButton,
            styles.headerDeleteButton,
            pressed && styles.pressed,
            deletingChat && styles.disabled,
          ]}
          onPress={confirmDeleteChat}
          disabled={deletingChat}
          accessibilityRole="button"
          accessibilityLabel="Delete chat"
          hitSlop={8}
        >
          {deletingChat ? (
            <ActivityIndicator size="small" color={colors.danger} />
          ) : (
            <Ionicons name="trash-outline" size={20} color={colors.danger} />
          )}
        </Pressable>
      </View>

      <KeyboardAvoidingView style={styles.flex} behavior={keyboardBehavior}>
        <View style={styles.listArea}>
          <FlatList
            ref={flatListRef}
            data={messages}
            inverted
            keyExtractor={(item) => item.id}
            onScrollToIndexFailed={() => {}}
            renderItem={({ item }) => {
              const parsedReplyId = parseMessageContent(item.content).replyToMessageId;
              const repliedMessage = parsedReplyId
                ? messageById.get(parsedReplyId) ?? null
                : null;
              return (
                <MessageBubble
                  message={item}
                  isOwn={item.sender_id === me}
                  currentUserId={me}
                  mediaSize={mediaSize}
                  repliedMessage={repliedMessage}
                  replyAuthorName={repliedMessage?.sender_id === me ? 'You' : peerName}
                  highlighted={highlightId === item.id}
                  onReply={startReply}
                  onLongPress={openMessageMenu}
                  onReactionPress={(message, emoji) =>
                    setReactionDetails({ messageId: message.id, emoji })
                  }
                  onQuotePress={scrollToOriginal}
                  onOpenImage={(uri) => setLightboxUri(uri)}
                />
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
        </View>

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

        {/* Composer */}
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
              (sending || editingTarget != null) && styles.disabled,
            ]}
            onPress={() => void pickAttachment()}
            disabled={sending || editingTarget != null}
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
            editable={!sending}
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
      </KeyboardAvoidingView>

      {/* Floating reaction bar + message action sheet */}
      <Modal
        visible={activeSelected != null}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={closeMessageMenu}
      >
        <View style={styles.menuOverlay}>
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
            activeSelected.localState !== 'sending' ? (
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
            activeSelected.localState !== 'sending' ? (
              <Pressable
                style={styles.actionItem}
                onPress={() => void deleteForEveryone(activeSelected)}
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

      {/* Full-screen image viewer */}
      <Modal
        visible={lightboxUri != null}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setLightboxUri(null)}
      >
        <View style={styles.lightbox}>
          {lightboxUri ? (
            <Image source={{ uri: lightboxUri }} style={styles.lightboxImage} contentFit="contain" />
          ) : null}
          <Pressable
            style={({ pressed }) => [
              styles.lightboxClose,
              { top: insets.top + 12 },
              pressed && styles.pressed,
            ]}
            onPress={() => setLightboxUri(null)}
            accessibilityRole="button"
            accessibilityLabel="Close image"
            hitSlop={8}
          >
            <Ionicons name="close" size={26} color="#FFFFFF" />
          </Pressable>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

/* -------------------------------------------------------------------------- */
/*                                   Styles                                   */
/* -------------------------------------------------------------------------- */

const styles = StyleSheet.create({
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
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerButton: {
    width: 38,
    height: 38,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerCallButton: {
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: 'rgba(110, 231, 183, 0.16)',
  },
  headerDeleteButton: {
    backgroundColor: colors.dangerSoft,
  },
  headerText: {
    flex: 1,
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.text,
  },
  headerSubtitle: {
    fontSize: 12,
    color: colors.textMuted,
    marginTop: 1,
  },
  headerSubtitleOnline: {
    color: colors.success,
    fontWeight: '700',
  },
  listArea: {
    flex: 1,
  },
  messagesContent: {
    paddingHorizontal: 12,
    paddingVertical: 14,
    gap: 8,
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
  lightbox: {
    flex: 1,
    backgroundColor: colors.overlay,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lightboxImage: {
    width: '100%',
    height: '100%',
  },
  lightboxClose: {
    position: 'absolute',
    right: 16,
    width: 42,
    height: 42,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end', padding: 14 },
  reactionBarWrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: 3 },
  actionSheet: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: 8, gap: 4 },
  actionItem: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 13, borderRadius: radius.md },
  actionText: { fontSize: 15, fontWeight: '600', color: colors.text },
  actionDanger: { color: colors.danger },
  actionCancel: { justifyContent: 'center', marginTop: 4, backgroundColor: colors.surfaceRaised },
  actionCancelText: { fontSize: 15, fontWeight: '700', color: colors.textMuted },
});
