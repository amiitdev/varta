import { useSafeAreaInsets } from 'react-native-safe-area-context';

/**
 * Translucent `Modal` windows on Android draw underneath the status and
 * navigation bars, so their content must be inset manually. Use this in every
 * modal with `statusBarTranslucent` instead of hard-coded top/bottom padding.
 */
export function useModalSafeArea() {
  const insets = useSafeAreaInsets();
  return {
    top: Math.max(insets.top, 0),
    bottom: Math.max(insets.bottom, 0),
  };
}
