import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, FlatList, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Avatar } from '../../components/Avatar';
import { ChatOptionsSheet, type ChatOptionItem } from '../../components/ChatOptionsSheet';
import { showAlert, confirmAction } from '../../lib/alert';
import { forceLocalSignOut, isAccountRemovedError } from '../../lib/accountSession';
import { blockPeer, fetchMyBlockedIds, unblockPeer } from '../../lib/blocks';
import {
  extractInviteCode,
  getAcceptedPartnerIds,
  listPendingRequests,
  lookupInviteCode,
  respondToChatRequest,
  searchUsersByExactIdentity,
  type IncomingChatRequest,
} from '../../lib/chatRequests';
import { clearChatForPeer, readChatPrefs, isMessageHiddenForMe } from '../../lib/chatPrefs';
import { markMessagesDelivered } from '../../lib/chatService';
import { formatLastSeen, formatListTime, messagePreview, profileDisplayName } from '../../lib/format';
import { visibleAvatarUri } from '../../lib/privacy';
import { withProfileSource } from '../../lib/profiles';
import { useResponsiveLayout } from '../../lib/layout';
import { useModalSafeArea } from '../../lib/useModalSafeArea';
import { supabase } from '../../lib/supabase';
import { colors, radius, createThemedStyles } from '../../lib/theme';
import { showToast } from '../../lib/toast';
import type { Message, Profile } from '../../lib/types';
import { useTheme } from '../../lib/ThemeContext';

type ChatUser = Profile & { lastMessage: Message | null };

export default function UsersScreen() {
  useTheme();
  const router = useRouter();
  const { isCompact, horizontalPadding } = useResponsiveLayout();
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [currentProfile, setCurrentProfile] = useState<Profile | null>(null);
  const [users, setUsers] = useState<ChatUser[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [typingPeers, setTypingPeers] = useState<Record<string, boolean>>({});
  const [blockedIds, setBlockedIds] = useState<string[]>([]);
  const [optionsUser, setOptionsUser] = useState<ChatUser | null>(null);
  const [busyPeerId, setBusyPeerId] = useState<string | null>(null);
  const [acceptedIds, setAcceptedIds] = useState<Set<string> | null>(null);
  const [pendingRequests, setPendingRequests] = useState<IncomingChatRequest[]>([]);
  const [requestsOpen, setRequestsOpen] = useState(false);
  const [respondingId, setRespondingId] = useState<string | null>(null);
  const [discoveryOpen, setDiscoveryOpen] = useState(false);
  const [discoveryQuery, setDiscoveryQuery] = useState('');
  const [discoveryResults, setDiscoveryResults] = useState<Profile[]>([]);
  const [discoverySearched, setDiscoverySearched] = useState(false);
  const [discoveryLoading, setDiscoveryLoading] = useState(false);
  const [discoveryInvite, setDiscoveryInvite] = useState('');
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const modalSafeArea = useModalSafeArea();
  const permissionReloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasLoadedRef = useRef(false);
  const typingTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const load = useCallback(async (showSpinner: boolean) => {
    if (showSpinner) setLoading(true);
    setError(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const user = session?.user;
      if (!user) { setUsers([]); return; }
      setCurrentUserId(user.id);
      const prefs = readChatPrefs(user);
      const [ownProfileResult, profilesResult, messagesResult, myBlocks, accepted, requests] = await Promise.all([
        withProfileSource((table) => supabase.from(table).select('*').eq('id', user.id).maybeSingle()),
        withProfileSource((table) => supabase.from(table).select('*').neq('id', user.id).order('display_name', { ascending: true })),
        supabase.from('messages').select('*').or(`sender_id.eq.${user.id},receiver_id.eq.${user.id}`).order('created_at', { ascending: false }).limit(200),
        fetchMyBlockedIds(user.id),
        getAcceptedPartnerIds(user.id),
        listPendingRequests(),
      ]);
      if (ownProfileResult.error) throw ownProfileResult.error;
      if (profilesResult.error) throw profilesResult.error;
      if (messagesResult.error) throw messagesResult.error;
      setCurrentProfile((ownProfileResult.data as Profile | null) ?? null);
      setBlockedIds(myBlocks);
      setAcceptedIds(accepted);
      setPendingRequests(requests);
      const blockedSet = new Set(myBlocks);
      const lastByPeer = new Map<string, Message>();
      for (const message of (messagesResult.data ?? []) as Message[]) {
        const peerId = message.sender_id === user.id ? message.receiver_id : message.sender_id;
        if (blockedSet.has(peerId)) continue;
        if (isMessageHiddenForMe(message, peerId, prefs)) continue;
        if (!lastByPeer.has(peerId)) lastByPeer.set(peerId, message);
      }
      // Only accepted connections appear in the active Chats list.
      const list: ChatUser[] = ((profilesResult.data ?? []) as Profile[])
        .filter((profile) => !blockedSet.has(profile.id))
        .filter((profile) => accepted === null || accepted.has(profile.id))
        .map((profile) => ({ ...profile, lastMessage: lastByPeer.get(profile.id) ?? null }));
      setUsers(list);
      hasLoadedRef.current = true;

      // Messages that arrived while this device was offline become "delivered"
      // once the recipient opens the app with the Chats list in the foreground.
      if (AppState.currentState === 'active') {
        const pendingPeers = new Set<string>();
        for (const message of (messagesResult.data ?? []) as Message[]) {
          if (
            message.receiver_id === user.id &&
            message.status === 'sent' &&
            !blockedSet.has(message.sender_id)
          ) {
            pendingPeers.add(message.sender_id);
          }
        }
        for (const peerId of pendingPeers) {
          void markMessagesDelivered(peerId).catch((error) => {
            console.warn('[chats] Failed to mark messages delivered:', error);
          });
        }
      }
    } catch (unexpected) {
      if (isAccountRemovedError(unexpected)) {
        await forceLocalSignOut();
        return;
      }
      setError(unexpected instanceof Error ? unexpected.message : 'Failed to load chats.');
    } finally { setLoading(false); setRefreshing(false); }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load(!hasLoadedRef.current);
      // Keep last-seen labels fresh while the chats list is in the foreground.
      const timer = setInterval(() => {
        if (AppState.currentState !== 'active' || !currentUserId) return;
        void withProfileSource((table) =>
          supabase.from(table).select('id, last_seen_at, hide_last_seen').neq('id', currentUserId),
        ).then(({ data, error }) => {
          if (error || !data) return;
          const byId = new Map(
            (data as Array<Pick<Profile, 'id' | 'last_seen_at' | 'hide_last_seen'>>).map((row) => [row.id, row]),
          );
          setUsers((prev) =>
            prev.map((user) => {
              const fresh = byId.get(user.id);
              return fresh
                ? { ...user, last_seen_at: fresh.last_seen_at, hide_last_seen: fresh.hide_last_seen }
                : user;
            }),
          );
        });
      }, 60_000);
      return () => clearInterval(timer);
    }, [load, currentUserId]),
  );

  useFocusEffect(useCallback(() => {
    if (!currentUserId) return;
    let active = true;
    const channel = supabase
      .channel(`typing-inbox:${currentUserId}`, { config: { broadcast: { self: false } } })
      .on('broadcast', { event: 'typing' }, (payload) => {
        if (!active) return;
        const data = (payload as { payload?: { userId?: string; typing?: boolean } }).payload;
        if (!data?.userId || data.userId === currentUserId) return;
        const peerId = data.userId;
        const existing = typingTimersRef.current.get(peerId);
        if (existing) clearTimeout(existing);
        typingTimersRef.current.delete(peerId);
        if (data.typing) {
          setTypingPeers((prev) => (prev[peerId] ? prev : { ...prev, [peerId]: true }));
          const timer = setTimeout(() => {
            typingTimersRef.current.delete(peerId);
            setTypingPeers((prev) => { if (!prev[peerId]) return prev; const next = { ...prev }; delete next[peerId]; return next; });
          }, 4500);
          typingTimersRef.current.set(peerId, timer);
        } else {
          setTypingPeers((prev) => { if (!prev[peerId]) return prev; const next = { ...prev }; delete next[peerId]; return next; });
        }
      })
      .subscribe();
    return () => {
      active = false;
      for (const timer of typingTimersRef.current.values()) clearTimeout(timer);
      typingTimersRef.current.clear();
      setTypingPeers({});
      void supabase.removeChannel(channel);
    };
  }, [currentUserId]));

  // Live inbox: keep last-message previews fresh and mark incoming messages as
  // delivered while the app is in the foreground (read happens in the chat).
  useEffect(() => {
    if (!currentUserId) return;
    let active = true;
    const channel = supabase
      .channel(`inbox:${currentUserId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages', filter: `receiver_id=eq.${currentUserId}` },
        (payload) => {
          if (!active) return;
          const incoming = payload.new as Message;
          if (blockedIds.includes(incoming.sender_id)) return;
          setUsers((prev) =>
            prev.map((user) =>
              user.id === incoming.sender_id ? { ...user, lastMessage: incoming } : user,
            ),
          );
          if (AppState.currentState === 'active' && incoming.sender_id !== currentUserId) {
            void markMessagesDelivered(incoming.sender_id).catch((error) => {
              console.warn('[chats] Failed to mark message delivered:', error);
            });
          }
        },
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'messages' },
        (payload) => {
          if (!active) return;
          const updated = payload.new as Message;
          const peerId =
            updated.sender_id === currentUserId ? updated.receiver_id : updated.sender_id;
          setUsers((prev) =>
            prev.map((user) =>
              user.id === peerId && user.lastMessage?.id === updated.id
                ? { ...user, lastMessage: updated }
                : user,
            ),
          );
        },
      )
      .subscribe();
    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [currentUserId, blockedIds]);

  // Live chat-request inbox: keeps the Message Requests count and the active
  // chat list in sync when requests arrive or are answered on another device.
  useEffect(() => {
    if (!currentUserId) return;
    let active = true;
    const scheduleReload = () => {
      if (!active) return;
      if (permissionReloadTimerRef.current) clearTimeout(permissionReloadTimerRef.current);
      permissionReloadTimerRef.current = setTimeout(() => {
        permissionReloadTimerRef.current = null;
        void load(false);
      }, 250);
    };
    const channel = supabase
      .channel(`requests-inbox:${currentUserId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'chat_requests', filter: `recipient_id=eq.${currentUserId}` },
        scheduleReload,
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'chat_requests', filter: `requester_id=eq.${currentUserId}` },
        scheduleReload,
      )
      .subscribe();
    return () => {
      active = false;
      if (permissionReloadTimerRef.current) clearTimeout(permissionReloadTimerRef.current);
      permissionReloadTimerRef.current = null;
      void supabase.removeChannel(channel);
    };
  }, [currentUserId, load]);

  const handleRefresh = useCallback(() => { setRefreshing(true); void load(false); }, [load]);
  function openChat(user: ChatUser) { router.push({ pathname: '/chat/[userId]', params: { userId: user.id } }); }

  function promptDeleteChat(user: ChatUser) {
    const name = profileDisplayName(user);
    confirmAction({
      title: 'Clear this chat?',
      message: `Messages with ${name} will be hidden for you only — ${name} keeps their copy.`,
      confirmText: 'Clear for me',
      destructive: true,
      onConfirm: () => { void deleteChat(user); },
    });
  }

  async function deleteChat(user: ChatUser) {
    if (!currentUserId || busyPeerId) return;
    setBusyPeerId(user.id);
    try {
      const { data } = await supabase.auth.getSession();
      const prefs = readChatPrefs(data.session?.user);
      await clearChatForPeer(prefs, user.id);
      setUsers((prev) => prev.map((item) => (item.id === user.id ? { ...item, lastMessage: null } : item)));
      const timer = typingTimersRef.current.get(user.id);
      if (timer) { clearTimeout(timer); typingTimersRef.current.delete(user.id); }
      setTypingPeers((prev) => { if (!prev[user.id]) return prev; const next = { ...prev }; delete next[user.id]; return next; });
      showToast('Chat cleared. New messages will start a fresh chat.', 'success', 'Done');
    } catch (unexpected) {
      showAlert('Could not clear chat', unexpected instanceof Error ? unexpected.message : 'Please try again.');
    } finally { setBusyPeerId(null); }
  }

  function promptBlockUser(user: ChatUser) {
    const name = profileDisplayName(user);
    const isBlocked = blockedIds.includes(user.id);
    confirmAction({
      title: isBlocked ? `Unblock ${name}?` : `Block ${name}?`,
      message: isBlocked
        ? `${name} will be able to message and call you again.`
        : `Blocked contacts can't send you messages or call you, and this chat will be hidden from your list. You can unblock them anytime from Settings → Blocked contacts.`,
      confirmText: isBlocked ? 'Unblock' : 'Block',
      destructive: !isBlocked,
      onConfirm: () => { void toggleBlock(user); },
    });
  }

  async function toggleBlock(user: ChatUser) {
    if (!currentUserId || busyPeerId) return;
    const shouldBlock = !blockedIds.includes(user.id);
    setBusyPeerId(user.id);
    const name = profileDisplayName(user);
    try {
      if (shouldBlock) {
        await blockPeer(currentUserId, user.id);
        setBlockedIds((prev) => Array.from(new Set([...prev, user.id])));
        setUsers((prev) => prev.filter((item) => item.id !== user.id));
        const timer = typingTimersRef.current.get(user.id);
        if (timer) { clearTimeout(timer); typingTimersRef.current.delete(user.id); }
        setTypingPeers((prev) => { if (!prev[user.id]) return prev; const next = { ...prev }; delete next[user.id]; return next; });
        showToast(`${name} blocked.`, 'success', 'Done');
      } else {
        await unblockPeer(currentUserId, user.id);
        setBlockedIds((prev) => prev.filter((id) => id !== user.id));
        showToast(`${name} unblocked.`, 'success', 'Done');
        void load(false);
      }
    } catch (unexpected) {
      showAlert(shouldBlock ? 'Could not block user' : 'Could not unblock user', unexpected instanceof Error ? unexpected.message : 'Please try again.');
    } finally {
      setBusyPeerId(null);
      setOptionsUser(null);
    }
  }

  async function respondToRequest(item: IncomingChatRequest, decision: 'accepted' | 'declined') {
    if (!currentUserId || respondingId) return;
    setRespondingId(item.id);
    try {
      await respondToChatRequest(item.id, decision);
      showToast(
        decision === 'accepted'
          ? `You and ${profileDisplayName(item.requester)} can now chat.`
          : 'Chat request declined.',
        'success',
        'Done',
      );
      await load(false);
    } catch (unexpected) {
      showAlert(
        decision === 'accepted' ? 'Could not accept request' : 'Could not decline request',
        unexpected instanceof Error ? unexpected.message : 'Please try again.',
      );
    } finally {
      setRespondingId(null);
    }
  }

  function promptDeclineRequest(item: IncomingChatRequest) {
    confirmAction({
      title: 'Decline chat request?',
      message: `${profileDisplayName(item.requester)} will not be able to message or call you. They can request again after 24 hours.`,
      confirmText: 'Decline',
      destructive: true,
      onConfirm: () => { void respondToRequest(item, 'declined'); },
    });
  }

  function promptBlockRequester(item: IncomingChatRequest) {
    if (!currentUserId) return;
    const name = profileDisplayName(item.requester);
    confirmAction({
      title: `Block ${name}?`,
      message: `${name} won't be able to send you chat requests, messages, or calls.`,
      confirmText: 'Block',
      destructive: true,
      onConfirm: () => {
        void (async () => {
          try {
            await blockPeer(currentUserId, item.requester_id);
            showToast(`${name} blocked.`, 'success', 'Done');
            await load(false);
          } catch (unexpected) {
            showAlert('Could not block user', unexpected instanceof Error ? unexpected.message : 'Please try again.');
          }
        })();
      },
    });
  }

  async function runDiscoverySearch() {
    const q = discoveryQuery.trim();
    setDiscoveryError(null);
    setDiscoverySearched(true);
    setDiscoveryResults([]);
    if (!q) return;
    setDiscoveryLoading(true);
    try {
      setDiscoveryResults(await searchUsersByExactIdentity(q));
    } catch (unexpected) {
      setDiscoveryError(unexpected instanceof Error ? unexpected.message : 'Search failed.');
    } finally {
      setDiscoveryLoading(false);
    }
  }

  async function openInviteCode() {
    const code = extractInviteCode(discoveryInvite);
    setDiscoveryError(null);
    if (!code) {
      setDiscoveryError('Enter a valid invite code or varta://invite/ link.');
      return;
    }
    try {
      await lookupInviteCode(code);
      setDiscoveryOpen(false);
      setDiscoveryInvite('');
      router.push({ pathname: '/invite/[code]', params: { code } });
    } catch (unexpected) {
      setDiscoveryError(unexpected instanceof Error ? unexpected.message : 'Could not look up invite code.');
    }
  }

  function closeDiscovery() {
    setDiscoveryOpen(false);
    setDiscoveryError(null);
    setDiscoveryQuery('');
    setDiscoveryResults([]);
    setDiscoverySearched(false);
    setDiscoveryInvite('');
  }

  const options: ChatOptionItem[] = optionsUser
    ? [
        { key: 'profile', label: 'View contact', icon: 'person-outline', onPress: () => { const target = optionsUser; setOptionsUser(null); router.push({ pathname: '/contact/[userId]', params: { userId: target.id } }); } },
        {
          key: 'block',
          label: blockedIds.includes(optionsUser.id)
            ? `Unblock ${profileDisplayName(optionsUser)}`
            : `Block ${profileDisplayName(optionsUser)}`,
          icon: blockedIds.includes(optionsUser.id) ? 'checkmark-circle-outline' : 'ban-outline',
          destructive: !blockedIds.includes(optionsUser.id),
          onPress: () => { const target = optionsUser; setOptionsUser(null); promptBlockUser(target); },
        },
        {
          key: 'clear',
          label: 'Clear chat',
          icon: 'trash-outline',
          destructive: true,
          onPress: () => { const target = optionsUser; setOptionsUser(null); promptDeleteChat(target); },
        },
      ]
    : [];

  const myName = currentProfile ? profileDisplayName(currentProfile) : 'You';
  const visibleUsers = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return users;
    return users.filter((user) =>
      profileDisplayName(user).toLowerCase().includes(query) ||
      messagePreview(user.lastMessage).toLowerCase().includes(query),
    );
  }, [users, searchQuery]);

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <View style={[styles.header, { paddingHorizontal: horizontalPadding }]}>
        <Text style={styles.title} maxFontSizeMultiplier={1.1}>Chats</Text>
        <View style={styles.headerActions}>
          <Pressable style={({ pressed }) => [styles.headerButton, pressed && styles.pressed]} onPress={() => setDiscoveryOpen(true)} accessibilityRole="button" accessibilityLabel="Find people or enter an invite code" hitSlop={8}>
            <Ionicons name="person-add-outline" size={22} color={colors.text} />
          </Pressable>
          <Pressable style={({ pressed }) => [styles.profileButton, pressed && styles.pressed]} onPress={() => router.push('/(tabs)/settings')} accessibilityRole="button" accessibilityLabel="Open settings and profile" hitSlop={8}>
            <Avatar name={myName} uri={currentProfile?.avatar_url} size={38} />
          </Pressable>
        </View>
      </View>
      <View style={[styles.searchWrap, { marginHorizontal: horizontalPadding }]}>
        <Ionicons name="search-outline" size={19} color={colors.textMuted} />
        <TextInput
          style={styles.searchInput}
          value={searchQuery}
          onChangeText={setSearchQuery}
          placeholder="Search chats"
          placeholderTextColor={colors.textMuted}
          maxFontSizeMultiplier={1.1}
          returnKeyType="search"
          autoCorrect={false}
          accessibilityLabel="Search chats"
        />
        {searchQuery.length > 0 ? (
          <Pressable onPress={() => setSearchQuery('')} hitSlop={8} accessibilityRole="button" accessibilityLabel="Clear search">
            <Ionicons name="close-circle" size={18} color={colors.textMuted} />
          </Pressable>
        ) : null}
      </View>
      {pendingRequests.length > 0 ? (
        <Pressable
          style={({ pressed }) => [styles.requestsBanner, pressed && styles.pressed, { marginHorizontal: horizontalPadding }]}
          onPress={() => setRequestsOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={`Open ${pendingRequests.length} message requests`}
        >
          <View style={styles.requestsIcon}>
            <Ionicons name="mail-unread-outline" size={19} color={colors.primaryText} />
          </View>
          <View style={styles.requestsText}>
            <Text style={styles.requestsTitle}>Message Requests ({pendingRequests.length})</Text>
            <Text style={styles.requestsSubtitle} numberOfLines={1}>
              {profileDisplayName(pendingRequests[0].requester)} and others want to chat with you
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
        </Pressable>
      ) : null}
      {error ? (
        <View style={[styles.errorBanner, { marginHorizontal: horizontalPadding }]}>
          <Ionicons name="alert-circle" size={18} color={colors.danger} />
          <Text style={styles.errorText}>{error}</Text>
          <Pressable onPress={() => void load(true)} hitSlop={8}><Text style={styles.retryText}>Retry</Text></Pressable>
        </View>
      ) : null}
      {loading && users.length === 0 ? (
        <View style={styles.centerState}>
          <ActivityIndicator size="large" color={colors.primaryText} />
          <Text style={styles.centerStateText}>Loading people…</Text>
        </View>
      ) : (
        <FlatList
          data={visibleUsers}
          keyExtractor={(item) => item.id}
          contentContainerStyle={[visibleUsers.length === 0 ? styles.emptyListContent : styles.listContent, { paddingHorizontal: visibleUsers.length === 0 ? Math.max(28, horizontalPadding * 2) : horizontalPadding }]}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={colors.primaryText} colors={[colors.primaryText]} progressBackgroundColor={colors.surfaceRaised} />}
          renderItem={({ item }) => {
            const name = profileDisplayName(item);
            const preview = messagePreview(item.lastMessage);
            const showMediaIcon = !item.lastMessage?.content && item.lastMessage?.media_url != null;
            const isPeerTyping = Boolean(typingPeers[item.id]);
            const isBusy = busyPeerId === item.id;
            return (
              <Pressable style={({ pressed }) => [styles.row, pressed && styles.rowPressed]} onPress={() => openChat(item)} onLongPress={() => promptDeleteChat(item)} delayLongPress={350} accessibilityRole="button" accessibilityLabel={`Chat with ${name}`}>
                <Avatar
                  name={name}
                  uri={visibleAvatarUri(currentUserId, item)}
                  size={52}
                  onPress={() => router.push({ pathname: '/contact/[userId]', params: { userId: item.id } })}
                  accessibilityLabel={`View ${name}'s contact info`}
                />
                <View style={styles.rowBody}>
                  <View style={styles.rowTop}>
                    <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={1.2}>{name}</Text>
                    {item.lastMessage ? <Text style={styles.time} maxFontSizeMultiplier={1.1}>{formatListTime(item.lastMessage.created_at)}</Text> : null}
                  </View>
                  <View style={styles.rowBottom}>
                    {isPeerTyping ? (
                      <Text style={styles.previewTyping} numberOfLines={1} maxFontSizeMultiplier={1.1}>typing…</Text>
                    ) : item.lastMessage ? (
                      <Text style={styles.preview} numberOfLines={1} maxFontSizeMultiplier={1.1}>{showMediaIcon ? messagePreview(item.lastMessage).replace(/^\S+\s/, '') : preview}</Text>
                    ) : (
                      <Text style={styles.preview} numberOfLines={1} maxFontSizeMultiplier={1.1}>
                        {formatLastSeen(item.last_seen_at, item.hide_last_seen === true)}
                      </Text>
                    )}
                  </View>
                </View>
                <Pressable onPress={() => setOptionsUser(item)} disabled={isBusy} hitSlop={10} style={({ pressed }) => [styles.deleteButton, pressed && styles.pressed]} accessibilityRole="button" accessibilityLabel={`More options for ${name}`}>
                  {isBusy ? <ActivityIndicator size="small" color={colors.textMuted} /> : <Ionicons name="ellipsis-vertical" size={20} color={colors.textMuted} />}
                </Pressable>
              </Pressable>
            );
          }}
          ListEmptyComponent={
            <View style={styles.centerState}>
              <View style={styles.emptyIcon}><Ionicons name="people-outline" size={34} color={colors.primaryText} /></View>
              <Text style={styles.emptyTitle}>No chats yet</Text>
              <Text style={styles.centerStateText}>
                {currentUserId
                  ? 'Find someone by exact username or email, or share your invite code from Settings. Accepted chats appear here.'
                  : 'Sign in with another account to start a conversation.'}
              </Text>
            </View>
          }
        />
      )}
      <ChatOptionsSheet
        visible={optionsUser != null}
        options={options}
        onClose={() => setOptionsUser(null)}
      />

      {/* Message Requests inbox */}
      <Modal
        visible={requestsOpen}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setRequestsOpen(false)}
      >
        <View style={styles.modalOverlay}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setRequestsOpen(false)} accessibilityRole="button" accessibilityLabel="Close message requests" />
          <View style={[styles.modalSheet, { paddingTop: modalSafeArea.top + 12, paddingBottom: modalSafeArea.bottom + 20 }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Message Requests</Text>
              <Pressable onPress={() => setRequestsOpen(false)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Close">
                <Ionicons name="close" size={22} color={colors.textMuted} />
              </Pressable>
            </View>
            <FlatList
              data={pendingRequests}
              keyExtractor={(item) => item.id}
              contentContainerStyle={styles.modalList}
              ListEmptyComponent={<Text style={styles.centerStateText}>No pending requests.</Text>}
              renderItem={({ item }) => {
                const name = profileDisplayName(item.requester);
                const busy = respondingId === item.id;
                return (
                  <View style={styles.requestCard}>
                    <Pressable
                      style={styles.requestTop}
                      onPress={() => {
                        setRequestsOpen(false);
                        router.push({ pathname: '/chat/[userId]', params: { userId: item.requester_id } });
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`Open chat request from ${name}`}
                    >
                      <Avatar name={name} uri={visibleAvatarUri(currentUserId, item.requester)} size={46} />
                      <View style={styles.requestInfo}>
                        <Text style={styles.requestName} numberOfLines={1}>{name}</Text>
                        <Text style={styles.requestTime}>{formatListTime(item.created_at)}</Text>
                      </View>
                      <Ionicons name="chevron-forward" size={17} color={colors.textMuted} />
                    </Pressable>
                    {item.intro_message ? (
                      <View style={styles.introBubble}>
                        <Text style={styles.introText}>{item.intro_message}</Text>
                      </View>
                    ) : (
                      <Text style={styles.requestNoIntro}>No intro message</Text>
                    )}
                    <View style={styles.requestActions}>
                      <Pressable
                        style={({ pressed }) => [styles.requestAccept, pressed && styles.pressed]}
                        disabled={busy}
                        onPress={() => void respondToRequest(item, 'accepted')}
                        accessibilityRole="button"
                        accessibilityLabel={`Accept chat request from ${name}`}
                      >
                        {busy ? <ActivityIndicator size="small" color={colors.textOnPrimary} /> : <Ionicons name="checkmark" size={17} color={colors.textOnPrimary} />}
                        <Text style={styles.requestAcceptText}>Accept</Text>
                      </Pressable>
                      <Pressable
                        style={({ pressed }) => [styles.requestDecline, pressed && styles.pressed]}
                        disabled={busy}
                        onPress={() => promptDeclineRequest(item)}
                        accessibilityRole="button"
                        accessibilityLabel={`Decline chat request from ${name}`}
                      >
                        <Text style={styles.requestDeclineText}>Decline</Text>
                      </Pressable>
                      <Pressable
                        style={({ pressed }) => [styles.requestBlock, pressed && styles.pressed]}
                        disabled={busy}
                        onPress={() => promptBlockRequester(item)}
                        accessibilityRole="button"
                        accessibilityLabel={`Block ${name}`}
                      >
                        <Text style={styles.requestBlockText}>Block</Text>
                      </Pressable>
                    </View>
                  </View>
                );
              }}
            />
          </View>
        </View>
      </Modal>

      {/* Find people + join via invite code */}
      <Modal
        visible={discoveryOpen}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={closeDiscovery}
      >
        <View style={styles.modalOverlay}>
          <Pressable style={StyleSheet.absoluteFill} onPress={closeDiscovery} accessibilityRole="button" accessibilityLabel="Close find people" />
          <View style={[styles.modalSheet, { paddingTop: modalSafeArea.top + 12, paddingBottom: modalSafeArea.bottom + 20 }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Find people</Text>
              <Pressable onPress={closeDiscovery} hitSlop={8} accessibilityRole="button" accessibilityLabel="Close">
                <Ionicons name="close" size={22} color={colors.textMuted} />
              </Pressable>
            </View>
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.modalList}>
              <Text style={styles.discoveryLabel}>JOIN VIA INVITE CODE</Text>
              <View style={styles.discoveryInputRow}>
                <Ionicons name="key-outline" size={18} color={colors.textMuted} />
                <TextInput
                  style={styles.discoveryInput}
                  value={discoveryInvite}
                  onChangeText={setDiscoveryInvite}
                  placeholder="Paste code or varta://invite/…"
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  onSubmitEditing={() => void openInviteCode()}
                  accessibilityLabel="Invite code or link"
                />
                <Pressable
                  style={({ pressed }) => [styles.discoveryButton, pressed && styles.pressed]}
                  onPress={() => void openInviteCode()}
                  accessibilityRole="button"
                  accessibilityLabel="Look up invite code"
                >
                  <Text style={styles.discoveryButtonText}>Join</Text>
                </Pressable>
              </View>

              <Text style={[styles.discoveryLabel, { marginTop: 22 }]}>SEARCH BY EXACT USERNAME OR EMAIL</Text>
              <View style={styles.discoveryInputRow}>
                <Ionicons name="search-outline" size={18} color={colors.textMuted} />
                <TextInput
                  style={styles.discoveryInput}
                  value={discoveryQuery}
                  onChangeText={setDiscoveryQuery}
                  placeholder="username or email"
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="search"
                  onSubmitEditing={() => void runDiscoverySearch()}
                  accessibilityLabel="Exact username or email"
                />
                <Pressable
                  style={({ pressed }) => [styles.discoveryButton, pressed && styles.pressed]}
                  onPress={() => void runDiscoverySearch()}
                  disabled={discoveryLoading}
                  accessibilityRole="button"
                  accessibilityLabel="Search for user"
                >
                  {discoveryLoading ? <ActivityIndicator size="small" color={colors.textOnPrimary} /> : <Text style={styles.discoveryButtonText}>Find</Text>}
                </Pressable>
              </View>

              {discoveryError ? <Text style={styles.discoveryError}>{discoveryError}</Text> : null}
              {discoverySearched && !discoveryLoading && discoveryResults.length === 0 && !discoveryError ? (
                <Text style={styles.discoveryHint}>No exact matches. Ask for their invite code instead.</Text>
              ) : null}
              {discoveryResults.map((profile) => {
                const name = profileDisplayName(profile);
                const subtitle = profile.hide_email === false && profile.email ? profile.email : '@' + (profile.email?.split('@')[0] ?? name);
                return (
                  <Pressable
                    key={profile.id}
                    style={({ pressed }) => [styles.discoveryResult, pressed && styles.pressed]}
                    onPress={() => {
                      closeDiscovery();
                      router.push({ pathname: '/chat/[userId]', params: { userId: profile.id } });
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`Open chat request flow for ${name}`}
                  >
                    <Avatar name={name} uri={visibleAvatarUri(currentUserId, profile)} size={44} />
                    <View style={styles.requestInfo}>
                      <Text style={styles.requestName}>{name}</Text>
                      <Text style={styles.requestTime} numberOfLines={1}>{subtitle}</Text>
                    </View>
                    <Ionicons name="chevron-forward" size={17} color={colors.textMuted} />
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = createThemedStyles(() => ({
  safeArea: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 10, paddingBottom: 12, gap: 12 },
  title: { fontSize: 24, fontWeight: '800', color: colors.text, letterSpacing: -0.5 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  headerButton: { width: 38, height: 38, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  profileButton: { borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.7 },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    height: 46,
    paddingHorizontal: 14,
    marginBottom: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
  },
  searchInput: { flex: 1, fontSize: 15, color: colors.text, paddingVertical: 0 },
  errorBanner: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10, padding: 12, borderRadius: radius.md, backgroundColor: colors.dangerSoft, borderWidth: 1, borderColor: 'rgba(248,113,113,0.25)' },
  errorText: { flex: 1, fontSize: 13, color: colors.danger },
  retryText: { fontSize: 13, fontWeight: '700', color: colors.danger },
  listContent: { paddingBottom: 24 },
  emptyListContent: { flexGrow: 1, justifyContent: 'center' },
  centerState: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 48, paddingHorizontal: 16, gap: 12 },
  centerStateText: { fontSize: 14, lineHeight: 20, color: colors.textMuted, textAlign: 'center' },
  emptyIcon: { width: 72, height: 72, borderRadius: 24, backgroundColor: colors.primarySoft, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  rowPressed: { backgroundColor: colors.primarySoft },
  rowBody: { flex: 1, gap: 5 },
  rowTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  name: { flex: 1, fontSize: 16, fontWeight: '700', color: colors.text },
  time: { fontSize: 12, color: colors.textMuted },
  rowBottom: { flexDirection: 'row', alignItems: 'center' },
  preview: { flex: 1, fontSize: 13.5, color: colors.textMuted },
  previewTyping: { flex: 1, fontSize: 13.5, fontWeight: '700', color: colors.primaryText },
  deleteButton: { width: 32, height: 32, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  requestsBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 10,
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: radius.lg,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.border,
  },
  requestsIcon: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  requestsText: { flex: 1, gap: 2 },
  requestsTitle: { fontSize: 14.5, fontWeight: '700', color: colors.primaryText },
  requestsSubtitle: { fontSize: 12.5, color: colors.textMuted },
  modalOverlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: colors.overlay },
  modalSheet: {
    maxHeight: '88%',
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  modalTitle: { fontSize: 18, fontWeight: '800', color: colors.text },
  modalList: { paddingHorizontal: 18, paddingTop: 14, gap: 12 },
  requestCard: {
    padding: 14,
    borderRadius: radius.lg,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.border,
    gap: 10,
  },
  requestTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  requestInfo: { flex: 1, gap: 3 },
  requestName: { fontSize: 15.5, fontWeight: '700', color: colors.text },
  requestTime: { fontSize: 12, color: colors.textMuted },
  introBubble: {
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: radius.md,
    backgroundColor: colors.ownBubble,
  },
  introText: { fontSize: 14, lineHeight: 20, color: colors.text },
  requestNoIntro: { fontSize: 12.5, fontStyle: 'italic', color: colors.textMuted },
  requestActions: { flexDirection: 'row', gap: 8 },
  requestAccept: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  requestAcceptText: { fontSize: 13.5, fontWeight: '700', color: colors.textOnPrimary },
  requestDecline: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  requestDeclineText: { fontSize: 13.5, fontWeight: '600', color: colors.text },
  requestBlock: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: colors.dangerSoft,
  },
  requestBlockText: { fontSize: 13.5, fontWeight: '600', color: colors.danger },
  discoveryLabel: { fontSize: 11, fontWeight: '700', letterSpacing: 0.8, color: colors.textMuted },
  discoveryInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 8,
    paddingLeft: 12,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.border,
  },
  discoveryInput: { flex: 1, paddingVertical: 11, fontSize: 14, color: colors.text },
  discoveryButton: {
    paddingVertical: 11,
    paddingHorizontal: 16,
    borderTopRightRadius: radius.pill,
    borderBottomRightRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  discoveryButtonText: { fontSize: 13.5, fontWeight: '700', color: colors.textOnPrimary },
  discoveryError: { fontSize: 13, color: colors.danger, marginTop: 10 },
  discoveryHint: { fontSize: 13, color: colors.textMuted, marginTop: 12 },
  discoveryResult: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
}));
