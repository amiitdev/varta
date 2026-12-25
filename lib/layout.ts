import { Platform, useWindowDimensions } from 'react-native';

/**
 * Small shared layout helper so every screen scales gracefully from compact
 * phones to large phones/tablets instead of relying on fixed padding.
 */
export function useResponsiveLayout() {
  const { width, height } = useWindowDimensions();
  const isCompact = width < 370;
  const isTablet = width >= 768;
  const horizontalPadding = isTablet ? 24 : isCompact ? 12 : 16;

  return {
    width,
    height,
    isCompact,
    isTablet,
    horizontalPadding,
    contentMaxWidth: isTablet ? 640 : 560,
    keyboardBehavior: Platform.OS === 'ios' ? ('padding' as const) : ('height' as const),
  };
}
