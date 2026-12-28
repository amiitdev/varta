import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  ImageBackground,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Avatar } from '../../components/Avatar';
import { ChatOptionsSheet, type ChatOptionItem } from '../../components/ChatOptionsSheet';
import { MediaViewerModal } from '../../components/MediaViewerModal';
import { ProfilePhotoModal } from '../../components/ProfilePhotoModal';
import { showAlert, confirmAction } from '../../lib/alert';
import { blockPeer, fetchMyBlockedIds, unblockPeer } from '../../lib/blocks';
import { useCall } from '../../lib/CallContext';
import { clearChatForPeer, readChatPrefs } from '../../lib/chatPrefs';
import { formatLastSeen, profileDisplayName } from '../../lib/format';
import { usePeerLastSeenUpdates } from '../../lib/lastSeen';
import { useResponsiveLayout } from '../../lib/layout';
import { visibleAvatarUri } from '../../lib/privacy';
import { withProfileSource } from '../../lib/profiles';
import {
  fetchSharedMedia,
  sharedMediaDisplayUri,
  type SharedMediaItem,
} from '../../lib/sharedMedia';
import { supabase } from '../../lib/supabase';
import { colors, radius, createThemedStyles } from '../../lib/theme';
import { showToast } from '../../lib/toast';
import type { Profile } from '../../lib/types';
import { useTheme } from '../../lib/ThemeContext';

type MediaFilter = 'all' | 'image' | 'video';

function formatJoined(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

/** WhatsApp-style contact info: profile, last seen, shared photos & videos. */
export default function ContactInfoScreen() {
  useTheme();
  const router = useRouter();
  const { startOutgoingCall } = useCall();
  const { horizontalPadding, width: windowWidth } = useResponsiveLayout();
  const params = useLocalSearchParams<{ userId?: string | string[]; online?: string | string[] }>();
  const rawPeerId = params.userId;
  const peerId = Array.isArray(rawPeerId) ? rawPeerId[0] : rawPeerId;

  const [me, setMe] = useState<string | null>(null);
  const [peer, setPeer] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [media, setMedia] = useState<SharedMediaItem[]>([]);
  const [mediaLoading, setMediaLoading] = useState(true);
  const [blockedByMe, setBlockedByMe] = useState(false);
  const [busy, setBusy] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [showPhoto, setShowPhoto] = useState(false);
  const [showMediaGrid, setShowMediaGrid] = useState(false);
  const [mediaFilter, setMediaFilter] = useState<MediaFilter>('all');
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);

  const load = useCallback(async (showSpinner: boolean) => {
    if (!peerId) return;
    if (showSpinner) setLoading(true);
    setError(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.user) {
        router.replace('/(auth)/login');
        return;
      }
      const userId = session.user.id;
      setMe(userId);

      const [profileResult, blocks] = await Promise.all([
        withProfileSource((table) =>
          supabase.from(table).select('*').eq('id', peerId).maybeSingle(),
        ),
        fetchMyBlockedIds(userId),
      ]);
      if (profileResult.error) throw profileResult.error;
      setPeer((profileResult.data as Profile | null) ?? null);
      setBlockedByMe(blocks.includes(peerId));
    } catch (unexpected) {
      setError(unexpected instanceof Error ? unexpected.message : 'Could not load contact info.');
    } finally {
      setLoading(false);
    }
  }, [peerId, router]);

  const loadMedia = useCallback(async () => {
    if (!me || !peerId) return;
    setMediaLoading(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const prefs = readChatPrefs(session?.user);
      const items = await fetchSharedMedia(me, peerId, prefs);
      setMedia(items);
    } catch (unexpected) {
      console.warn('[contact] Could not load shared media:', unexpected);
    } finally {
      setMediaLoading(false);
    }
  }, [me, peerId]);

  useEffect(() => {
    void load(true);
  }, [load]);

  useEffect(() => {
    if (me) void loadMedia();
  }, [me, loadMedia]);

  // Own Realtime topic so this screen never collides with the chat screen's channels.
  usePeerLastSeenUpdates(peerId, setPeer, 'contact-last-seen');

  // Presence snapshot handed over from the chat header (chat keeps its own room channel).
  const rawOnline = Array.isArray(params.online) ? params.online[0] : params.online;
  const peerOnline = rawOnline === '1';

  // Refresh shared media when messages are sent, edited or deleted.
  useEffect(() => {
    if (!me || !peerId) return;
    let active = true;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    const topic = `contact-media:${[me, peerId].sort().join(':')}`;
    void (async () => {
      const stale = supabase.getChannels().find((candidate) => candidate.topic === `realtime:${topic}`);
      if (stale) await supabase.removeChannel(stale);
      if (!active) return;
      channel = supabase
        .channel(topic)
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'messages' },
          (payload) => {
            const row = payload.new as { sender_id?: string; receiver_id?: string; media_url?: string | null };
            const inRoom =
              (row.sender_id === me && row.receiver_id === peerId) ||
              (row.sender_id === peerId && row.receiver_id === me);
            if (inRoom && row.media_url) void loadMedia();
          },
        )
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'messages' },
          () => { void loadMedia(); },
        )
        .subscribe();
    })();
    return () => {
      active = false;
      if (channel) void supabase.removeChannel(channel);
    };
  }, [me, peerId, loadMedia]);

  const peerName = profileDisplayName(peer);
  const avatarUri = peer ? visibleAvatarUri(me, peer) : null;
  const emailVisible = Boolean(peer?.email && peer.email.trim().length > 0 && !peer.hide_email);
  const lastSeenLabel = formatLastSeen(peer?.last_seen_at, peer?.hide_last_seen === true);
  const joinedLabel = formatJoined(peer?.created_at);

  const filteredMedia = useMemo(() => {
    if (mediaFilter === 'all') return media;
    return media.filter((item) => item.mediaType === mediaFilter);
  }, [media, mediaFilter]);

  const previewMedia = media.slice(0, 3);
  const thumbSize = Math.floor((windowWidth - horizontalPadding * 2 - 8) / 3);
  const imageCount = media.filter((item) => item.mediaType === 'image').length;
  const videoCount = media.filter((item) => item.mediaType === 'video').length;
  const mediaSummary = `${imageCount} ${imageCount === 1 ? 'photo' : 'photos'} · ${videoCount} ${videoCount === 1 ? 'video' : 'videos'}`;

  function goToChat(extra: Record<string, string> = {}) {
    if (!peerId) return;
    router.push({ pathname: '/chat/[userId]', params: { userId: peerId, ...extra } });
  }

  function handleCall(kind: 'voice' | 'video') {
    if (!peerId || !peer || blockedByMe) return;
    void startOutgoingCall(peerId, kind).catch((callError) => {
      showAlert(
        'Could not start call',
        callError instanceof Error ? callError.message : 'Please try again.',
      );
    });
  }

  function promptBlock() {
    if (!peerId || !me) return;
    confirmAction({
      title: blockedByMe ? `Unblock ${peerName}?` : `Block ${peerName}?`,
      message: blockedByMe
        ? `${peerName} will be able to message and call you again.`
        : `${peerName} won't be able to message or call you, and this chat will be hidden from your list. You can unblock anytime.`,
      confirmText: blockedByMe ? 'Unblock' : 'Block',
      destructive: !blockedByMe,
      onConfirm: () => { void toggleBlock(); },
    });
  }

  async function toggleBlock() {
    if (!peerId || !me || busy) return;
    setBusy(true);
    try {
      if (blockedByMe) {
        await unblockPeer(me, peerId);
        setBlockedByMe(false);
        showToast(`${peerName} unblocked.`, 'success', 'Done');
      } else {
        await blockPeer(me, peerId);
        setBlockedByMe(true);
        showToast(`${peerName} blocked.`, 'success', 'Done');
      }
    } catch (unexpected) {
      showAlert(
        blockedByMe ? 'Could not unblock contact' : 'Could not block contact',
        unexpected instanceof Error ? unexpected.message : 'Please try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  function promptClearChat() {
    if (!peerId || !me) return;
    confirmAction({
      title: 'Clear this chat?',
      message: `Messages with ${peerName} will be hidden for you only — ${peerName} keeps their copy.`,
      confirmText: 'Clear for me',
      destructive: true,
      onConfirm: () => { void clearChat(); },
    });
  }

  async function clearChat() {
    if (!peerId || !me || busy) return;
    setBusy(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      await clearChatForPeer(readChatPrefs(session?.user), peerId);
      setMedia([]);
      showToast('Chat cleared.', 'success', 'Done');
    } catch (unexpected) {
      showAlert('Could not clear chat', unexpected instanceof Error ? unexpected.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }

  const options: ChatOptionItem[] = [
    { key: 'photo', label: 'View profile photo', icon: 'image-outline', onPress: () => { setOptionsOpen(false); setShowPhoto(true); } },
    { key: 'search', label: 'Search in chat', icon: 'search-outline', onPress: () => { setOptionsOpen(false); goToChat({ search: '1' }); } },
    {
      key: 'block',
      label: blockedByMe ? `Unblock ${peerName}` : `Block ${peerName}`,
      icon: blockedByMe ? 'checkmark-circle-outline' : 'ban-outline',
      destructive: !blockedByMe,
      onPress: () => { setOptionsOpen(false); promptBlock(); },
    },
    {
      key: 'clear',
      label: 'Clear chat',
      icon: 'trash-outline',
      destructive: true,
      onPress: () => { setOptionsOpen(false); promptClearChat(); },
    },
  ];

  function openMediaGrid(filter: MediaFilter = 'all') {
    setMediaFilter(filter);
    setShowMediaGrid(true);
  }

  function renderThumbnail(item: SharedMediaItem, size: number, index: number) {
    const uri = sharedMediaDisplayUri(item);
    const isVideo = item.mediaType === 'video';
    return (
      <Pressable
        key={item.id}
        style={({ pressed }) => [styles.thumb, { width: size, height: size }, pressed && styles.pressed]}
        onPress={() => {
          setMediaFilter('all');
          setViewerIndex(index);
        }}
        accessibilityRole="button"
        accessibilityLabel={isVideo ? 'Open shared video' : 'Open shared photo'}
      >
        <Image
          source={{ uri }}
          style={styles.thumbImage}
          contentFit="cover"
          transition={150}
        />
        {isVideo ? (
          <View style={styles.thumbVideoOverlay} pointerEvents="none">
            <View style={styles.thumbPlayBadge}>
              <Ionicons name="play" size={12} color="#FFFFFF" />
            </View>
            <Ionicons name="videocam" size={13} color="#FFFFFF" />
          </View>
        ) : null}
      </Pressable>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      {showMediaGrid ? (
        <>
          <View style={[styles.header, { paddingHorizontal: 8 }]}>
            <Pressable
              style={({ pressed }) => [styles.headerButton, pressed && styles.pressed]}
              onPress={() => setShowMediaGrid(false)}
              accessibilityRole="button"
              accessibilityLabel="Back to contact info"
              hitSlop={6}
            >
              <Ionicons name="arrow-back" size={22} color={colors.text} />
            </Pressable>
            <View style={styles.headerTitleWrap}>
              <Text style={styles.gridTitle} numberOfLines={1}>Shared media</Text>
              <Text style={styles.gridSubtitle} maxFontSizeMultiplier={1}>
                {media.length} {media.length === 1 ? 'item' : 'items'}
              </Text>
            </View>
            <View style={styles.headerButton} />
          </View>
          <View style={styles.tabs}>
            {([
              ['all', `All (${media.length})`],
              ['image', `Photos (${imageCount})`],
              ['video', `Videos (${videoCount})`],
            ] as const).map(([key, label]) => (
              <Pressable
                key={key}
                style={({ pressed }) => [
                  styles.tab,
                  mediaFilter === key && styles.tabActive,
                  pressed && styles.pressed,
                ]}
                onPress={() => setMediaFilter(key)}
                accessibilityRole="button"
                accessibilityLabel={label}
              >
                <Text style={[styles.tabText, mediaFilter === key && styles.tabTextActive]}>
                  {label}
                </Text>
              </Pressable>
            ))}
          </View>
          {mediaLoading ? (
            <View style={styles.centerState}>
              <ActivityIndicator size="small" color={colors.primaryText} />
            </View>
          ) : filteredMedia.length === 0 ? (
            <View style={styles.centerState}>
              <Ionicons name="images-outline" size={38} color={colors.textMuted} />
              <Text style={styles.emptyText}>No {mediaFilter === 'all' ? 'media' : mediaFilter === 'image' ? 'photos' : 'videos'} shared yet</Text>
            </View>
          ) : (
            <ScrollView contentContainerStyle={[styles.gridContent, { paddingHorizontal: horizontalPadding }]}>
              <View style={styles.grid}>
                {filteredMedia.map((item) => (
                  <Pressable
                    key={item.id}
                    style={({ pressed }) => [styles.gridItem, pressed && styles.pressed]}
                    onPress={() => {
                      const index = filteredMedia.findIndex((candidate) => candidate.id === item.id);
                      setViewerIndex(index >= 0 ? index : 0);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={item.mediaType === 'video' ? 'Open shared video' : 'Open shared photo'}
                  >
                    <Image
                      source={{ uri: sharedMediaDisplayUri(item) }}
                      style={styles.gridImage}
                      contentFit="cover"
                      transition={150}
                    />
                    {item.mediaType === 'video' ? (
                      <View style={styles.thumbVideoOverlay} pointerEvents="none">
                        <View style={styles.thumbPlayBadge}>
                          <Ionicons name="play" size={12} color="#FFFFFF" />
                        </View>
                        <Ionicons name="videocam" size={13} color="#FFFFFF" />
                      </View>
                    ) : null}
                  </Pressable>
                ))}
              </View>
            </ScrollView>
          )}
        </>
      ) : (
        <ScrollView contentContainerStyle={styles.scrollContent}>
          <View style={[styles.header, { paddingHorizontal: 8 }]}>
            <Pressable
              style={({ pressed }) => [styles.headerButton, pressed && styles.pressed]}
              onPress={() => {
                if (router.canGoBack()) router.back();
                else router.replace('/(tabs)');
              }}
              accessibilityRole="button"
              accessibilityLabel="Go back"
              hitSlop={6}
            >
              <Ionicons name="arrow-back" size={22} color={colors.text} />
            </Pressable>
            <View style={styles.headerTitleWrap} />
            <Pressable
              style={({ pressed }) => [styles.headerButton, pressed && styles.pressed]}
              onPress={() => setOptionsOpen(true)}
              accessibilityRole="button"
              accessibilityLabel={`More options for ${peerName}`}
              hitSlop={6}
            >
              <Ionicons name="ellipsis-vertical" size={20} color={colors.text} />
            </Pressable>
          </View>

          {loading ? (
            <View style={styles.centerState}>
              <ActivityIndicator size="large" color={colors.primaryText} />
            </View>
          ) : error || !peer ? (
            <View style={styles.centerState}>
              <Ionicons name="alert-circle-outline" size={36} color={colors.danger} />
              <Text style={styles.emptyText}>{error ?? 'Contact not found.'}</Text>
              <Pressable style={styles.retryButton} onPress={() => void load(false)}>
                <Text style={styles.retryText}>Retry</Text>
              </Pressable>
            </View>
          ) : (
            <>
              {/* Hero: avatar, name, last seen / email */}
              <View style={[styles.hero, { paddingHorizontal: horizontalPadding }]}>
                <Avatar
                  name={peerName}
                  uri={avatarUri}
                  size={150}
                  style={styles.heroAvatar}
                  onPress={() => setShowPhoto(true)}
                  accessibilityLabel={`View ${peerName}'s profile photo`}
                />
                <Text style={styles.heroName} numberOfLines={2} maxFontSizeMultiplier={1.1}>
                  {peerName}
                </Text>
                <Text style={[styles.heroStatus, peerOnline && styles.heroOnline]} numberOfLines={1} maxFontSizeMultiplier={1.1}>
                  {peerOnline ? 'Online' : lastSeenLabel}
                </Text>
                {emailVisible ? (
                  <Text style={styles.heroEmail} numberOfLines={1} maxFontSizeMultiplier={1.1}>
                    {peer.email}
                  </Text>
                ) : null}
              </View>

              {/* WhatsApp-style quick actions */}
              <View style={[styles.actionsRow, { paddingHorizontal: horizontalPadding }]}>
                <QuickAction icon="call" label="Voice" disabled={blockedByMe} onPress={() => handleCall('voice')} />
                <QuickAction icon="videocam" label="Video" disabled={blockedByMe} onPress={() => handleCall('video')} />
                <QuickAction icon="chatbubble-outline" label="Message" disabled={blockedByMe} onPress={() => goToChat()} />
                <QuickAction icon="search-outline" label="Search" disabled={blockedByMe} onPress={() => goToChat({ search: '1' })} />
              </View>

              <View style={styles.sectionDivider} />

              {/* Media, links and docs */}
              <Pressable
                style={({ pressed }) => [styles.mediaHeader, { paddingHorizontal: horizontalPadding }, pressed && styles.pressed]}
                onPress={() => openMediaGrid('all')}
                accessibilityRole="button"
                accessibilityLabel="View all shared media"
              >
                <Text style={styles.mediaTitle} maxFontSizeMultiplier={1.1}>Media, links and docs</Text>
                <View style={styles.mediaCountWrap}>
                  <Text style={styles.mediaCount} maxFontSizeMultiplier={1}>{media.length}</Text>
                  <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
                </View>
              </Pressable>

              {mediaLoading ? (
                <View style={styles.mediaPreviewLoading}>
                  <ActivityIndicator size="small" color={colors.primaryText} />
                </View>
              ) : previewMedia.length > 0 ? (
                <View style={[styles.mediaStrip, { paddingHorizontal: horizontalPadding }]}>
                  {previewMedia.map((item, index) => renderThumbnail(item, thumbSize, index))}
                </View>
              ) : (
                <Text style={[styles.noMediaText, { paddingHorizontal: horizontalPadding }]}>
                  No photos or videos shared yet
                </Text>
              )}

              <View style={styles.sectionDivider} />

              {/* Account information */}
              <View style={{ paddingHorizontal: horizontalPadding }}>
                {emailVisible ? (
                  <InfoRow icon="mail-outline" label="Email" value={peer.email ?? ''} />
                ) : null}
                <InfoRow icon="time-outline" label="Last seen" value={lastSeenLabel} />
                {joinedLabel ? (
                  <InfoRow icon="calendar-outline" label="Joined Varta" value={joinedLabel} />
                ) : null}
                <InfoRow
                  icon="images-outline"
                  label="Shared media"
                  value={mediaSummary}
                  onPress={() => openMediaGrid('all')}
                />
              </View>

              <View style={styles.sectionDivider} />

              <View style={{ paddingHorizontal: horizontalPadding }}>
                <InfoRow
                  icon={blockedByMe ? 'checkmark-circle-outline' : 'ban-outline'}
                  label={blockedByMe ? `Unblock ${peerName}` : `Block ${peerName}`}
                  danger={!blockedByMe}
                  onPress={promptBlock}
                />
                <InfoRow icon="trash-outline" label="Clear chat" danger onPress={promptClearChat} />
              </View>
              <View style={{ height: 28 }} />
            </>
          )}
        </ScrollView>
      )}

      <ProfilePhotoModal
        visible={showPhoto && peer != null}
        profile={peer}
        avatarUri={avatarUri}
        onClose={() => setShowPhoto(false)}
      />

      <ChatOptionsSheet
        visible={optionsOpen}
        options={options}
        onClose={() => setOptionsOpen(false)}
      />

      <MediaViewerModal
        visible={viewerIndex != null}
        items={filteredMedia}
        index={viewerIndex ?? 0}
        me={me}
        peerName={peerName}
        onIndexChange={setViewerIndex}
        onClose={() => setViewerIndex(null)}
      />
    </SafeAreaView>
  );
}

function QuickAction({
  icon,
  label,
  disabled,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      style={({ pressed }) => [styles.quickAction, pressed && styles.pressed, disabled && styles.disabled]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <View style={styles.quickActionIcon}>
        <Ionicons name={icon} size={22} color={colors.text} />
      </View>
      <Text style={styles.quickActionLabel} maxFontSizeMultiplier={1.1}>{label}</Text>
    </Pressable>
  );
}

function InfoRow({
  icon,
  label,
  value,
  danger = false,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  value?: string;
  danger?: boolean;
  onPress?: () => void;
}) {
  const content = (
    <View style={styles.infoRow}>
      <Ionicons
        name={icon}
        size={22}
        color={danger ? colors.danger : colors.textMuted}
        style={styles.infoIcon}
      />
      <View style={styles.infoText}>
        <Text style={[styles.infoLabel, danger && styles.infoDanger]} maxFontSizeMultiplier={1.1}>
          {label}
        </Text>
        {value ? (
          <Text style={styles.infoValue} numberOfLines={2} maxFontSizeMultiplier={1.1}>
            {value}
          </Text>
        ) : null}
      </View>
      {onPress ? <Ionicons name="chevron-forward" size={18} color={colors.textMuted} /> : null}
    </View>
  );

  if (!onPress) return content;
  return (
    <Pressable
      style={({ pressed }) => pressed && styles.pressed}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      {content}
    </Pressable>
  );
}

const styles = createThemedStyles(() => ({
  safeArea: { flex: 1, backgroundColor: colors.background },
  scrollContent: { paddingBottom: 20 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 50,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  headerButton: {
    width: 40,
    height: 40,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitleWrap: { flex: 1 },
  gridTitle: { fontSize: 17, fontWeight: '700', color: colors.text },
  gridSubtitle: { fontSize: 12, color: colors.textMuted },
  tabs: {
    flexDirection: 'row',
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  tab: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
  },
  tabActive: { backgroundColor: colors.primarySoft, borderWidth: 1, borderColor: colors.primary },
  tabText: { fontSize: 12.5, fontWeight: '600', color: colors.textMuted },
  tabTextActive: { color: colors.primaryText },
  gridContent: { paddingBottom: 24 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 3 },
  gridItem: {
    width: `${(100 - 6) / 3}%`,
    aspectRatio: 1,
    borderRadius: 6,
    overflow: 'hidden',
    backgroundColor: colors.surfaceRaised,
  },
  gridImage: { width: '100%', height: '100%' },
  hero: {
    alignItems: 'center',
    paddingTop: 12,
    paddingBottom: 16,
    gap: 6,
  },
  heroAvatar: {
    borderWidth: 0,
    backgroundColor: colors.surfaceRaised,
  },
  heroName: {
    fontSize: 26,
    fontWeight: '800',
    color: colors.text,
    textAlign: 'center',
    letterSpacing: -0.5,
    marginTop: 2,
  },
  heroStatus: { fontSize: 15, color: colors.textMuted, textAlign: 'center' },
  heroOnline: { color: colors.success, fontWeight: '700' },
  heroEmail: { fontSize: 13, color: colors.textMuted, textAlign: 'center' },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-around',
    paddingBottom: 18,
  },
  quickAction: {
    alignItems: 'center',
    gap: 8,
    width: 76,
  },
  quickActionIcon: {
    width: 58,
    height: 58,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickActionLabel: { fontSize: 13, fontWeight: '600', color: colors.text },
  sectionDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.border,
  },
  mediaHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
  },
  mediaTitle: { fontSize: 17, fontWeight: '700', color: colors.textMuted },
  mediaCountWrap: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  mediaCount: { fontSize: 19, fontWeight: '700', color: colors.textMuted },
  mediaPreviewLoading: { paddingBottom: 18 },
  mediaStrip: {
    flexDirection: 'row',
    gap: 4,
    paddingBottom: 16,
  },
  thumb: {
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: colors.surfaceRaised,
  },
  thumbImage: { width: '100%', height: '100%' },
  thumbVideoOverlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 38,
    paddingHorizontal: 8,
    paddingBottom: 6,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(0,0,0,0.42)',
  },
  thumbPlayBadge: {
    width: 20,
    height: 20,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  noMediaText: {
    fontSize: 13,
    color: colors.textMuted,
    paddingBottom: 18,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    paddingVertical: 14,
  },
  infoIcon: { width: 24, textAlign: 'center' },
  infoText: { flex: 1, gap: 3 },
  infoLabel: { fontSize: 15.5, fontWeight: '700', color: colors.text },
  infoValue: { fontSize: 13.5, color: colors.textMuted },
  infoDanger: { color: colors.danger },
  centerState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    paddingVertical: 60,
    paddingHorizontal: 24,
  },
  emptyText: { fontSize: 14, color: colors.textMuted, textAlign: 'center' },
  retryButton: {
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderRadius: radius.pill,
    backgroundColor: colors.primarySoft,
  },
  retryText: { fontSize: 13, fontWeight: '700', color: colors.primaryText },
  pressed: { opacity: 0.65 },
  disabled: { opacity: 0.4 },
}));
