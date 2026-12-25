import { Platform } from 'react-native';
import * as Haptics from 'expo-haptics';

/** Light impact haptic for emoji reactions (no-op on web / unsupported devices). */
export function triggerLightHaptic(): void {
  if (Platform.OS === 'web') return;
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
}
