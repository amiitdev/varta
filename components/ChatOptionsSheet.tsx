import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { colors, createThemedStyles, radius } from '../lib/theme';
import { useModalSafeArea } from '../lib/useModalSafeArea';

export interface ChatOptionItem {
  key: string;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  destructive?: boolean;
  onPress: () => void;
}

interface ChatOptionsSheetProps {
  visible: boolean;
  options: ChatOptionItem[];
  onClose: () => void;
}

/** WhatsApp-style bottom action sheet for per-chat actions (Block, Clear, …). */
export function ChatOptionsSheet({ visible, options, onClose }: ChatOptionsSheetProps) {
  const safeArea = useModalSafeArea();
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={[styles.overlay, { paddingBottom: safeArea.bottom + 14 }]}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close chat options"
        />
        <View style={styles.sheet}>
          {options.map((option) => (
            <Pressable
              key={option.key}
              style={({ pressed }) => [styles.item, pressed && styles.pressed]}
              onPress={option.onPress}
              accessibilityRole="button"
              accessibilityLabel={option.label}
            >
              <Ionicons
                name={option.icon}
                size={20}
                color={option.destructive ? colors.danger : colors.primaryText}
              />
              <Text
                style={[styles.label, option.destructive && styles.destructive]}
              >
                {option.label}
              </Text>
            </Pressable>
          ))}
          <Pressable
            style={({ pressed }) => [styles.item, styles.cancel, pressed && styles.pressed]}
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Cancel"
          >
            <Text style={styles.cancelLabel}>Cancel</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = createThemedStyles(() => ({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'flex-end',
    paddingHorizontal: 14,
    paddingTop: 14,
  },
  sheet: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 8,
    gap: 4,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 13,
    borderRadius: radius.md,
  },
  pressed: { opacity: 0.7 },
  label: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.text },
  destructive: { color: colors.danger },
  cancel: { justifyContent: 'center', marginTop: 4, backgroundColor: colors.surfaceRaised },
  cancelLabel: { fontSize: 15, fontWeight: '700', color: colors.textMuted },
}));
