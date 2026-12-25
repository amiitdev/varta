import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, FlatList, Pressable, RefreshControl, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Avatar } from '../../components/Avatar';
import { ChatOptionsSheet, type ChatOptionItem } from '../../components/ChatOptionsSheet';
import { ProfilePhotoModal } from '../../components/ProfilePhotoModal';
import { showAlert, confirmAction } from '../../lib/alert';
import { blockPeer, fetchMyBlockedIds, unblockPeer } from '../../lib/blocks';
import { clearChatForPeer, readChatPrefs, isMessageHiddenForMe } from '../../lib/chatPrefs';
import { markMessagesDelivered } from '../../lib/chatService';
import { formatListTime, messagePreview, profileDisplayName } from '../../lib/format';
import { visibleAvatarUri } from '../../lib/privacy';
import { withProfileSource } from '../../lib/profiles';
import { useResponsiveLayout } from '../../lib/layout';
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
  const [viewingProfile, setViewingProfile] = useState<Profile | null>(null);
  const [users, setUsers] = useState<ChatUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [typingPeers, setTypingPeers] = useState<Record<string, boolean>>({});
  const [blockedIds, setBlockedIds] = useState<string[]>([]);
  const [optionsUser, setOptionsUser] = useState<ChatUser | null>(null);
  const [busyPeerId, setBusyPeerId] = useState<string | null>(null);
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
      const [ownProfileResult, profilesResult, messagesResult, myBlocks] = await Promise.all([
        withProfileSource((table) => supabase.from(table).select('*').eq('id', user.id).maybeSingle()),
        withProfileSource((table) => supabase.from(table).select('*').neq('id', user.id).order('display_name', { ascending: true })),
        supabase.from('messages').select('*').or(`sender_id.eq.${user.id},receiver_id.eq.${user.id}`).order('created_at', { ascending: false }).limit(200),
        fetchMyBlockedIds(user.id),
      ]);
      if (ownProfileResult.error) throw ownProfileResult.error;
      if (profilesResult.error) throw profilesResult.error;
      if (messagesResult.error) throw messagesResult.error;
      setCurrentProfile((ownProfileResult.data as Profile | null) ?? null);
      setBlockedIds(myBlocks);
      const blockedSet = new Set(myBlocks);
      const lastByPeer = new Map<string, Message>();
      for (const message of (messagesResult.data ?? []) as Message[]) {
        const peerId = message.sender_id === user.id ? message.receiver_id : message.sender_id;
        if (blockedSet.has(peerId)) continue;
        if (isMessageHiddenForMe(message, peerId, prefs)) continue;
        if (!lastByPeer.has(peerId)) lastByPeer.set(peerId, message);
      }
      const list: ChatUser[] = ((profilesResult.data ?? []) as Profile[])
        .filter((profile) => !blockedSet.has(profile.id))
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
      setError(unexpected instanceof Error ? unexpected.message : 'Failed to load chats.');
    } finally { setLoading(false); setRefreshing(false); }
  }, []);

  useFocusEffect(useCallback(() => { void load(!hasLoadedRef.current); }, [load]));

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

  const options: ChatOptionItem[] = optionsUser
    ? [
        { key: 'profile', label: 'View contact', icon: 'person-outline', onPress: () => { setViewingProfile(optionsUser); setOptionsUser(null); } },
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

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <View style={[styles.header, { paddingHorizontal: horizontalPadding + 4 }]}>
        <View style={styles.headerText}>
          <Text style={styles.title}>Chats</Text>
          <Text style={styles.subtitle} numberOfLines={1}>Signed in as {myName}</Text>
        </View>
        <Pressable style={({ pressed }) => [styles.profileButton, pressed && styles.pressed]} onPress={() => router.push('/(tabs)/settings')} accessibilityRole="button" accessibilityLabel="Open settings and profile" hitSlop={8}>
          <Avatar name={myName} uri={currentProfile?.avatar_url} size={44} />
        </Pressable>
      </View>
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
          data={users}
          keyExtractor={(item) => item.id}
          contentContainerStyle={[users.length === 0 ? styles.emptyListContent : styles.listContent, { paddingHorizontal: users.length === 0 ? Math.max(28, horizontalPadding * 2) : horizontalPadding }]}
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
                  size={46}
                  onPress={() => setViewingProfile(item)}
                />
                <View style={styles.rowBody}>
                  <View style={styles.rowTop}>
                    <Text style={styles.name} numberOfLines={1}>{name}</Text>
                    {item.lastMessage ? <Text style={styles.time}>{formatListTime(item.lastMessage.created_at)}</Text> : null}
                  </View>
                  <View style={styles.rowBottom}>
                    {isPeerTyping ? (
                      <Text style={styles.previewTyping} numberOfLines={1}>typing…</Text>
                    ) : (
                      <Text style={styles.preview} numberOfLines={1}>{showMediaIcon ? messagePreview(item.lastMessage).replace(/^\S+\s/, '') : preview}</Text>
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
              <Text style={styles.emptyTitle}>No one else here yet</Text>
              <Text style={styles.centerStateText}>{currentUserId ? 'Create a second account on another device or open the web version in a browser, then pull down to refresh.' : 'Sign in with another account to start a conversation.'}</Text>
            </View>
          }
        />
      )}
      <ProfilePhotoModal
        visible={viewingProfile != null}
        profile={viewingProfile}
        avatarUri={viewingProfile ? visibleAvatarUri(currentUserId, viewingProfile) : null}
        onClose={() => setViewingProfile(null)}
      />
      <ChatOptionsSheet
        visible={optionsUser != null}
        options={options}
        onClose={() => setOptionsUser(null)}
      />
    </SafeAreaView>
  );
}

const styles = createThemedStyles(() => ({
  safeArea: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 8, paddingBottom: 14, gap: 12 },
  headerText: { flex: 1 },
  title: { fontSize: 28, fontWeight: '800', color: colors.text, letterSpacing: -0.5 },
  subtitle: { marginTop: 2, fontSize: 13, color: colors.textMuted },
  profileButton: { borderRadius: radius.pill, borderWidth: 2, borderColor: colors.border, padding: 2, backgroundColor: colors.surface },
  pressed: { opacity: 0.7 },
  errorBanner: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10, padding: 12, borderRadius: radius.md, backgroundColor: colors.dangerSoft, borderWidth: 1, borderColor: 'rgba(248,113,113,0.25)' },
  errorText: { flex: 1, fontSize: 13, color: colors.danger },
  retryText: { fontSize: 13, fontWeight: '700', color: colors.danger },
  listContent: { paddingBottom: 24, gap: 8 },
  emptyListContent: { flexGrow: 1, justifyContent: 'center' },
  centerState: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 48, paddingHorizontal: 16, gap: 12 },
  centerStateText: { fontSize: 14, lineHeight: 20, color: colors.textMuted, textAlign: 'center' },
  emptyIcon: { width: 72, height: 72, borderRadius: 24, backgroundColor: colors.primarySoft, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  rowPressed: { backgroundColor: colors.primarySoft },
  rowBody: { flex: 1, gap: 4 },
  rowTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  name: { flex: 1, fontSize: 16, fontWeight: '700', color: colors.text },
  time: { fontSize: 12, color: colors.textMuted },
  rowBottom: { flexDirection: 'row', alignItems: 'center' },
  preview: { flex: 1, fontSize: 13.5, color: colors.textMuted },
  previewTyping: { flex: 1, fontSize: 13.5, fontWeight: '700', color: colors.primaryText },
  deleteButton: { width: 34, height: 34, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
}));
