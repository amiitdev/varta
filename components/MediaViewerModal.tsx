import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { VideoView, useVideoPlayer } from 'expo-video';
import {
  GestureDetector,
  GestureHandlerRootView,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useTapGesture,
} from 'react-native-gesture-handler';

import { formatMessageInfoTime } from '../lib/format';
import { getCachedMediaUri, getExistingCachedMediaUri } from '../lib/mediaCache';
import { createThemedStyles, radius } from '../lib/theme';
import { useModalSafeArea } from '../lib/useModalSafeArea';
import type { SharedMediaItem } from '../lib/sharedMedia';
import { isOwnSharedMedia, sharedMediaDisplayUri } from '../lib/sharedMedia';

interface MediaViewerModalProps {
  visible: boolean;
  items: SharedMediaItem[];
  index: number;
  me: string | null;
  peerName: string;
  onIndexChange: (nextIndex: number) => void;
  onClose: () => void;
}

const MIN_SCALE = 1;
const MAX_SCALE = 5;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Pinch / double-tap zoomable image, matching the chat's photo lightbox. */
function ZoomableImage({ uri }: { uri: string }) {
  const scale = useRef(new Animated.Value(1)).current;
  const translateX = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(0)).current;
  const scaleRef = useRef(1);
  const txRef = useRef(0);
  const tyRef = useRef(0);
  const startScaleRef = useRef(1);
  const startTxRef = useRef(0);
  const startTyRef = useRef(0);
  const [zoomed, setZoomed] = useState(false);

  const resetZoom = useCallback(() => {
    Animated.parallel([
      Animated.timing(scale, { toValue: 1, duration: 180, useNativeDriver: true }),
      Animated.timing(translateX, { toValue: 0, duration: 180, useNativeDriver: true }),
      Animated.timing(translateY, { toValue: 0, duration: 180, useNativeDriver: true }),
    ]).start();
    scaleRef.current = 1;
    txRef.current = 0;
    tyRef.current = 0;
    setZoomed(false);
  }, [scale, translateX, translateY]);

  const setScale = useCallback(
    (next: number, animate = false) => {
      const clamped = clamp(next, MIN_SCALE, MAX_SCALE);
      scaleRef.current = clamped;
      setZoomed(clamped > 1.05);
      if (animate) {
        Animated.spring(scale, { toValue: clamped, useNativeDriver: true, speed: 20, bounciness: 0 }).start();
      } else {
        scale.setValue(clamped);
      }
      if (clamped <= 1.05) {
        txRef.current = 0;
        tyRef.current = 0;
        translateX.setValue(0);
        translateY.setValue(0);
      }
    },
    [scale, translateX, translateY],
  );

  const pinch = usePinchGesture({
    disableReanimated: true,
    onBegin: () => { startScaleRef.current = scaleRef.current; },
    onUpdate: (event) => setScale(startScaleRef.current * event.scale),
    onFinalize: () => { if (scaleRef.current < 1.05) resetZoom(); },
  });

  const pan = usePanGesture({
    disableReanimated: true,
    minDistance: 6,
    enabled: zoomed,
    onBegin: () => { startTxRef.current = txRef.current; startTyRef.current = tyRef.current; },
    onUpdate: (event) => {
      const limitX = 220 * (scaleRef.current - 1);
      const limitY = 360 * (scaleRef.current - 1);
      txRef.current = clamp(startTxRef.current + event.translationX, -limitX, limitX);
      tyRef.current = clamp(startTyRef.current + event.translationY, -limitY, limitY);
    },
  });

  const doubleTap = useTapGesture({
    disableReanimated: true,
    numberOfTaps: 2,
    maxDelay: 300,
    onActivate: () => {
      if (scaleRef.current > 1.05) resetZoom();
      else setScale(2.5, true);
    },
  });

  const gestures = useSimultaneousGestures(pinch, pan, doubleTap);

  return (
    <GestureDetector gesture={gestures}>
      <Animated.View
        style={[
          styles.imageWrap,
          { transform: [{ translateX }, { translateY }, { scale }] },
        ]}
      >
        <Image source={{ uri }} style={styles.image} contentFit="contain" transition={100} />
      </Animated.View>
    </GestureDetector>
  );
}

/** Native video player with fullscreen + PiP, using the on-device cache. */
function VideoPlayer({ uri }: { uri: string }) {
  // Stream immediately from the cached file (when present) or the remote URL,
  // then cache in the background for offline replays without restarting playback.
  const source = useMemo(() => {
    const local = uri.startsWith('file://') || uri.startsWith('content://');
    return local ? uri : (getExistingCachedMediaUri(uri) ?? uri);
  }, [uri]);
  const player = useVideoPlayer(source, (videoPlayer) => {
    videoPlayer.loop = false;
  });

  useEffect(() => {
    if (source !== uri) {
      void getCachedMediaUri(uri, { kind: 'video' }).catch(() => {});
    }
  }, [uri, source]);

  useEffect(() => {
    try {
      player.play();
    } catch {
      // Let the user press play via native controls.
    }
  }, [player]);

  return (
    <VideoView
      player={player}
      style={styles.video}
      contentFit="contain"
      nativeControls
      surfaceType="textureView"
      fullscreenOptions={{ enable: true }}
    />
  );
}

/** Full-screen gallery viewer for media shared in a chat (images and videos). */
export function MediaViewerModal({
  visible,
  items,
  index,
  me,
  peerName,
  onIndexChange,
  onClose,
}: MediaViewerModalProps) {
  const safeArea = useModalSafeArea();
  const item = items[index] ?? null;
  const hasPrev = index > 0;
  const hasNext = index >= 0 && index < items.length - 1;
  const displayUri = item ? sharedMediaDisplayUri(item) : null;
  const senderName = item
    ? isOwnSharedMedia(item, me)
      ? 'You'
      : peerName
    : '';

  return (
    <Modal
      visible={visible && item != null && displayUri != null}
      transparent={false}
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <GestureHandlerRootView style={styles.root}>
        <View style={styles.backdrop}>
          <View
            style={[styles.topBar, { paddingTop: safeArea.top + 10 }]}
            pointerEvents="box-none"
          >
            <Pressable
              style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Close media viewer"
              hitSlop={8}
            >
              <Ionicons name="arrow-back" size={22} color="#FFFFFF" />
            </Pressable>
            <View style={styles.topText}>
              <Text style={styles.sender} numberOfLines={1} maxFontSizeMultiplier={1.1}>
                {senderName}
              </Text>
              <Text style={styles.date} numberOfLines={1} maxFontSizeMultiplier={1.1}>
                {item ? formatMessageInfoTime(item.createdAt) : ''}
              </Text>
            </View>
            <View style={styles.counter}>
              <Text style={styles.counterText} maxFontSizeMultiplier={1}>
                {index + 1} / {items.length}
              </Text>
            </View>
          </View>

          <View style={styles.body}>
            {item && displayUri ? (
              item.mediaType === 'video' ? (
                <VideoPlayer key={item.id} uri={displayUri} />
              ) : (
                <ZoomableImage key={item.id} uri={displayUri} />
              )
            ) : null}
          </View>

          {items.length > 1 ? (
            <View
              style={[styles.navBar, { paddingBottom: safeArea.bottom + 18 }]}
              pointerEvents="box-none"
            >
              <Pressable
                style={({ pressed }) => [styles.navButton, !hasPrev && styles.navDisabled, pressed && styles.pressed]}
                onPress={() => hasPrev && onIndexChange(index - 1)}
                disabled={!hasPrev}
                accessibilityRole="button"
                accessibilityLabel="Previous media"
              >
                <Ionicons name="chevron-back" size={24} color="#FFFFFF" />
              </Pressable>
              <Pressable
                style={({ pressed }) => [styles.navButton, !hasNext && styles.navDisabled, pressed && styles.pressed]}
                onPress={() => hasNext && onIndexChange(index + 1)}
                disabled={!hasNext}
                accessibilityRole="button"
                accessibilityLabel="Next media"
              >
                <Ionicons name="chevron-forward" size={24} color="#FFFFFF" />
              </Pressable>
            </View>
          ) : null}
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = createThemedStyles(() => ({
  root: { flex: 1 },
  backdrop: { flex: 1, backgroundColor: '#000000' },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingBottom: 12,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  topText: { flex: 1, gap: 2 },
  sender: { fontSize: 14, fontWeight: '700', color: '#FFFFFF' },
  date: { fontSize: 11.5, color: 'rgba(255,255,255,0.72)' },
  counter: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  counterText: { fontSize: 12, fontWeight: '700', color: '#FFFFFF' },
  iconButton: {
    width: 40,
    height: 40,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.7 },
  body: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  imageWrap: { width: '100%', flex: 1, alignItems: 'center', justifyContent: 'center' },
  image: { width: '100%', height: '100%' },
  video: { width: '100%', height: '100%' },
  navBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 2,
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
  },
  navButton: {
    width: 46,
    height: 46,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(255,255,255,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  navDisabled: { opacity: 0.3 },
}));
