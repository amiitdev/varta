import { useEffect, useState } from 'react';
import { ActivityIndicator, AppState, Linking, Platform, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import * as Notifications from 'expo-notifications';
import type { Session } from '@supabase/supabase-js';

import { consumeAccountRemovedNotice, verifyAccountActiveOnce } from '../lib/accountSession';
import { fetchMyBlockedIds, isKnownBlocked } from '../lib/blocks';
import { extractInviteCode } from '../lib/chatRequests';
import { cleanupMediaCache } from '../lib/mediaCache';
import { useLastSeenHeartbeat } from '../lib/lastSeen';
import { ToastHost } from '../components/ToastHost';
import { CallProvider } from '../lib/CallContext';
import { configureLiveKitGlobals } from '../lib/livekitAudio';
import {
  addNotificationResponseListener,
  peerIdFromNotificationData,
  registerPushToken,
  requestNotificationPermission,
} from '../lib/notifications';
import { stopNativeNotifications, syncNativeNotifications } from '../lib/nativeNotifications';
import { adoptNativeSession, supabase } from '../lib/supabase';
import { usePasswordRecoveryInProgress } from '../lib/passwordRecovery';
import { useIncomingDeliverySync } from '../lib/deliverySync';
import { showToast } from '../lib/toast';
import { colors, createThemedStyles } from '../lib/theme';
import { ThemeProvider, useTheme } from '../lib/ThemeContext';
import * as SystemUI from 'expo-system-ui';

// Must run once, before a LiveKit Room is created (no-op on web).
configureLiveKitGlobals();

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ThemeProvider>
        <SafeAreaProvider>
          <StatusBar style="light" />
          <AppShell />
        </SafeAreaProvider>
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}

function AppShell() {
  const { themeId } = useTheme();
  const [session, setSession] = useState<Session | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [pendingInviteCode, setPendingInviteCode] = useState<string | null>(null);
  const segments: string[] = useSegments();
  const router = useRouter();
  const recoveryInProgress = usePasswordRecoveryInProgress();
  useIncomingDeliverySync(session?.user.id ?? null);
  useLastSeenHeartbeat(session?.user.id);

  // 1. Auth state listener + one-time cache cleanup.
  useEffect(() => {
    let mounted = true;

    void (async () => {
      try {
        await adoptNativeSession();
        const { data } = await supabase.auth.getSession();
        if (data.session) {
          await verifyAccountActiveOnce();
          const { data: fresh } = await supabase.auth.getSession();
          if (mounted) setSession(fresh.session);
        } else if (mounted) {
          setSession(null);
        }
      } catch {
        // Fall back to the JS-persisted session.
      } finally {
        if (mounted) setInitializing(false);
      }
    })();

    const { data: authListener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!mounted) return;
      setSession(nextSession);
    });

    void cleanupMediaCache().catch((error) => {
      console.warn('[mediaCache] Startup cleanup failed:', error);
    });

    return () => {
      mounted = false;
      authListener.subscription.unsubscribe();
    };
  }, []);

  // Keep account validity in sync with Supabase Auth. An admin deleting or
  // banning a user does not revoke their already-signed JWT, so poll getUser()
  // on sign-in, token refresh, app foreground, and periodically while active.
  useEffect(() => {
    const userId = session?.user.id;
    if (!userId) return;

    void verifyAccountActiveOnce();
    const interval = setInterval(() => {
      if (AppState.currentState === 'active') void verifyAccountActiveOnce();
    }, 45_000);
    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void verifyAccountActiveOnce();
    });

    return () => {
      clearInterval(interval);
      appStateSub.remove();
    };
  }, [session?.user.id, session?.access_token]);

  // Capture `varta://invite/<code>` deep links so they survive the login flow.
  useEffect(() => {
    let mounted = true;
    const handleUrl = (url: string | null | undefined) => {
      if (!url || !/\/invite(?:[/?#]|$)/i.test(url)) return;
      const code = extractInviteCode(url);
      if (code && mounted) setPendingInviteCode(code);
    };
    void Linking.getInitialURL().then(handleUrl).catch(() => {});
    const subscription = Linking.addEventListener('url', ({ url }) => handleUrl(url));
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);

  // Keep the native root surface in sync with the active theme.
  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(colors.background).catch(() => {
      // Not supported on every platform; the screen backgrounds still apply.
    });
  }, [themeId]);

  // Keep the cached block list fresh for avatar / notification filtering.
  useEffect(() => {
    const userId = session?.user.id;
    if (!userId) return;
    void fetchMyBlockedIds(userId).catch(() => {});
  }, [session?.user.id]);

  // Keep message notifications in sync with the signed-in session.
  useEffect(() => {
    const userId = session?.user.id;
    const accessToken = session?.access_token;
    const refreshToken = session?.refresh_token;
    let cancelled = false;

    if (!userId || !accessToken || !refreshToken) {
      if (Platform.OS === 'android') void stopNativeNotifications();
      return;
    }

    void (async () => {
      try {
        const { data, error } = await supabase
          .from('profiles')
          .select('notifications_enabled')
          .eq('id', userId)
          .maybeSingle();
        if (cancelled) return;
        const enabled = !error && data?.notifications_enabled !== false;
        if (Platform.OS === 'android') {
          if (!enabled) {
            await stopNativeNotifications();
            return;
          }
          const granted = await requestNotificationPermission();
          if (cancelled || !granted) return;
          await syncNativeNotifications({ userId, accessToken, refreshToken, notificationsEnabled: true });
        } else if (enabled) {
          void registerPushToken(userId);
        }
      } catch {
        // Notification setup is best-effort.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [session?.user.id, session?.access_token, session?.refresh_token]);

  // Open the chat when a message notification is tapped.
  useEffect(() => {
    const handle = (data: Record<string, unknown>) => {
      const peerId = peerIdFromNotificationData(data);
      if (peerId && !isKnownBlocked(peerId)) {
        router.push({ pathname: '/chat/[userId]', params: { userId: peerId } });
      }
    };
    const removeListener = addNotificationResponseListener(handle);
    void (async () => {
      try {
        const response = await Notifications.getLastNotificationResponseAsync();
        if (response?.notification.request.content.data) {
          handle(response.notification.request.content.data as Record<string, unknown>);
        }
      } catch {
        // No previous notification response.
      }
    })();
    return removeListener;
  }, [router]);

  // 2. Protected redirects.
  useEffect(() => {
    if (initializing) return;

    const firstSegment = segments[0];
    const inAuthGroup = firstSegment === '(auth)';
    const onRootOrIndex = segments.length === 0 || firstSegment === 'index';

    if (!session && !inAuthGroup) {
      const notice = consumeAccountRemovedNotice();
      if (notice) showToast(notice, 'error', 'Account unavailable');
      router.replace('/(auth)/login');
    } else if (session && pendingInviteCode) {
      const code = pendingInviteCode;
      setPendingInviteCode(null);
      if (!recoveryInProgress && segments[0] !== 'invite') {
        router.replace({ pathname: '/invite/[code]', params: { code } });
      }
    } else if (session && !recoveryInProgress && (inAuthGroup || onRootOrIndex)) {
      // While a password reset is awaiting `updateUser`, the recovery session
      // must stay on the reset screen (see lib/passwordRecovery.ts).
      router.replace('/(tabs)');
    }
  }, [session, segments, initializing, recoveryInProgress, pendingInviteCode, router]);

  return (
    <CallProvider>
      <ToastHost />
      {initializing ? (
        <View style={styles.loading}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : (
        <Stack
          screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }}
        >
          <Stack.Screen name="index" />
          <Stack.Screen name="(auth)" />
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="chat/[userId]" options={{ animation: 'slide_from_right' }} />
          <Stack.Screen name="contact/[userId]" options={{ animation: 'slide_from_right' }} />
          <Stack.Screen name="invite/[code]" options={{ animation: 'slide_from_right' }} />
          <Stack.Screen name="admin" options={{ animation: 'slide_from_right' }} />
          <Stack.Screen
            name="call/[callId]"
            options={{ animation: 'slide_from_bottom', gestureEnabled: false }}
          />
        </Stack>
      )}
    </CallProvider>
  );
}

const styles = createThemedStyles(() => ({
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
  },
}));
