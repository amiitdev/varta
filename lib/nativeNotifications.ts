import { NativeModules, Platform } from 'react-native';

export type NativeSession = {
  userId: string;
  accessToken: string;
  refreshToken: string | null;
  updatedAt: number;
};

export type NativeSyncConfig = {
  userId: string;
  accessToken: string;
  refreshToken: string | null;
  notificationsEnabled: boolean;
};

const notifier: any = Platform.OS === 'android' ? NativeModules.VartaNotifier : null;

export function isNativeNotifierAvailable(): boolean {
  return Boolean(notifier);
}

export async function syncNativeNotifications(config: NativeSyncConfig): Promise<boolean> {
  if (!notifier) return false;
  try {
    return Boolean(
      await notifier.syncSession({
        userId: config.userId,
        accessToken: config.accessToken,
        refreshToken: config.refreshToken ?? null,
        supabaseUrl: process.env.EXPO_PUBLIC_SUPABASE_URL ?? '',
        anonKey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '',
        notificationsEnabled: config.notificationsEnabled,
      }),
    );
  } catch (error) {
    console.warn('[nativeNotifications] sync failed:', error);
    return false;
  }
}

export async function stopNativeNotifications(): Promise<void> {
  if (!notifier) return;
  try {
    await notifier.stop();
  } catch {
    // Best-effort.
  }
}

export async function getNativeSession(): Promise<NativeSession | null> {
  if (!notifier) return null;
  try {
    const value = await notifier.getSession();
    if (!value || typeof value.accessToken !== 'string') return null;
    return value as NativeSession;
  } catch {
    return null;
  }
}

export async function setActiveNativeChat(peerId: string | null): Promise<void> {
  if (!notifier) return;
  try {
    await notifier.setActiveChat(peerId);
  } catch {
    // Best-effort.
  }
}
