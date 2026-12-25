import { useState } from 'react';
import { Pressable, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Image } from 'expo-image';

import { getInitials } from '../lib/format';
import { colors, createThemedStyles } from '../lib/theme';
import { useTheme } from '../lib/ThemeContext';

interface AvatarProps {
  name: string;
  uri?: string | null;
  size?: number;
  style?: StyleProp<ViewStyle>;
  /** When provided, tapping the avatar invokes this (e.g. profile photo viewer). */
  onPress?: () => void;
  accessibilityLabel?: string;
}

/**
 * Circular profile avatar: renders the remote photo when available and falls
 * back to the user's initials if there is no photo or it fails to load.
 */
export function Avatar({
  name,
  uri,
  size = 48,
  style,
  onPress,
  accessibilityLabel,
}: AvatarProps) {
  useTheme();
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const showImage = Boolean(uri) && failedUri !== uri;
  const fontSize = Math.max(11, Math.round(size * 0.36));

  const content = (
    <View
      style={[
        styles.container,
        { width: size, height: size, borderRadius: size / 2 },
        style,
      ]}
    >
      {showImage ? (
        <Image
          source={{ uri: uri as string }}
          style={styles.image}
          contentFit="cover"
          transition={150}
          onError={() => setFailedUri(uri ?? null)}
        />
      ) : (
        <Text style={[styles.initials, { fontSize }]} numberOfLines={1}>
          {getInitials(name)}
        </Text>
      )}
    </View>
  );

  if (onPress) {
    return (
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? `View ${name}'s profile photo`}
        hitSlop={4}
      >
        {content}
      </Pressable>
    );
  }

  return content;
}

const styles = createThemedStyles(() => ({
  container: {
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  image: {
    width: '100%',
    height: '100%',
  },
  initials: {
    fontWeight: '700',
    color: colors.primaryText,
    letterSpacing: 0.5,
  },
}));
