import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { colors, createThemedStyles, radius } from '../lib/theme';
import { useModalSafeArea } from '../lib/useModalSafeArea';

interface CallMenuProps {
  visible: boolean;
  peerName: string;
  onVoiceCall: () => void;
  onVideoCall: () => void;
  onClose: () => void;
}

/** WhatsApp-style call dropdown anchored under the header phone button. */
export function CallMenu({
  visible,
  peerName,
  onVoiceCall,
  onVideoCall,
  onClose,
}: CallMenuProps) {
  const safeArea = useModalSafeArea();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close call menu"
        />
        <View style={[styles.menu, { top: safeArea.top + 68 }]}>
          <Pressable
            style={({ pressed }) => [styles.item, pressed && styles.pressed]}
            onPress={() => {
              onClose();
              onVoiceCall();
            }}
            accessibilityRole="button"
            accessibilityLabel={`Voice call with ${peerName}`}
          >
            <Ionicons name="call-outline" size={20} color={colors.text} />
            <Text style={styles.label}>Voice call</Text>
          </Pressable>
          <View style={styles.divider} />
          <Pressable
            style={({ pressed }) => [styles.item, pressed && styles.pressed]}
            onPress={() => {
              onClose();
              onVideoCall();
            }}
            accessibilityRole="button"
            accessibilityLabel={`Video call with ${peerName}`}
          >
            <Ionicons name="videocam-outline" size={20} color={colors.text} />
            <Text style={styles.label}>Video call</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = createThemedStyles(() => ({
  overlay: { flex: 1 },
  menu: {
    position: 'absolute',
    right: 12,
    minWidth: 196,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: 6,
    shadowColor: '#000000',
    shadowOpacity: 0.45,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 8,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 16,
    paddingVertical: 13,
  },
  divider: {
    height: 1,
    backgroundColor: colors.border,
    marginHorizontal: 12,
  },
  label: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.text },
  pressed: { opacity: 0.7 },
}));
