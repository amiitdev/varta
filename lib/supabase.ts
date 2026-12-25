// Polyfills required by @supabase/supabase-js on React Native:
// - URL / URLSearchParams
// - crypto.getRandomValues (used by the auth client)
import 'react-native-url-polyfill/auto';
import 'react-native-get-random-values';

import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import { AppState, Platform } from 'react-native';
import { getNativeSession } from './nativeNotifications';

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error(
    'Missing Supabase configuration. Copy .env.example to .env and set ' +
      'EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY, then restart Expo with a clean cache.',
  );
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storage: AsyncStorage,
    autoRefreshToken: true,
    persistSession: true,
    // The app has no web redirect handler; email links are confirmed in a browser.
    detectSessionInUrl: false,
  },
});

/**
 * The native Android notification service may have rotated the refresh token
 * while the app was in the background. Adopt its session before the JS client
 * refreshes with a now-stale token.
 */
export async function adoptNativeSession(): Promise<void> {
  try {
    const native = await getNativeSession();
    if (!native?.accessToken || !native.refreshToken) return;
    const { data } = await supabase.auth.getSession();
    if (data.session?.access_token !== native.accessToken) {
      await supabase.auth.setSession({
        access_token: native.accessToken,
        refresh_token: native.refreshToken,
      });
    }
  } catch {
    // Keep the JS session when the native store is unavailable.
  }
}

// Supabase docs recommend pausing/resuming token auto-refresh with the app state
// so tokens are not refreshed while the app is in the background.
if (Platform.OS !== 'web') {
  AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      void adoptNativeSession().finally(() => supabase.auth.startAutoRefresh());
    } else {
      supabase.auth.stopAutoRefresh();
    }
  });
}
