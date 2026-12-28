import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentRef } from 'react';
import {
  ActivityIndicator,
  Animated,
  PanResponder,
  Platform,
  Pressable,
  Text,
  Vibration,
  View,
} from 'react-native';
import type { GestureResponderEvent, StyleProp, TextStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { VideoView, useVideoPlayer } from 'expo-video';
import { parseMessageContent } from '../lib/messageContent';
import { formatMessageTime } from '../lib/format';
import { openExternalUrl, splitLinks } from '../lib/links';
import { getCachedMediaUri, getExistingCachedMediaUri } from '../lib/mediaCache';
import { colors, radius, createThemedStyles } from '../lib/theme';
import { useTheme } from '../lib/ThemeContext';
import type { Message, MessageStatus, UIMessage } from '../lib/types';
import { ReactionPills } from './ReactionBar';

export type MediaSize = { width: number; height: number };

export interface MessageAnchor {
  x: number;
  y: number;
}

export interface MessageBubbleProps {
  message: UIMessage;
  isOwn: boolean;
  currentUserId: string | null;
  mediaSize: MediaSize;
  repliedMessage: Message | null;
  replyAuthorName: string;
  highlighted: boolean;
  /** Hide blue read ticks when the current user turned blue ticks off. */
  showBlueTicks?: boolean;
  /** Message is pinned for the current user. */
  isPinned?: boolean;
  /** Message is starred for the current user. */
  isStarred?: boolean;
  /** Auto-translated text shown below the original message. */
  translatedText?: string | null;
  /** Target language label shown next to the translated text. */
  translatedLanguage?: string | null;
  /** Short date (e.g. "28 Dec") shown next to the time for older messages. */
  shortDate?: string | null;
  onTap: (message: UIMessage, anchor?: MessageAnchor) => void;
  /** Opens the message info / actions sheet from the three-dot button. */
  onMorePress?: (message: UIMessage, anchor?: MessageAnchor) => void;
  onReply: (message: UIMessage) => void;
  onLongPress: (message: UIMessage, anchor?: MessageAnchor) => void;
  onReactionPress: (message: UIMessage, emoji: string) => void;
  onQuotePress: (messageId: string) => void;
  onOpenImage: (localUri: string) => void;
}

function replyPreview(message: Pick<Message, 'content' | 'media_type'>): string {
  const parsed = parseMessageContent(message.content);
  if (parsed.isDeleted) return 'Deleted message';
  const text = parsed.text.trim();
  if (text) return text;
  if (message.media_type === 'video') return '🎬 Video';
  if (message.media_type === 'image') return '🖼️ Photo';
  return 'Message';
}

function LinkifiedText({
  text,
  style,
  linkStyle,
}: {
  text: string;
  style?: StyleProp<TextStyle>;
  linkStyle?: StyleProp<TextStyle>;
}) {
  const segments = useMemo(() => splitLinks(text), [text]);

  return (
    <Text style={style}>
      {segments.map((segment, index) =>
        segment.type === 'link' && segment.href ? (
          <Text
            key={`${index}-${segment.href}`}
            style={linkStyle}
            onPress={() => void openExternalUrl(segment.href as string)}
            accessibilityRole="link"
          >
            {segment.text}
          </Text>
        ) : (
          <Text key={index}>{segment.text}</Text>
        ),
      )}
    </Text>
  );
}

function isLocalUri(uri: string): boolean {
  return (
    uri.startsWith('file://') ||
    uri.startsWith('content://') ||
    uri.startsWith('ph://') ||
    uri.startsWith('assets-library://') ||
    uri.startsWith('blob:') ||
    uri.startsWith('data:')
  );
}

/**
 * WhatsApp-style delivery ticks rendered on outgoing messages:
 * sent = single gray ✓, delivered = double gray ✓✓, read = double blue ✓✓.
 */
export function MessageTicks({
  status,
  showBlueTicks = true,
}: {
  status: MessageStatus | undefined;
  showBlueTicks?: boolean;
}) {
  const effective: MessageStatus = status ?? 'sent';
  const isRead = effective === 'read' && showBlueTicks;
  const label = isRead ? 'Read' : effective === 'delivered' || effective === 'read' ? 'Delivered' : 'Sent';

  return (
    <Ionicons
      name={effective === 'sent' ? 'checkmark' : 'checkmark-done'}
      size={16}
      color={isRead ? '#34B7F1' : colors.textMuted}
      style={styles.ticks}
      accessibilityLabel={label}
    />
  );
}

export function MessageBubble({
  message,
  isOwn,
  currentUserId,
  mediaSize,
  repliedMessage,
  replyAuthorName,
  highlighted,
  showBlueTicks = true,
  isPinned = false,
  isStarred = false,
  translatedText = null,
  translatedLanguage = null,
  shortDate = null,
  onTap,
  onMorePress,
  onReply,
  onLongPress,
  onReactionPress,
  onQuotePress,
  onOpenImage,
}: MessageBubbleProps) {
  useTheme();
  const isSending = message.localState === 'sending';
  const parsed = parseMessageContent(message.content);
  const snapshot = parsed.replyPreview;
  const isDeleted = parsed.isDeleted;
  const hasMedia = !isDeleted && message.media_url != null;
  const caption = isDeleted ? '' : parsed.text.trim();
  const hasReply = !isDeleted && Boolean(parsed.replyToMessageId || parsed.replyPreview);
  const canSwipeReply = !message.localState && !isDeleted;
  const isEdited = Boolean(message.is_edited) && !isDeleted;
  const visibleReactions = isDeleted ? {} : message.reactions ?? {};
  const hasReactions = Object.values(visibleReactions).some(
    (users) => Array.isArray(users) && users.length > 0,
  );

  const swipeX = useRef(new Animated.Value(0)).current;
  const swipeFired = useRef(false);
  const bubbleRef = useRef<ComponentRef<typeof View>>(null);
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_evt, gesture) =>
          canSwipeReply && gesture.dx > 12 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.5,
        onPanResponderMove: (_evt, gesture) => {
          const dx = Math.max(0, Math.min(gesture.dx, 96));
          swipeX.setValue(dx);
          if (dx >= 60 && !swipeFired.current) {
            swipeFired.current = true;
            if (Platform.OS !== 'web') Vibration.vibrate(8);
          }
          if (dx < 60) swipeFired.current = false;
        },
        onPanResponderRelease: (_evt, gesture) => {
          if (gesture.dx >= 60 && canSwipeReply) {
            onReply(message);
          }
          Animated.spring(swipeX, { toValue: 0, useNativeDriver: false, speed: 28, bounciness: 4 }).start();
          swipeFired.current = false;
        },
        onPanResponderTerminate: () => {
          Animated.spring(swipeX, { toValue: 0, useNativeDriver: false, speed: 28, bounciness: 4 }).start();
          swipeFired.current = false;
        },
      }),
    [canSwipeReply, message, onReply, swipeX],
  );

  function handleLongPress(event: GestureResponderEvent) {
    const { pageX, pageY } = event.nativeEvent;
    const fallback =
      Number.isFinite(pageX) && Number.isFinite(pageY) ? { x: pageX, y: pageY } : undefined;
    onLongPress(message, fallback);
    // Refine the anchor to the top edge of the bubble so the reaction bar sits above it.
    bubbleRef.current?.measureInWindow((x, y, width) => {
      if (Number.isFinite(y)) {
        onLongPress(message, { x: x + width / 2, y });
      }
    });
  }

  function handleTap() {
    bubbleRef.current?.measureInWindow((x, y, width) => {
      const anchor = Number.isFinite(y) ? { x: x + width / 2, y } : undefined;
      onTap(message, anchor);
    });
  }

  function handleMorePress(event: GestureResponderEvent) {
    event.stopPropagation();
    const { pageX, pageY } = event.nativeEvent;
    const anchor =
      Number.isFinite(pageX) && Number.isFinite(pageY) ? { x: pageX, y: pageY } : undefined;
    (onMorePress ?? onTap)(message, anchor);
  }

  const isVideo = hasMedia && message.media_type === 'video';
  const bubbleStyle = [
    styles.bubble,
    isOwn ? styles.bubbleOwn : styles.bubblePeer,
    hasMedia && styles.bubbleWithMedia,
    highlighted && styles.bubbleHighlighted,
  ];

  const bubbleContent = (
    <>
            {hasReply ? (
              <Pressable
                onPress={(event) => {
                  event.stopPropagation();
                  if (parsed.replyToMessageId) onQuotePress(parsed.replyToMessageId);
                }}
                style={[
                  styles.replyQuote,
                  isOwn ? styles.replyQuoteOwn : styles.replyQuotePeer,
                  hasMedia && styles.replyQuoteWithMedia,
                ]}
              >
                <Text
                  style={[styles.replyQuoteAuthor, isOwn && styles.replyQuoteTextOwn]}
                  numberOfLines={1}
                >
                  {repliedMessage ? replyAuthorName : snapshot?.senderName || replyAuthorName}
                </Text>
                <Text
                  style={[styles.replyQuoteText, isOwn && styles.replyQuoteTextOwn]}
                  numberOfLines={2}
                >
                  {repliedMessage
                    ? replyPreview(repliedMessage)
                    : snapshot?.textSnippet || 'Replying to a message'}
                </Text>
              </Pressable>
            ) : null}

            {isDeleted ? (
              <Text style={[styles.bubbleText, styles.deletedText, isOwn && styles.deletedTextOwn]}>
                {isOwn ? '🚫 You deleted this message' : '🚫 This message was deleted'}
              </Text>
            ) : null}

            {hasMedia && message.media_url && message.media_type === 'image' ? (
              <CachedImageBubble
                url={message.media_url}
                size={mediaSize}
                onOpenImage={onOpenImage}
              />
            ) : null}

            {hasMedia && message.media_url && message.media_type === 'video' ? (
              <VideoBubble url={message.media_url} size={mediaSize} />
            ) : null}

            <Pressable
              onPress={(event) => {
                event.stopPropagation();
                handleTap();
              }}
              onLongPress={handleLongPress}
              delayLongPress={320}
              style={styles.tapDetails}
              accessibilityRole="button"
              accessibilityLabel="Message info and actions"
            >
              {caption.length > 0 ? (
                <LinkifiedText
                  text={parsed.text}
                  style={[
                    styles.bubbleText,
                    isOwn && styles.bubbleTextOwn,
                    hasMedia && styles.bubbleCaption,
                  ]}
                  linkStyle={styles.linkText}
                />
              ) : null}

              {translatedText && !isDeleted ? (
                <View style={[styles.translatedBlock, hasMedia && styles.translatedBlockWithMedia]}>
                  <View style={styles.translatedHeader}>
                    <Ionicons name="language-outline" size={12} color={colors.primaryText} />
                    <Text style={styles.translatedLabel}>
                      {`Translated${translatedLanguage ? ` · ${translatedLanguage}` : ''}`}
                    </Text>
                  </View>
                  <Text style={[styles.translatedText, isOwn && styles.bubbleTextOwn]}>
                    {translatedText}
                  </Text>
                </View>
              ) : null}

              <View style={[styles.bubbleMeta, hasMedia && styles.bubbleMetaWithMedia]}>
                {isPinned ? (
                  <Ionicons name="pin" size={12} color={colors.warning} accessibilityLabel="Pinned" />
                ) : null}
                {isStarred ? (
                  <Ionicons name="star" size={12} color={colors.warning} accessibilityLabel="Starred" />
                ) : null}
                {isEdited ? (
                  <Text style={[styles.editedLabel, isOwn && styles.bubbleTimeOwn]}>Edited</Text>
                ) : null}
                <Text
                  style={[styles.bubbleTime, isOwn && styles.bubbleTimeOwn]}
                  maxFontSizeMultiplier={1.1}
                >
                  {shortDate ? `${shortDate} · ` : ''}
                  {formatMessageTime(message.created_at)}
                </Text>
                {isOwn && !isSending ? (
                  <MessageTicks status={message.status} showBlueTicks={showBlueTicks} />
                ) : null}
                {isSending ? (
                  <ActivityIndicator
                    size="small"
                    color={isOwn ? 'rgba(255,255,255,0.9)' : colors.primaryText}
                    style={styles.sendingSpinner}
                  />
                ) : null}
              </View>
            </Pressable>
    </>
  );

  return (
    <View style={styles.bubbleSwipeWrap}>
      {canSwipeReply ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.swipeReplyIcon,
            isOwn ? styles.swipeReplyIconOwn : null,
            {
              opacity: swipeX.interpolate({ inputRange: [0, 50], outputRange: [0, 1], extrapolate: 'clamp' }),
              transform: [{ scale: swipeX.interpolate({ inputRange: [0, 60], outputRange: [0.7, 1], extrapolate: 'clamp' }) }],
            },
          ]}
        >
          <Ionicons name="arrow-redo" size={22} color={colors.primaryText} />
        </Animated.View>
      ) : null}
      <Animated.View
        {...panResponder.panHandlers}
        style={[
          styles.bubbleRow,
          isOwn ? styles.bubbleRowOwn : styles.bubbleRowPeer,
          { transform: [{ translateX: swipeX }] },
        ]}
      >
        <View style={styles.bubbleWrap}>
          {isVideo ? (
            <View ref={bubbleRef} style={bubbleStyle}>{bubbleContent}</View>
          ) : (
            <Pressable
              ref={bubbleRef}
              onPress={handleTap}
              onLongPress={handleLongPress}
              delayLongPress={320}
              style={bubbleStyle}
              accessibilityRole="button"
              accessibilityHint="Tap for message info, pin, star, copy and translate; long press for quick reactions"
            >
              {bubbleContent}
            </Pressable>
          )}

          {hasReactions ? (
            <View style={[styles.reactionRow, isOwn ? styles.reactionRowOwn : styles.reactionRowPeer]}>
              <ReactionPills
                reactions={visibleReactions}
                currentUserId={currentUserId}
                onPress={(emoji) => onReactionPress(message, emoji)}
              />
            </View>
          ) : null}

          <Pressable
            onPress={handleMorePress}
            style={({ pressed }) => [styles.moreButton, pressed && styles.moreButtonPressed]}
            accessibilityRole="button"
            accessibilityLabel="Message info and more options"
            hitSlop={6}
          >
            <Ionicons name="ellipsis-vertical" size={15} color="#FFFFFF" />
          </Pressable>
        </View>
      </Animated.View>
    </View>
  );
}

function CachedImageBubble({
  url,
  size,
  onOpenImage,
}: {
  url: string;
  size: MediaSize;
  onOpenImage: (localUri: string) => void;
}) {
  const local = isLocalUri(url);
  const [cachedUri, setCachedUri] = useState<string | null>(() =>
    local ? url : getExistingCachedMediaUri(url),
  );
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (local) {
      setCachedUri(url);
      return;
    }
    if (cachedUri) return;

    let cancelled = false;
    setFailed(false);

    getCachedMediaUri(url, { kind: 'image' })
      .then((uri) => {
        if (!cancelled) setCachedUri(uri);
      })
      .catch((error) => {
        console.warn('[chat] Image cache/download failed:', error);
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
    };
  }, [url, local, cachedUri, attempt]);

  if (!cachedUri) {
    return (
      <View style={[styles.imageBubble, size, styles.imagePlaceholder]}>
        {failed ? (
          <Pressable
            style={styles.imageRetry}
            onPress={() => setAttempt((value) => value + 1)}
            accessibilityRole="button"
            accessibilityLabel="Retry image download"
          >
            <Ionicons name="refresh" size={20} color={colors.primary} />
            <Text style={styles.imageRetryText}>Tap to retry</Text>
          </Pressable>
        ) : (
          <ActivityIndicator color={colors.primary} />
        )}
      </View>
    );
  }

  return (
    <View style={[styles.imageBubble, size]}>
      <Pressable
        onPress={(event) => {
          event.stopPropagation();
          onOpenImage(cachedUri);
        }}
        style={styles.imageTapTarget}
        accessibilityRole="imagebutton"
        accessibilityLabel="Open photo full screen with zoom"
      >
        <Image
          source={{ uri: cachedUri }}
          style={styles.imageBubbleImage}
          contentFit="cover"
          transition={150}
        />
      </Pressable>
    </View>
  );
}

function VideoBubble({ url, size }: { url: string; size: MediaSize }) {
  const local = isLocalUri(url);
  const initialSource = useMemo(
    () => (local ? url : getExistingCachedMediaUri(url) ?? url),
    [url, local],
  );
  const [cached, setCached] = useState(() => local || getExistingCachedMediaUri(url) != null);
  const [playing, setPlaying] = useState(false);
  const cachingRef = useRef(false);
  const viewRef = useRef<VideoView>(null);

  const player = useVideoPlayer(initialSource, (videoPlayer) => {
    videoPlayer.loop = false;
  });

  const cacheInBackground = useCallback(() => {
    if (local || cached || cachingRef.current) return;
    cachingRef.current = true;
    void getCachedMediaUri(url, { kind: 'video' })
      .then((cachedUri) => {
        if (cachedUri && cachedUri !== url) setCached(true);
      })
      .catch((error) => {
        console.warn('[chat] Background video cache failed:', error);
      })
      .finally(() => {
        cachingRef.current = false;
      });
  }, [url, local, cached]);

  // Stream from the remote URL immediately; cache it once playback starts so
  // replays and the next visit read from the local file (within the cache cap).
  useEffect(() => {
    const playingSub = player.addListener('playingChange', ({ isPlaying }) => {
      setPlaying(isPlaying);
      if (isPlaying) cacheInBackground();
    });
    const endedSub = player.addListener('playToEnd', () => setPlaying(false));
    return () => {
      playingSub.remove();
      endedSub.remove();
    };
  }, [player, cacheInBackground]);

  return (
    <View style={[styles.videoBubble, size]}>
      <VideoView
        ref={viewRef}
        player={player}
        style={styles.videoView}
        contentFit="contain"
        nativeControls
        // TextureView supports the transforms used by an inverted FlatList on Android.
        surfaceType="textureView"
        fullscreenOptions={{ enable: true }}
        onFullscreenExit={() => setPlaying(player.playing)}
      />
      {!playing ? (
        <Pressable
          onPress={() => {
            setPlaying(true);
            player.play();
            void viewRef.current?.enterFullscreen().catch((error) => {
              console.warn('[chat] Video fullscreen failed:', error);
            });
          }}
          style={styles.videoPlayButton}
          accessibilityRole="button"
          accessibilityLabel="Play video"
          hitSlop={8}
        >
          <Ionicons name="play" size={30} color="#FFFFFF" />
        </Pressable>
      ) : null}
      {cached ? (
        <View style={styles.videoCachedBadge} pointerEvents="none">
          <Ionicons name="cloud-done-outline" size={12} color={colors.textOnPrimary} />
          <Text style={styles.videoCachedText}>Cached</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = createThemedStyles(() => ({
  bubbleSwipeWrap: { position: 'relative', width: '100%' },
  swipeReplyIcon: { position: 'absolute', left: 12, top: 0, bottom: 0, justifyContent: 'center' },
  swipeReplyIconOwn: { left: 12 },
  bubbleRow: {
    flexDirection: 'row',
    marginVertical: 2,
  },
  bubbleRowOwn: {
    justifyContent: 'flex-end',
  },
  bubbleRowPeer: {
    justifyContent: 'flex-start',
  },
  bubbleWrap: {
    position: 'relative',
    maxWidth: '82%',
  },
  bubble: {
    borderRadius: radius.lg,
    paddingHorizontal: 12,
    paddingRight: 28,
    paddingVertical: 8,
  },
  tapDetails: {
    width: '100%',
  },
  bubbleWithMedia: {
    paddingHorizontal: 0,
    paddingRight: 0,
    paddingVertical: 0,
    borderRadius: radius.md,
    backgroundColor: 'transparent',
    borderWidth: 0,
  },
  moreButton: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 24,
    height: 24,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(0, 0, 0, 0.42)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 3,
  },
  moreButtonPressed: { opacity: 0.65 },
  bubbleOwn: {
    backgroundColor: colors.ownBubble,
    borderBottomRightRadius: 6,
  },
  bubblePeer: {
    backgroundColor: colors.peerBubble,
    borderBottomLeftRadius: 6,
  },
  bubbleText: {
    fontSize: 15,
    lineHeight: 21,
    color: colors.text,
    maxFontSizeMultiplier: 1.15,
  },
  bubbleTextOwn: {
    color: colors.textOnPrimary,
  },
  linkText: {
    color: colors.link,
    textDecorationLine: 'underline',
    fontWeight: '600',
  },
  deletedText: {
    fontStyle: 'italic',
    color: colors.textMuted,
  },
  deletedTextOwn: {
    color: 'rgba(255, 255, 255, 0.78)',
  },
  bubbleCaption: {
    marginTop: 6,
    marginHorizontal: 8,
    textShadowColor: 'rgba(0, 0, 0, 0.45)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  translatedBlock: {
    marginTop: 8,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255, 255, 255, 0.16)',
    gap: 3,
  },
  translatedBlockWithMedia: {
    marginHorizontal: 8,
  },
  translatedHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  translatedLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.primaryText,
  },
  translatedText: {
    fontSize: 14,
    lineHeight: 20,
    maxFontSizeMultiplier: 1.15,
    color: colors.text,
    textShadowColor: 'rgba(0, 0, 0, 0.4)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  replyQuote: {
    borderRadius: radius.sm,
    borderLeftWidth: 3,
    paddingHorizontal: 8,
    paddingRight: 26,
    paddingVertical: 6,
    marginBottom: 6,
    maxWidth: '100%',
  },
  replyQuoteWithMedia: {
    marginHorizontal: 4,
    marginTop: 4,
    marginBottom: 2,
  },
  replyQuoteOwn: {
    backgroundColor: 'rgba(0, 0, 0, 0.22)',
    borderLeftColor: colors.link,
  },
  replyQuotePeer: {
    backgroundColor: colors.surfaceRaised,
    borderLeftColor: colors.primaryText,
  },
  replyQuoteAuthor: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.primaryText,
    marginBottom: 2,
  },
  replyQuoteText: {
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  replyQuoteTextOwn: {
    color: 'rgba(255, 255, 255, 0.92)',
  },
  bubbleMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 4,
    marginTop: 4,
  },
  bubbleMetaWithMedia: {
    marginTop: 4,
    marginBottom: 2,
    marginHorizontal: 8,
  },
  bubbleTime: {
    fontSize: 11,
    color: colors.textMuted,
  },
  bubbleTimeOwn: {
    color: 'rgba(255,255,255,0.75)',
  },
  editedLabel: {
    fontSize: 10.5,
    fontStyle: 'italic',
    color: colors.textMuted,
    marginRight: 1,
  },
  ticks: {
    marginLeft: -1,
  },
  sendingSpinner: {
    transform: [{ scale: 0.7 }],
  },
  reactionRow: {
    flexDirection: 'row',
    marginTop: -8,
    paddingHorizontal: 4,
    zIndex: 2,
  },
  reactionRowOwn: {
    justifyContent: 'flex-end',
  },
  reactionRowPeer: {
    justifyContent: 'flex-start',
  },
  bubbleHighlighted: { borderWidth: 2, borderColor: colors.link },
  imageBubble: {
    borderRadius: radius.md,
    overflow: 'hidden',
    backgroundColor: 'transparent',
  },
  imagePlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  imageBubbleImage: {
    width: '100%',
    height: '100%',
  },
  imageRetry: {
    alignItems: 'center',
    gap: 6,
  },
  imageRetryText: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.primaryText,
    textShadowColor: 'rgba(0, 0, 0, 0.6)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  imageTapTarget: {
    width: '100%',
    height: '100%',
  },
  videoBubble: {
    borderRadius: radius.md,
    overflow: 'hidden',
    backgroundColor: 'transparent',
  },
  videoView: {
    width: '100%',
    height: '100%',
  },
  videoPlayButton: {
    position: 'absolute',
    alignSelf: 'center',
    top: '50%',
    marginTop: -27,
    width: 54,
    height: 54,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoCachedBadge: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(0, 0, 0, 0.72)',
  },
  videoCachedText: {
    fontSize: 10,
    fontWeight: '600',
    color: colors.textOnPrimary,
  },
}));
