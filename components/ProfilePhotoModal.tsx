import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { formatLastSeen, profileDisplayName } from '../lib/format';
import { colors, createThemedStyles, radius } from '../lib/theme';
import type { Profile } from '../lib/types';
import { useModalSafeArea } from '../lib/useModalSafeArea';
import { Avatar } from './Avatar';

interface ProfilePhotoModalProps {
  visible: boolean;
  profile: Profile | null;
  /** Overrides profile.avatar_url when a server-checked value is available. */
  avatarUri?: string | null;
  onClose: () => void;
}

/** Full-screen viewer shown when tapping someone's profile picture. */
export function ProfilePhotoModal({
  visible,
  profile,
  avatarUri,
  onClose,
}: ProfilePhotoModalProps) {
  const name = profile ? profileDisplayName(profile) : 'Profile';
  const uri = avatarUri !== undefined ? avatarUri : (profile?.avatar_url ?? null);
  const safeArea = useModalSafeArea();

  return (
    <Modal
      visible={visible && profile != null}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <Pressable
          style={styles.backdropDismiss}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close profile photo"
        />
        <Pressable
          style={({ pressed }) => [
            styles.closeButton,
            { top: safeArea.top + 12 },
            pressed && styles.pressed,
          ]}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close profile photo"
          hitSlop={8}
        >
          <Ionicons name="close" size={24} color={colors.text} />
        </Pressable>

        <View style={styles.body} pointerEvents="box-none">
          <Avatar name={name} uri={uri} size={232} style={styles.avatar} />
          <Text style={styles.name} numberOfLines={2}>
            {name}
          </Text>
          <Text style={styles.hint}>
            {profile?.last_seen_at || profile?.hide_last_seen
              ? formatLastSeen(profile?.last_seen_at, profile?.hide_last_seen === true)
              : uri
                ? 'Profile photo'
                : 'No profile photo available'}
          </Text>
        </View>
      </View>
    </Modal>
  );
}

const styles = createThemedStyles(() => ({
  backdrop: {
    flex: 1,
    backgroundColor: colors.overlay,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backdropDismiss: StyleSheet.absoluteFill,
  closeButton: {
    position: 'absolute',
    right: 16,
    width: 40,
    height: 40,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2,
  },
  pressed: {
    opacity: 0.7,
  },
  body: {
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 28,
  },
  avatar: {
    borderWidth: 2,
    borderColor: colors.border,
  },
  name: {
    fontSize: 22,
    fontWeight: '800',
    color: colors.text,
    textAlign: 'center',
  },
  hint: {
    fontSize: 13,
    color: colors.textMuted,
  },
}));
