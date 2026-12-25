import { Alert, Platform } from 'react-native';
import { showToast } from './toast';

type WebDialogWindow = {
  alert?: (message: string) => void;
  confirm?: (message: string) => boolean;
};

function webWindow(): WebDialogWindow | null {
  if (typeof globalThis === 'undefined') return null;
  const candidate = globalThis as unknown as WebDialogWindow;
  return typeof candidate.alert === 'function' || typeof candidate.confirm === 'function'
    ? candidate
    : null;
}

/** Cross-platform one-button alert (Alert.alert is a no-op on react-native-web). */
export function showAlert(title: string, message?: string) {
  showToast(message ? `${title}: ${message}` : title, 'error', title);
  if (Platform.OS === 'web') return;
}

interface ConfirmOptions {
  title: string;
  message?: string;
  confirmText?: string;
  cancelText?: string;
  destructive?: boolean;
  onConfirm: () => void;
}

/** Cross-platform confirmation dialog with explicit confirm/cancel labels. */
export function confirmAction({
  title,
  message,
  confirmText = 'OK',
  cancelText = 'Cancel',
  destructive = false,
  onConfirm,
}: ConfirmOptions) {
  if (Platform.OS === 'web') {
    const confirmed = webWindow()?.confirm?.(message ? `${title}\n\n${message}` : title);
    if (confirmed) onConfirm();
    return;
  }
  Alert.alert(title, message, [
    { text: cancelText, style: 'cancel' },
    { text: confirmText, style: destructive ? 'destructive' : 'default', onPress: onConfirm },
  ]);
}
