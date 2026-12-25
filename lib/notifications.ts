import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { supabase } from './supabase';

// Show incoming pushes as banners even while the app is in the foreground.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

const CHANNEL_ID = 'varta-messages';

let channelConfigured = false;
async function ensureAndroidChannel(): Promise<void> {
  if (Platform.OS !== 'android' || channelConfigured) return;
  channelConfigured = true;
  try {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: 'Messages',
      importance: Notifications.AndroidImportance.MAX,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#6EE7B7',
      sound: 'default',
    });
  } catch {
    // Best-effort — default channel still works.
  }
}

export type NotificationPermissionState = 'granted' | 'denied' | 'undetermined';

export async function getNotificationPermission(): Promise<NotificationPermissionState> {
  if (Platform.OS === 'web') return 'granted';
  try {
    const { status } = await Notifications.getPermissionsAsync();
    return status === 'granted' ? 'granted' : status === 'undetermined' ? 'undetermined' : 'denied';
  } catch {
    return 'denied';
  }
}

/** Requests OS permission (Android 13+ POST_NOTIFICATIONS, iOS) when needed. */
export async function requestNotificationPermission(): Promise<boolean> {
  if (Platform.OS === 'web') return true;
  await ensureAndroidChannel();
  try {
    const { status } = await Notifications.requestPermissionsAsync();
    return status === 'granted';
  } catch {
    return false;
  }
}

/**
 * Registers this device's Expo push token in `public.push_tokens` so the
 * `send-message-push` Edge Function can reach it. Safe to call repeatedly.
 */
export async function registerPushToken(userId: string): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  const granted = await requestNotificationPermission();
  if (!granted) return false;

  try {
    const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
    const tokenData = await Notifications.getExpoPushTokenAsync(
      projectId ? { projectId } : undefined,
    );
    const token = typeof tokenData === 'string' ? tokenData : tokenData?.data;
    if (!token) return false;

    const { error } = await supabase.from('push_tokens').upsert(
      {
        user_id: userId,
        expo_token: token,
        platform: Platform.OS,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'expo_token' },
    );
    if (error) {
      console.warn('[notifications] Could not save push token:', error.message);
      return false;
    }
    return true;
  } catch (error) {
    console.warn('[notifications] Push token registration skipped:', error);
    return false;
  }
}

export async function unregisterPushToken(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
    const tokenData = await Notifications.getExpoPushTokenAsync(
      projectId ? { projectId } : undefined,
    );
    const token = typeof tokenData === 'string' ? tokenData : tokenData?.data;
    if (token) {
      await supabase.from('push_tokens').delete().eq('expo_token', token);
    }
  } catch {
    // Token may be unavailable; nothing to remove.
  }
  try {
    await Notifications.dismissAllNotificationsAsync();
    await Notifications.cancelAllScheduledNotificationsAsync();
  } catch {
    // ignore
  }
}

/** Shows a local notification banner (used for notification permission test). */
export async function showLocalNotification(
  title: string,
  body: string,
  data?: Record<string, unknown>,
): Promise<void> {
  try {
    await ensureAndroidChannel();
    await Notifications.scheduleNotificationAsync({
      content: {
        title,
        body,
        data: data ?? {},
        sound: 'default',
        ...(Platform.OS === 'android' ? { channelId: CHANNEL_ID } : {}),
      },
      trigger: null,
    });
  } catch {
    // Local notifications are best-effort (unsupported in some environments).
  }
}

export function addNotificationResponseListener(
  listener: (data: Record<string, unknown>) => void,
): () => void {
  const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
    const data = response.notification.request.content.data;
    if (data && typeof data === 'object') listener(data as Record<string, unknown>);
  });
  return () => subscription.remove();
}

/** Extracts a chat peer id from a notification tap payload, if present. */
export function peerIdFromNotificationData(data: Record<string, unknown>): string | null {
  const value = data.peerId ?? data.senderId;
  return typeof value === 'string' && value.length > 0 ? value : null;
}
