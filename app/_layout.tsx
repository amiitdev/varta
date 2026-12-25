import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { Session } from '@supabase/supabase-js';

import { cleanupMediaCache } from '../lib/mediaCache';
import { ToastHost } from '../components/ToastHost';
import { CallProvider } from '../lib/CallContext';
import { configureLiveKitGlobals } from '../lib/livekitAudio';
import { supabase } from '../lib/supabase';
import { colors } from '../lib/theme';
import * as SystemUI from 'expo-system-ui';

// Must run once, before a LiveKit Room is created (no-op on web).
configureLiveKitGlobals();

export default function RootLayout() {
  const [session, setSession] = useState<Session | null>(null);
  const [initializing, setInitializing] = useState(true);
  const segments: string[] = useSegments();
  const router = useRouter();

  // 1. Auth state listener + one-time cache cleanup.
  useEffect(() => {
    let mounted = true;

    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!mounted) return;
        setSession(data.session);
      })
      .finally(() => {
        if (mounted) setInitializing(false);
      });

    const { data: authListener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!mounted) return;
      setSession(nextSession);
    });

    void cleanupMediaCache().catch((error) => {
      console.warn('[mediaCache] Startup cleanup failed:', error);
    });

    // Keep the native root surface true black (AMOLED) behind every screen.
    void SystemUI.setBackgroundColorAsync(colors.background).catch(() => {
      // Not supported on every platform; the screen backgrounds still apply.
    });

    return () => {
      mounted = false;
      authListener.subscription.unsubscribe();
    };
  }, []);

  // 2. Protected redirects.
  useEffect(() => {
    if (initializing) return;

    const firstSegment = segments[0];
    const inAuthGroup = firstSegment === '(auth)';
    const onRootOrIndex = segments.length === 0 || firstSegment === 'index';

    if (!session && !inAuthGroup) {
      router.replace('/(auth)/login');
    } else if (session && (inAuthGroup || onRootOrIndex)) {
      router.replace('/(tabs)');
    }
  }, [session, segments, initializing, router]);

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <CallProvider>
        <ToastHost />
        {initializing ? (
          <View style={styles.loading}>
            <ActivityIndicator size="large" color={colors.primary} />
          </View>
        ) : (
          <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }}>
            <Stack.Screen name="index" />
            <Stack.Screen name="(auth)" />
            <Stack.Screen name="(tabs)" />
            <Stack.Screen name="chat/[userId]" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen
              name="call/[callId]"
              options={{ animation: 'slide_from_bottom', gestureEnabled: false }}
            />
          </Stack>
        )}
      </CallProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
  },
});
