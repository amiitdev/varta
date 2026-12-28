import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Modal,
  Platform,
  Pressable,
  Text,
  Vibration,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';

import { Avatar } from '../components/Avatar';
import { ProfilePhotoModal } from '../components/ProfilePhotoModal';
import { showAlert } from './alert';
import {
  CALL_RING_TIMEOUT_MS,
  createCall,
  type CallKind,
  type CallRow,
  transitionCall,
} from './calls';
import { profileDisplayName } from './format';
import { visibleAvatarUri } from './privacy';
import { withProfileSource } from './profiles';
import { triggerLightHaptic } from './haptics';
import { isCallingAvailable } from './livekitAudio';
import { supabase } from './supabase';
import { colors, radius, createThemedStyles } from './theme';
import { useModalSafeArea } from './useModalSafeArea';
import type { Profile } from './types';
import { useTheme } from './ThemeContext';

interface CallContextValue {
  incomingCall: CallRow | null;
  /** Create a ringing call and navigate to the call screen. */
  startOutgoingCall: (calleeId: string, kind: CallKind) => Promise<CallRow>;
  acceptIncomingCall: () => Promise<void>;
  declineIncomingCall: () => Promise<void>;
  /** Registered by the call screen so new invites are auto-declined as busy. */
  setActiveCallId: (callId: string | null) => void;
}

const CallContext = createContext<CallContextValue | null>(null);

export function useCall(): CallContextValue {
  const value = useContext(CallContext);
  if (!value) throw new Error('useCall must be used inside CallProvider');
  return value;
}

export function CallProvider({ children }: { children: ReactNode }) {
  useTheme();
  const router = useRouter();
  const [me, setMe] = useState<string | null>(null);
  const [incomingCall, setIncomingCall] = useState<CallRow | null>(null);
  const [callerProfile, setCallerProfile] = useState<Profile | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const incomingRef = useRef<CallRow | null>(null);
  const activeCallIdRef = useRef<string | null>(null);
  const actionBusyRef = useRef(false);

  const updateIncoming = useCallback((call: CallRow | null) => {
    incomingRef.current = call;
    setIncomingCall(call);
  }, []);

  const setActiveCallId = useCallback((callId: string | null) => {
    activeCallIdRef.current = callId;
  }, []);

  // Track the signed-in user so the inbox subscription follows auth changes.
  useEffect(() => {
    let mounted = true;
    void supabase.auth.getSession().then(({ data }) => {
      if (mounted) setMe(data.session?.user.id ?? null);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!mounted) return;
      setMe(session?.user.id ?? null);
      if (!session) updateIncoming(null);
    });
    return () => {
      mounted = false;
      listener.subscription.unsubscribe();
    };
  }, [updateIncoming]);

  // Global incoming-call inbox for the callee.
  useEffect(() => {
    if (!me) {
      updateIncoming(null);
      return;
    }

    let active = true;
    const channel = supabase
      .channel(`calls-inbox:${me}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'calls', filter: `callee_id=eq.${me}` },
        (payload) => {
          if (!active) return;
          const call = payload.new as CallRow;
          if (call.status !== 'ringing' || call.caller_id === me) return;

          // Busy: another call is active or already ringing.
          if (activeCallIdRef.current || (incomingRef.current && incomingRef.current.id !== call.id)) {
            void transitionCall(call.id, 'declined_busy').catch(() => {});
            return;
          }
          updateIncoming(call);
        },
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'calls', filter: `callee_id=eq.${me}` },
        (payload) => {
          if (!active) return;
          const updated = payload.new as CallRow;
          const current = incomingRef.current;
          if (!current || current.id !== updated.id) return;
          if (updated.status !== 'ringing') updateIncoming(null);
        },
      )
      .subscribe();

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [me, updateIncoming]);

  // Load the caller's profile for the incoming-call card.
  useEffect(() => {
    if (!incomingCall) {
      setCallerProfile(null);
      return;
    }
    let cancelled = false;
    void withProfileSource((table) =>
      supabase.from(table).select('*').eq('id', incomingCall.caller_id).maybeSingle(),
    ).then(({ data }) => {
        if (cancelled) return;
        setCallerProfile(
          (data as Profile | null) ?? {
            id: incomingCall.caller_id,
            email: '',
            display_name: 'Unknown caller',
            avatar_url: null,
            created_at: incomingCall.created_at,
            updated_at: incomingCall.created_at,
          },
        );
      });
    return () => {
      cancelled = true;
    };
  }, [incomingCall]);

  // Mark the call missed if nobody answers before the ring timeout.
  useEffect(() => {
    if (!incomingCall) return;
    const call = incomingCall;
    const createdMs = Date.parse(call.created_at);
    const elapsed = Number.isNaN(createdMs) ? 0 : Math.max(0, Date.now() - createdMs);
    const remaining = Math.max(0, CALL_RING_TIMEOUT_MS - elapsed);

    const timer = setTimeout(() => {
      if (incomingRef.current?.id !== call.id) return;
      updateIncoming(null);
      void transitionCall(call.id, 'missed').catch(() => {});
    }, remaining);
    return () => clearTimeout(timer);
  }, [incomingCall, updateIncoming]);

  const startOutgoingCall = useCallback(
    async (calleeId: string, kind: CallKind): Promise<CallRow> => {
      if (!isCallingAvailable()) {
        throw new Error('Calling needs the standalone APK or a development build; LiveKit native WebRTC is not available in Expo Go.');
      }
      if (actionBusyRef.current) throw new Error('Please wait a moment and try again.');
      if (activeCallIdRef.current) throw new Error('You are already in a call.');
      if (incomingRef.current) throw new Error('Answer or decline the incoming call first.');

      actionBusyRef.current = true;
      try {
        const call = await createCall(calleeId, kind);
        triggerLightHaptic();
        router.push({ pathname: '/call/[callId]', params: { callId: call.id } });
        return call;
      } finally {
        actionBusyRef.current = false;
      }
    },
    [router],
  );

  const acceptIncomingCall = useCallback(async () => {
    const call = incomingRef.current;
    if (!call || actionBusyRef.current) return;

    actionBusyRef.current = true;
    setActionBusy(true);
    triggerLightHaptic();
    try {
      await transitionCall(call.id, 'accepted');
      updateIncoming(null);
      router.push({ pathname: '/call/[callId]', params: { callId: call.id } });
    } catch (error) {
      updateIncoming(null);
      showAlert(
        'Could not answer',
        error instanceof Error ? error.message : 'This call is no longer available.',
      );
    } finally {
      actionBusyRef.current = false;
      setActionBusy(false);
    }
  }, [router, updateIncoming]);

  const declineIncomingCall = useCallback(async () => {
    const call = incomingRef.current;
    if (!call || actionBusyRef.current) return;

    actionBusyRef.current = true;
    setActionBusy(true);
    triggerLightHaptic();
    updateIncoming(null);
    try {
      await transitionCall(call.id, 'declined');
    } catch (error) {
      console.warn('[calls] Could not decline call:', error);
    } finally {
      actionBusyRef.current = false;
      setActionBusy(false);
    }
  }, [updateIncoming]);

  const value = useMemo<CallContextValue>(
    () => ({
      incomingCall,
      startOutgoingCall,
      acceptIncomingCall,
      declineIncomingCall,
      setActiveCallId,
    }),
    [incomingCall, startOutgoingCall, acceptIncomingCall, declineIncomingCall, setActiveCallId],
  );

  return (
    <CallContext.Provider value={value}>
      {children}
      <IncomingCallModal
        call={incomingCall}
        caller={callerProfile}
        busy={actionBusy}
        onAccept={() => void acceptIncomingCall()}
        onDecline={() => void declineIncomingCall()}
      />
    </CallContext.Provider>
  );
}

interface IncomingCallModalProps {
  call: CallRow | null;
  caller: Profile | null;
  busy: boolean;
  onAccept: () => void;
  onDecline: () => void;
}

function IncomingCallModal({ call, caller, busy, onAccept, onDecline }: IncomingCallModalProps) {
  const pulse = useRef(new Animated.Value(0)).current;
  const [showPhoto, setShowPhoto] = useState(false);
  const safeArea = useModalSafeArea();
  const callId = call?.id ?? null;
  const name = profileDisplayName(caller);
  const isVideo = call?.kind === 'video';
  const callerAvatar = caller ? visibleAvatarUri(null, caller) : null;

  // Pulsing glow around the avatar.
  useEffect(() => {
    if (!callId) {
      pulse.stopAnimation();
      return;
    }
    pulse.setValue(0);
    const loop = Animated.loop(
      Animated.timing(pulse, {
        toValue: 1,
        duration: 1800,
        easing: Easing.out(Easing.ease),
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [callId, pulse]);

  // Ring with periodic vibration while the invite is on screen.
  useEffect(() => {
    if (!callId || Platform.OS === 'web') return;
    const buzz = () => {
      try {
        Vibration.vibrate(650);
      } catch {
        // Vibration is best-effort.
      }
    };
    buzz();
    const interval = setInterval(buzz, 1900);
    return () => {
      clearInterval(interval);
      try {
        Vibration.cancel();
      } catch {
        // ignore
      }
    };
  }, [callId]);

  const pulseScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1.5] });
  const pulseOpacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.38, 0] });

  return (
    <>
    <Modal
      visible={call != null}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onDecline}
    >
      <View style={[styles.overlay, { paddingTop: safeArea.top + 24, paddingBottom: safeArea.bottom + 46 }]}>
        <View pointerEvents="none" style={styles.glowTop} />
        <View pointerEvents="none" style={styles.glowBottom} />

        <View style={styles.topBar}>
          <View style={styles.incomingBadge}>
            <Ionicons
              name={isVideo ? 'videocam' : 'call'}
              size={14}
              color={colors.primaryText}
            />
            <Text style={styles.incomingBadgeText}>
              Incoming {isVideo ? 'video' : 'voice'} call
            </Text>
          </View>
          <Text style={styles.appName}>Varta</Text>
        </View>

        <View style={styles.identity}>
          <View style={styles.avatarWrap}>
            <Animated.View
              style={[
                styles.pulseRing,
                { opacity: pulseOpacity, transform: [{ scale: pulseScale }] },
              ]}
            />
            <View style={styles.avatarRing}>
              <Avatar
                name={name}
                uri={callerAvatar}
                size={116}
                onPress={() => setShowPhoto(true)}
              />
            </View>
          </View>
          <Text style={styles.callerName} numberOfLines={2}>
            {name}
          </Text>
          <Text style={styles.callerSub} numberOfLines={1}>
            {isVideo ? 'Video call' : 'Voice call'}
          </Text>
        </View>

        <View style={styles.actions}>
          <View style={styles.actionItem}>
            <Pressable
              style={({ pressed }) => [
                styles.actionButton,
                styles.declineButton,
                pressed && styles.buttonPressed,
                busy && styles.buttonDisabled,
              ]}
              onPress={onDecline}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel="Decline call"
            >
              <Ionicons
                name="call"
                size={30}
                color="#FFFFFF"
                style={styles.declineIcon}
              />
            </Pressable>
            <Text style={styles.actionLabel}>Decline</Text>
          </View>

          <View style={styles.actionItem}>
            <Pressable
              style={({ pressed }) => [
                styles.actionButton,
                styles.acceptButton,
                pressed && styles.buttonPressed,
                busy && styles.buttonDisabled,
              ]}
              onPress={onAccept}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel="Accept call"
            >
              {busy ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <Ionicons
                  name={isVideo ? 'videocam' : 'call'}
                  size={30}
                  color="#FFFFFF"
                />
              )}
            </Pressable>
            <Text style={styles.actionLabel}>Accept</Text>
          </View>
        </View>
      </View>
    </Modal>
    <ProfilePhotoModal
      visible={showPhoto && call != null}
      profile={caller}
      avatarUri={callerAvatar}
      onClose={() => setShowPhoto(false)}
    />
    </>
  );
}

const styles = createThemedStyles(() => ({
  overlay: {
    flex: 1,
    backgroundColor: '#000000',
    paddingHorizontal: 28,
    paddingTop: 24,
    paddingBottom: 46,
    justifyContent: 'space-between',
    overflow: 'hidden',
  },
  glowTop: {
    position: 'absolute',
    top: -180,
    left: '50%',
    marginLeft: -210,
    width: 420,
    height: 420,
    borderRadius: 210,
    backgroundColor: '#064E3B',
    opacity: 0.55,
  },
  glowBottom: {
    position: 'absolute',
    bottom: -220,
    right: -160,
    width: 420,
    height: 420,
    borderRadius: 210,
    backgroundColor: '#0E8A5F',
    opacity: 0.14,
  },
  topBar: {
    alignItems: 'center',
    gap: 10,
    marginTop: 18,
  },
  incomingBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(110, 231, 183, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(110, 231, 183, 0.24)',
  },
  incomingBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.primaryText,
    letterSpacing: 0.3,
  },
  appName: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.textMuted,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  identity: {
    alignItems: 'center',
    gap: 12,
  },
  avatarWrap: {
    width: 180,
    height: 180,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pulseRing: {
    position: 'absolute',
    width: 150,
    height: 150,
    borderRadius: 75,
    backgroundColor: colors.primary,
  },
  avatarRing: {
    padding: 5,
    borderRadius: 999,
    borderWidth: 1.5,
    borderColor: 'rgba(110, 231, 183, 0.4)',
    backgroundColor: colors.surface,
  },
  callerName: {
    fontSize: 30,
    lineHeight: 36,
    fontWeight: '800',
    color: colors.text,
    textAlign: 'center',
    letterSpacing: -0.5,
    paddingHorizontal: 8,
  },
  callerSub: {
    fontSize: 14,
    color: colors.textMuted,
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'space-evenly',
    alignItems: 'center',
    paddingHorizontal: 12,
  },
  actionItem: {
    alignItems: 'center',
    gap: 12,
  },
  actionButton: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOpacity: 0.35,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
  declineButton: {
    backgroundColor: '#E5484D',
  },
  acceptButton: {
    backgroundColor: '#16A34A',
  },
  declineIcon: {
    transform: [{ rotate: '135deg' }],
  },
  actionLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.text,
  },
  buttonPressed: {
    opacity: 0.82,
    transform: [{ scale: 0.96 }],
  },
  buttonDisabled: {
    opacity: 0.5,
  },
}));
