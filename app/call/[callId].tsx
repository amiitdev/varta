import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  PermissionsAndroid,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useKeepAwake } from 'expo-keep-awake';
import {
  Room,
  RoomEvent,
  Track,
  type LocalTrackPublication,
  type LocalVideoTrack,
  type RemoteParticipant,
  type RemoteTrack,
  type RemoteVideoTrack,
} from 'livekit-client';

import { Avatar } from '../../components/Avatar';
import { CallVideoView } from '../../components/CallVideoView';
import { useCall } from '../../lib/CallContext';
import {
  CALL_RING_TIMEOUT_MS,
  callStatusMessage,
  fetchCall,
  fetchCallToken,
  formatCallDuration,
  transitionCall,
  type CallRow,
  type CallStatus,
} from '../../lib/calls';
import { profileDisplayName } from '../../lib/format';
import { visibleAvatarUri } from '../../lib/privacy';
import { withProfileSource } from '../../lib/profiles';
import {
  setCallSpeakerEnabled,
  startCallAudio,
  stopCallAudio,
  supportsNativeAudioRouting,
} from '../../lib/livekitAudio';
import { supabase } from '../../lib/supabase';
import { colors, radius, createThemedStyles } from '../../lib/theme';
import { showToast } from '../../lib/toast';
import type { Profile } from '../../lib/types';
import { useTheme } from '../../lib/ThemeContext';

const FINAL_STATUSES: CallStatus[] = ['declined', 'declined_busy', 'cancelled', 'ended', 'missed'];

async function ensureCallPermissions(needsCamera: boolean): Promise<void> {
  if (Platform.OS !== 'android') return;
  const permissions: any[] = [PermissionsAndroid.PERMISSIONS.RECORD_AUDIO];
  if (needsCamera) permissions.push(PermissionsAndroid.PERMISSIONS.CAMERA);

  const results = await PermissionsAndroid.requestMultiple(permissions);
  const denied = Object.entries(results).filter(
    ([, value]) => value !== PermissionsAndroid.RESULTS.GRANTED,
  );
  if (denied.length > 0) {
    throw new Error(
      needsCamera
        ? 'Microphone and camera permissions are required for video calls. Enable them in system settings and try again.'
        : 'Microphone permission is required for voice calls. Enable it in system settings and try again.',
    );
  }
}

export default function CallScreen() {
  useTheme();
  useKeepAwake();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ callId?: string | string[] }>();
  const rawCallId = params.callId;
  const callId = Array.isArray(rawCallId) ? rawCallId[0] : rawCallId;
  const { setActiveCallId } = useCall();

  const [meId, setMeId] = useState<string | null>(null);
  const [call, setCall] = useState<CallRow | null>(null);
  const [peer, setPeer] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [endingMessage, setEndingMessage] = useState<string | null>(null);

  const [connected, setConnected] = useState(false);
  const [remoteConnected, setRemoteConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [micEnabled, setMicEnabled] = useState(true);
  const [camEnabled, setCamEnabled] = useState(false);
  const [speakerEnabled, setSpeakerEnabled] = useState(false);
  const [localVideo, setLocalVideo] = useState<LocalVideoTrack | null>(null);
  const [remoteVideo, setRemoteVideo] = useState<RemoteVideoTrack | null>(null);
  const [now, setNow] = useState(Date.now());

  const mountedRef = useRef(true);
  const callRef = useRef<CallRow | null>(null);
  const callStatusRef = useRef<CallStatus | null>(null);
  const myIdRef = useRef<string | null>(null);
  const isCallerRef = useRef(false);
  const roomRef = useRef<Room | null>(null);
  const leavingRef = useRef(false);
  const hasConnectedRef = useRef(false);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const webAudioElementsRef = useRef<any[]>([]);
  const mountedCleanupRef = useRef(false);

  const navigateBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)');
  }, [router]);

  const detachWebAudio = useCallback(() => {
    for (const element of webAudioElementsRef.current) {
      try {
        element.remove?.();
      } catch {
        // ignore
      }
    }
    webAudioElementsRef.current = [];
  }, []);

  const cleanupRoom = useCallback(() => {
    const room = roomRef.current;
    roomRef.current = null;
    if (room) {
      try {
        (room as any).removeAllListeners?.();
      } catch {
        // ignore
      }
      try {
        void room.disconnect();
      } catch {
        // ignore
      }
    }
    detachWebAudio();
    if (mountedRef.current) {
      setLocalVideo(null);
      setRemoteVideo(null);
      setConnected(false);
      setRemoteConnected(false);
      setReconnecting(false);
    }
  }, [detachWebAudio]);

  const finishAndLeave = useCallback(
    (message: string, persist?: CallStatus) => {
      if (leavingRef.current) return;
      leavingRef.current = true;

      const id = callRef.current?.id;
      if (persist && id) {
        void transitionCall(id, persist).catch((updateError) => {
          console.warn('[call] Could not persist final status:', updateError);
        });
      }

      cleanupRoom();
      void stopCallAudio();
      if (mountedRef.current) setEndingMessage(message);

      if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = setTimeout(navigateBack, 1200);
    },
    [cleanupRoom, navigateBack],
  );

  const finishAndLeaveRef = useRef(finishAndLeave);
  finishAndLeaveRef.current = finishAndLeave;

  const failWithError = useCallback(
    (message: string, persist?: CallStatus) => {
      if (leavingRef.current) return;
      leavingRef.current = true;

      const id = callRef.current?.id;
      if (persist && id) {
        void transitionCall(id, persist).catch((updateError) => {
          console.warn('[call] Could not persist failed status:', updateError);
        });
      }

      cleanupRoom();
      void stopCallAudio();
      if (mountedRef.current) {
        setEndingMessage(null);
        setError(message);
        setLoading(false);
      }
    },
    [cleanupRoom],
  );

  const hangUp = useCallback(() => {
    if (leavingRef.current) return;
    const status = callStatusRef.current;
    if (status === 'ringing') {
      finishAndLeave(
        isCallerRef.current ? 'Call cancelled' : 'Call declined',
        isCallerRef.current ? 'cancelled' : 'declined',
      );
    } else if (status === 'accepted') {
      finishAndLeave('Call ended', 'ended');
    } else {
      navigateBack();
    }
  }, [finishAndLeave, navigateBack]);

  const hangUpRef = useRef(hangUp);
  hangUpRef.current = hangUp;

  // Register this screen as the active call and clean up on unmount.
  useEffect(() => {
    mountedRef.current = true;
    mountedCleanupRef.current = false;
    setActiveCallId(callId ?? null);

    return () => {
      mountedCleanupRef.current = true;
      mountedRef.current = false;
      setActiveCallId(null);
      if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);

      const currentCall = callRef.current;
      const status = callStatusRef.current;
      const alreadyLeaving = leavingRef.current;
      leavingRef.current = true;

      cleanupRoom();
      void stopCallAudio();

      // If the screen was dismissed without using a call button (hardware
      // navigation, web history, etc.), still release the call.
      if (
        !alreadyLeaving &&
        currentCall &&
        (status === 'ringing' || status === 'accepted')
      ) {
        const persist: CallStatus =
          status === 'ringing'
            ? isCallerRef.current
              ? 'cancelled'
              : 'declined'
            : 'ended';
        void transitionCall(currentCall.id, persist).catch(() => {});
      }
    };
  }, [callId, cleanupRoom, setActiveCallId]);

  // Realtime updates for this call row (accepted / declined / ended / missed).
  const handleRemoteUpdate = useCallback(
    (updated: CallRow) => {
      const previous = callRef.current;
      callRef.current = updated;
      callStatusRef.current = updated.status;

      if (mountedRef.current) {
        setCall(updated);
        if (updated.callee_id === myIdRef.current || updated.caller_id === myIdRef.current) {
          isCallerRef.current = updated.caller_id === myIdRef.current;
        }
      }

      if (previous?.status === updated.status) return;
      if (updated.status === 'accepted' || updated.status === 'ringing') return;

      if (FINAL_STATUSES.includes(updated.status) && !leavingRef.current) {
        const caller = updated.caller_id === myIdRef.current;
        finishAndLeaveRef.current(callStatusMessage(updated.status, caller));
      }
    },
    [],
  );
  const handleRemoteUpdateRef = useRef(handleRemoteUpdate);
  handleRemoteUpdateRef.current = handleRemoteUpdate;

  // Load call + peer, then subscribe to live call updates.
  useEffect(() => {
    if (!callId) {
      setError('Missing call information.');
      setLoading(false);
      return;
    }

    let active = true;

    (async () => {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        const userId = session?.user.id;
        if (!userId) throw new Error('You are not signed in.');
        if (!active) return;

        myIdRef.current = userId;
        setMeId(userId);

        const row = await fetchCall(callId);
        if (!active) return;
        if (!row) throw new Error('This call was not found or you do not have access to it.');

        callRef.current = row;
        callStatusRef.current = row.status;
        isCallerRef.current = row.caller_id === userId;
        setCall(row);

        if (row.status !== 'ringing' && row.status !== 'accepted') {
          setError(callStatusMessage(row.status, isCallerRef.current));
          return;
        }

        const peerId = row.caller_id === userId ? row.callee_id : row.caller_id;
        const { data: profile } = await withProfileSource((table) =>
          supabase.from(table).select('*').eq('id', peerId).maybeSingle(),
        );
        if (!active) return;
        setPeer((profile as Profile | null) ?? null);
      } catch (unexpected) {
        if (!active) return;
        setError(
          unexpected instanceof Error ? unexpected.message : 'Could not load this call.',
        );
      } finally {
        if (active) setLoading(false);
      }
    })();

    const channel = supabase
      .channel(`call-row:${callId}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'calls', filter: `id=eq.${callId}` },
        (payload) => {
          if (!active) return;
          handleRemoteUpdateRef.current(payload.new as CallRow);
        },
      )
      .subscribe();

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [callId]);

  const isCaller = meId != null && call != null && call.caller_id === meId;
  const canJoin =
    call != null &&
    meId != null &&
    ((isCaller && (call.status === 'ringing' || call.status === 'accepted')) ||
      (!isCaller && call.status === 'accepted'));
  const joinKey = canJoin && call ? `${call.id}:${call.kind}` : null;

  // Connect to the LiveKit room once the signed-in participant is allowed in.
  useEffect(() => {
    if (!joinKey || !call) return;

    let cancelled = false;
    let createdRoom: Room | null = null;
    const needsVideo = call.kind === 'video';

    (async () => {
      try {
        await ensureCallPermissions(needsVideo);
        if (cancelled || leavingRef.current) return;

        await startCallAudio(call.kind);
        if (cancelled || leavingRef.current) return;

        const tokenData = await fetchCallToken(call.id);
        if (cancelled || leavingRef.current) return;

        const room = new Room({
          adaptiveStream: { pixelDensity: 'screen' },
          dynacast: true,
        });
        createdRoom = room;
        roomRef.current = room;
        hasConnectedRef.current = false;

        room.on(RoomEvent.Connected, () => {
          if (roomRef.current !== room) return;
          hasConnectedRef.current = true;
          setConnected(true);
          setReconnecting(false);
          setRemoteConnected(room.remoteParticipants.size > 0);
        });

        room.on(RoomEvent.Reconnecting, () => {
          if (roomRef.current !== room) return;
          setReconnecting(true);
        });

        room.on(RoomEvent.Reconnected, () => {
          if (roomRef.current !== room) return;
          setReconnecting(false);
          setConnected(true);
          setRemoteConnected(room.remoteParticipants.size > 0);
        });

        room.on(RoomEvent.Disconnected, () => {
          if (roomRef.current !== room) return;
          setConnected(false);
          if (!leavingRef.current && hasConnectedRef.current && callStatusRef.current === 'accepted') {
            finishAndLeaveRef.current('Call ended');
          }
        });

        room.on(RoomEvent.ParticipantConnected, (participant: RemoteParticipant) => {
          if (roomRef.current !== room) return;
          if (participant.identity !== room.localParticipant.identity) {
            setRemoteConnected(true);
          }
        });

        room.on(RoomEvent.ParticipantDisconnected, (participant: RemoteParticipant) => {
          if (roomRef.current !== room) return;
          if (participant.identity === room.localParticipant.identity) return;
          setRemoteConnected(room.remoteParticipants.size > 0);
          if (!leavingRef.current && callStatusRef.current === 'accepted') {
            finishAndLeaveRef.current('Call ended');
          }
        });

        room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _publication, participant: RemoteParticipant) => {
          if (roomRef.current !== room) return;
          if (participant.identity === room.localParticipant.identity) return;

          if (track.kind === Track.Kind.Video && track.source === Track.Source.Camera) {
            setRemoteVideo(track as RemoteVideoTrack);
          } else if (track.kind === Track.Kind.Audio && Platform.OS === 'web') {
            const element = (track as any).attach?.();
            if (element) {
              element.style.display = 'none';
              (globalThis as any).document?.body?.appendChild?.(element);
              webAudioElementsRef.current.push(element);
              const playResult = element.play?.();
              if (playResult && typeof playResult.catch === 'function') playResult.catch(() => {});
            }
          }
        });

        room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
          if (roomRef.current !== room) return;
          if (track.kind === Track.Kind.Video) {
            setRemoteVideo((current) => (current?.sid === track.sid ? null : current));
          } else if (track.kind === Track.Kind.Audio && Platform.OS === 'web') {
            try {
              (track as any).detach?.();
            } catch {
              // ignore
            }
          }
        });

        room.on(RoomEvent.LocalTrackPublished, (publication: LocalTrackPublication) => {
          if (roomRef.current !== room) return;
          if (publication.source === Track.Source.Camera && publication.track) {
            setLocalVideo(publication.track as LocalVideoTrack);
            setCamEnabled(true);
          }
        });

        room.on(RoomEvent.LocalTrackUnpublished, (publication: LocalTrackPublication) => {
          if (roomRef.current !== room) return;
          if (publication.source === Track.Source.Camera) {
            setLocalVideo(null);
            setCamEnabled(false);
          }
        });

        await room.connect(tokenData.url, tokenData.token, { autoSubscribe: true });
        if (cancelled || leavingRef.current) {
          if (roomRef.current === room) cleanupRoom();
          return;
        }

        setConnected(true);
        setReconnecting(false);
        setRemoteConnected(room.remoteParticipants.size > 0);
        if (Platform.OS !== 'web') {
          await setCallSpeakerEnabled(call.kind === 'video');
        }

        await room.localParticipant.setMicrophoneEnabled(true);
        if (cancelled) return;
        setMicEnabled(true);
        setSpeakerEnabled(call.kind === 'video');

        if (needsVideo) {
          try {
            await room.localParticipant.setCameraEnabled(true);
            if (!cancelled) setCamEnabled(true);
          } catch (cameraError) {
            console.warn('[call] Camera unavailable, continuing with voice:', cameraError);
            if (!cancelled) {
              setCamEnabled(false);
              setLocalVideo(null);
              showToast('Camera unavailable — continuing with voice only.', 'info', 'Video off');
            }
          }
          const cameraPublication = room.localParticipant.getTrackPublication(Track.Source.Camera);
          if (!cancelled && cameraPublication?.track) {
            setLocalVideo(cameraPublication.track as LocalVideoTrack);
            setCamEnabled(true);
          }
        }
      } catch (unexpected) {
        if (cancelled) return;
        const message =
          unexpected instanceof Error ? unexpected.message : 'Could not start this call.';

        if (/This call is (ended|declined|cancelled|missed)/i.test(message)) {
          finishAndLeaveRef.current('Call ended');
          return;
        }

        const status = callStatusRef.current;
        const persist: CallStatus =
          status === 'ringing' ? (isCallerRef.current ? 'cancelled' : 'declined') : 'ended';
        failWithError(message, persist);
      }
    })();

    return () => {
      cancelled = true;
      if (createdRoom && roomRef.current === createdRoom) cleanupRoom();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joinKey]);

  // Mark a ringing outgoing call as missed after the ring timeout.
  useEffect(() => {
    if (!call || !isCaller || call.status !== 'ringing') return;
    const createdMs = Date.parse(call.created_at);
    const elapsed = Number.isNaN(createdMs) ? 0 : Math.max(0, Date.now() - createdMs);
    const remaining = Math.max(0, CALL_RING_TIMEOUT_MS - elapsed);

    const timer = setTimeout(() => {
      if (leavingRef.current || callStatusRef.current !== 'ringing') return;
      finishAndLeaveRef.current('No answer', 'missed');
    }, remaining);
    return () => clearTimeout(timer);
  }, [call, isCaller]);

  // Live duration ticker while the call is answered.
  useEffect(() => {
    if (call?.status !== 'accepted' || endingMessage) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [call?.status, endingMessage]);

  // Android hardware back ends the call instead of silently leaving it.
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (leavingRef.current) {
        navigateBack();
      } else {
        hangUpRef.current();
      }
      return true;
    });
    return () => subscription.remove();
  }, [navigateBack]);

  async function handleToggleMic() {
    const room = roomRef.current;
    if (!room || leavingRef.current) return;
    const next = !micEnabled;
    setMicEnabled(next);
    try {
      await room.localParticipant.setMicrophoneEnabled(next);
    } catch (micError) {
      setMicEnabled(!next);
      showToast(
        micError instanceof Error ? micError.message : 'Could not change microphone state.',
        'error',
        'Microphone',
      );
    }
  }

  async function handleToggleCamera() {
    const room = roomRef.current;
    if (!room || leavingRef.current) return;
    const next = !camEnabled;
    setCamEnabled(next);
    try {
      await room.localParticipant.setCameraEnabled(next);
      if (!next) setLocalVideo(null);
    } catch (cameraError) {
      setCamEnabled(!next);
      showToast(
        cameraError instanceof Error ? cameraError.message : 'Could not change camera state.',
        'error',
        'Camera',
      );
    }
  }

  async function handleToggleSpeaker() {
    const next = !speakerEnabled;
    setSpeakerEnabled(next);
    await setCallSpeakerEnabled(next);
  }

  /* ------------------------------- Screens ------------------------------- */

  if (endingMessage) {
    return (
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <View style={styles.centerState}>
          <View style={styles.endStateIcon}>
            <Ionicons name="call" size={34} color={colors.danger} style={styles.endIconRotated} />
          </View>
          <Text style={styles.endStateTitle}>{endingMessage}</Text>
          <Text style={styles.endStateSub}>Returning to chat…</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (error) {
    return (
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <View style={styles.centerState}>
          <View style={styles.errorIcon}>
            <Ionicons name="alert-circle-outline" size={38} color={colors.danger} />
          </View>
          <Text style={styles.endStateTitle}>Call unavailable</Text>
          <Text style={styles.errorMessage}>{error}</Text>
          <Pressable
            style={({ pressed }) => [styles.primaryButton, pressed && styles.buttonPressed]}
            onPress={navigateBack}
            accessibilityRole="button"
            accessibilityLabel="Go back"
          >
            <Text style={styles.primaryButtonText}>Go back</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  if (loading || !call) {
    return (
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <View style={styles.centerState}>
          <View style={styles.loadingAvatar}>
            <Avatar name="?" uri={null} size={96} />
          </View>
          <ActivityIndicator size="large" color={colors.primaryText} style={styles.loadingSpinner} />
          <Text style={styles.endStateSub}>Starting secure call…</Text>
        </View>
      </SafeAreaView>
    );
  }

  const isVideo = call.kind === 'video';
  const peerName = peer ? profileDisplayName(peer) : 'Unknown user';
  const showRemoteVideo = isVideo && remoteVideo != null;
  const inCall = connected && remoteConnected && call.status === 'accepted';
  const answeredMs = call.answered_at ? Date.parse(call.answered_at) : NaN;
  const elapsedSeconds = Number.isFinite(answeredMs)
    ? Math.max(0, Math.floor((now - answeredMs) / 1000))
    : 0;

  let statusText: string;
  if (reconnecting) {
    statusText = 'Reconnecting…';
  } else if (inCall) {
    statusText = formatCallDuration(elapsedSeconds);
  } else if (call.status === 'ringing') {
    statusText = 'Ringing…';
  } else if (isCaller) {
    statusText = connected ? 'Ringing…' : 'Calling…';
  } else {
    statusText = connected ? 'Waiting for caller…' : 'Connecting…';
  }

  const controlsDisabled = !connected || reconnecting || leavingRef.current;

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <View style={styles.stage}>
        {showRemoteVideo ? (
          <View style={StyleSheet.absoluteFill}>
            <CallVideoView track={remoteVideo} style={styles.remoteVideo} />
          </View>
        ) : (
          <View style={styles.audioStage} pointerEvents="none">
            <View style={styles.glowTop} />
            <View style={styles.glowBottom} />
            <View style={styles.avatarHalo}>
              <View style={styles.avatarRing}>
                <Avatar name={peerName} uri={peer ? visibleAvatarUri(null, peer) : null} size={124} />
              </View>
            </View>
            <Text style={styles.peerName} numberOfLines={2}>
              {peerName}
            </Text>
            <View style={styles.statusPill}>
              {!connected ? (
                <ActivityIndicator size="small" color={colors.primaryText} style={styles.statusSpinner} />
              ) : null}
              <Text style={styles.statusText}>{statusText}</Text>
            </View>
            {isVideo ? (
              <Text style={styles.voiceOnlyHint}>
                {camEnabled ? 'Starting camera…' : 'Camera is off'}
              </Text>
            ) : (
              <Text style={styles.voiceOnlyHint}>Voice call</Text>
            )}
          </View>
        )}

        {/* Top bar over the video / audio stage */}
        <View
          style={[
            styles.topBar,
            { paddingTop: insets.top + 8 },
            showRemoteVideo && styles.topBarOverVideo,
          ]}
        >
          <View style={styles.topPerson}>
            <View style={styles.topAvatar}>
              <Avatar name={peerName} uri={peer ? visibleAvatarUri(null, peer) : null} size={38} />
            </View>
            <View style={styles.topText}>
              <Text style={styles.topName} numberOfLines={1}>
                {peerName}
              </Text>
              <Text style={styles.topStatus} numberOfLines={1}>
                {statusText}
              </Text>
            </View>
          </View>
          <View style={styles.secureBadge}>
            <Ionicons name="lock-closed" size={11} color={colors.primaryText} />
            <Text style={styles.secureBadgeText}>Secure</Text>
          </View>
        </View>

        {/* Local camera preview (video calls) */}
        {isVideo && localVideo ? (
          <View style={[styles.localPip, { top: insets.top + 74 }]}>
            <CallVideoView track={localVideo} style={styles.localPipVideo} mirror />
          </View>
        ) : null}

        {reconnecting ? (
          <View style={styles.reconnectBanner}>
            <ActivityIndicator size="small" color={colors.text} />
            <Text style={styles.reconnectText}>Reconnecting…</Text>
          </View>
        ) : null}

        {/* Bottom controls */}
        <View style={[styles.controlsWrap, { paddingBottom: Math.max(insets.bottom, 18) }]}>
          <View style={styles.controlsBar}>
            {supportsNativeAudioRouting ? (
              <ControlButton
                icon={speakerEnabled ? 'volume-high' : 'volume-medium'}
                label="Speaker"
                active={speakerEnabled}
                disabled={controlsDisabled}
                onPress={() => void handleToggleSpeaker()}
                accessibilityLabel={speakerEnabled ? 'Turn speaker off' : 'Turn speaker on'}
              />
            ) : null}

            <ControlButton
              icon={micEnabled ? 'mic' : 'mic-off'}
              label={micEnabled ? 'Mute' : 'Unmute'}
              active={!micEnabled}
              disabled={controlsDisabled}
              onPress={() => void handleToggleMic()}
              accessibilityLabel={micEnabled ? 'Mute microphone' : 'Unmute microphone'}
            />

            {isVideo ? (
              <ControlButton
                icon={camEnabled ? 'videocam' : 'videocam-off'}
                label="Camera"
                active={!camEnabled}
                disabled={controlsDisabled}
                onPress={() => void handleToggleCamera()}
                accessibilityLabel={camEnabled ? 'Turn camera off' : 'Turn camera on'}
              />
            ) : null}

            <Pressable
              style={({ pressed }) => [
                styles.endButtonWrap,
                pressed && styles.buttonPressed,
              ]}
              onPress={() => hangUpRef.current()}
              accessibilityRole="button"
              accessibilityLabel="End call"
            >
              <View style={styles.endButton}>
                <Ionicons
                  name="call"
                  size={28}
                  color="#FFFFFF"
                  style={styles.endIconRotated}
                />
              </View>
              <Text style={styles.endLabel}>End</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </SafeAreaView>
  );
}

interface ControlButtonProps {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  active: boolean;
  disabled: boolean;
  onPress: () => void;
  accessibilityLabel: string;
}

function ControlButton({
  icon,
  label,
  active,
  disabled,
  onPress,
  accessibilityLabel,
}: ControlButtonProps) {
  return (
    <Pressable
      style={({ pressed }) => [styles.controlItem, pressed && styles.buttonPressed]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
    >
      <View
        style={[
          styles.controlButton,
          active && styles.controlButtonActive,
          disabled && styles.controlButtonDisabled,
        ]}
      >
        <Ionicons name={icon} size={24} color={active ? '#111113' : '#FFFFFF'} />
      </View>
      <Text style={styles.controlLabel}>{label}</Text>
    </Pressable>
  );
}

const styles = createThemedStyles(() => ({
  safe: {
    flex: 1,
    backgroundColor: '#000000',
  },
  stage: {
    flex: 1,
    backgroundColor: '#000000',
    overflow: 'hidden',
  },
  remoteVideo: {
    flex: 1,
    width: '100%',
    height: '100%',
  },
  audioStage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    overflow: 'hidden',
  },
  glowTop: {
    position: 'absolute',
    top: -150,
    alignSelf: 'center',
    width: 460,
    height: 460,
    borderRadius: 230,
    backgroundColor: '#064E3B',
    opacity: 0.6,
  },
  glowBottom: {
    position: 'absolute',
    bottom: -230,
    right: -160,
    width: 430,
    height: 430,
    borderRadius: 215,
    backgroundColor: '#0E8A5F',
    opacity: 0.2,
  },
  avatarHalo: {
    padding: 14,
    borderRadius: 999,
    backgroundColor: 'rgba(110, 231, 183, 0.05)',
    borderWidth: 1,
    borderColor: 'rgba(110, 231, 183, 0.10)',
    marginBottom: 22,
  },
  avatarRing: {
    padding: 5,
    borderRadius: 999,
    borderWidth: 1.5,
    borderColor: 'rgba(110, 231, 183, 0.4)',
    backgroundColor: colors.surface,
  },
  peerName: {
    fontSize: 30,
    lineHeight: 36,
    fontWeight: '800',
    letterSpacing: -0.5,
    color: colors.text,
    textAlign: 'center',
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 14,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.10)',
  },
  statusSpinner: {
    marginRight: 2,
  },
  statusText: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.primaryText,
    fontVariant: ['tabular-nums'],
  },
  voiceOnlyHint: {
    marginTop: 12,
    fontSize: 13,
    color: colors.textMuted,
  },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 16,
    paddingBottom: 16,
  },
  topBarOverVideo: {
    backgroundColor: 'rgba(0,0,0,0.42)',
  },
  topPerson: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  topAvatar: {
    padding: 2,
    borderRadius: 999,
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.22)',
    backgroundColor: colors.surface,
  },
  topText: {
    flex: 1,
  },
  topName: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.text,
  },
  topStatus: {
    marginTop: 1,
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.primaryText,
    fontVariant: ['tabular-nums'],
  },
  secureBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(0,0,0,0.45)',
    borderWidth: 1,
    borderColor: 'rgba(110, 231, 183, 0.25)',
  },
  secureBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.primaryText,
  },
  localPip: {
    position: 'absolute',
    right: 14,
    width: 108,
    height: 152,
    borderRadius: 18,
    overflow: 'hidden',
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.22)',
    shadowColor: '#000000',
    shadowOpacity: 0.5,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 10,
    zIndex: 10,
  },
  localPipVideo: {
    flex: 1,
    width: '100%',
    height: '100%',
  },
  reconnectBanner: {
    position: 'absolute',
    top: '46%',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(0,0,0,0.72)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  reconnectText: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.text,
  },
  controlsWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 12,
    alignItems: 'center',
  },
  controlsBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 9,
    borderRadius: 34,
    backgroundColor: 'rgba(15,15,17,0.82)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.10)',
  },
  controlItem: {
    width: 60,
    alignItems: 'center',
    gap: 6,
  },
  controlButton: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.13)',
  },
  controlButtonActive: {
    backgroundColor: '#FFFFFF',
  },
  controlButtonDisabled: {
    opacity: 0.45,
  },
  controlLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: 'rgba(255,255,255,0.84)',
  },
  endButtonWrap: {
    width: 60,
    alignItems: 'center',
    gap: 6,
  },
  endButton: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#E5484D',
    shadowColor: '#E5484D',
    shadowOpacity: 0.4,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  endLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#FCA5A5',
  },
  endIconRotated: {
    transform: [{ rotate: '135deg' }],
  },
  buttonPressed: {
    opacity: 0.78,
    transform: [{ scale: 0.96 }],
  },
  centerState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    gap: 12,
  },
  loadingAvatar: {
    opacity: 0.5,
    borderRadius: 999,
  },
  loadingSpinner: {
    marginTop: 10,
  },
  endStateIcon: {
    width: 84,
    height: 84,
    borderRadius: 42,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.24)',
    marginBottom: 6,
  },
  endStateTitle: {
    fontSize: 22,
    fontWeight: '800',
    color: colors.text,
    textAlign: 'center',
    letterSpacing: -0.3,
  },
  endStateSub: {
    fontSize: 14,
    color: colors.textMuted,
    textAlign: 'center',
  },
  errorIcon: {
    width: 88,
    height: 88,
    borderRadius: 44,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.24)',
    marginBottom: 4,
  },
  errorMessage: {
    fontSize: 14,
    lineHeight: 21,
    color: colors.textMuted,
    textAlign: 'center',
    maxWidth: 340,
  },
  primaryButton: {
    marginTop: 8,
    paddingHorizontal: 24,
    paddingVertical: 13,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  primaryButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.textOnPrimary,
  },
}));
