import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { StyleProp, ViewStyle } from 'react-native';
import { QUICK_REACTIONS } from '../lib/chatService';
import { triggerLightHaptic } from '../lib/haptics';
import { colors, radius, createThemedStyles } from '../lib/theme';
import { useModalSafeArea } from '../lib/useModalSafeArea';
import { useTheme } from '../lib/ThemeContext';
import type { ReactionMap } from '../lib/types';

interface ReactionBarProps {
  /** Called with the tapped emoji after light haptic feedback. */
  onSelect: (emoji: string) => void;
  reactions?: ReactionMap;
  currentUserId?: string | null;
  style?: StyleProp<ViewStyle>;
}

/** Floating emoji pill bar shown above a long-pressed message bubble. */
export function ReactionBar({ onSelect, reactions, currentUserId, style }: ReactionBarProps) {
  useTheme();
  return (
    <View style={[styles.bar, style]} accessibilityRole="menu" accessibilityLabel="React to message">
      {QUICK_REACTIONS.map((emoji) => {
        const mine = Boolean(currentUserId && reactions?.[emoji]?.includes(currentUserId));
        return (
          <Pressable
            key={emoji}
            onPress={() => {
              triggerLightHaptic();
              onSelect(emoji);
            }}
            style={({ pressed }) => [
              styles.emojiButton,
              mine && styles.emojiButtonActive,
              pressed && styles.pressed,
            ]}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel={`React with ${emoji}`}
          >
            <Text style={styles.emoji}>{emoji}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

interface ReactionPillsProps {
  reactions: ReactionMap | undefined;
  currentUserId: string | null;
  onPress: (emoji: string) => void;
  style?: StyleProp<ViewStyle>;
}

/** Compact reaction count pills overlapping the bottom edge of a message bubble. */
export function ReactionPills({ reactions, currentUserId, onPress, style }: ReactionPillsProps) {
  useTheme();
  const entries = Object.entries(reactions ?? {}).filter(
    ([emoji, users]) => emoji.length > 0 && Array.isArray(users) && users.length > 0,
  );
  if (entries.length === 0) return null;

  return (
    <View style={[styles.pills, style]}>
      {entries.map(([emoji, users]) => {
        const mine = Boolean(currentUserId && users.includes(currentUserId));
        return (
          <Pressable
            key={emoji}
            onPress={() => {
              triggerLightHaptic();
              onPress(emoji);
            }}
            style={({ pressed }) => [
              styles.pill,
              mine && styles.pillActive,
              pressed && styles.pressed,
            ]}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel={`${emoji} reaction from ${users.length} ${users.length === 1 ? 'person' : 'people'}${
              mine ? '. Tap to remove yours.' : `. Tap to react with ${emoji}.`
            }`}
          >
            <Text style={styles.pillEmoji}>{emoji}</Text>
            <Text style={[styles.pillCount, mine && styles.pillCountActive]}>{users.length}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

interface ReactionDetailsModalProps {
  visible: boolean;
  reactions: ReactionMap | undefined;
  currentUserId: string | null;
  peerName: string;
  onToggle: (emoji: string) => void;
  onClose: () => void;
}

/** Small WhatsApp-style popup opened by tapping a reaction pill. */
export function ReactionDetailsModal({
  visible,
  reactions,
  currentUserId,
  peerName,
  onToggle,
  onClose,
}: ReactionDetailsModalProps) {
  useTheme();
  const safeArea = useModalSafeArea();
  const entries = Object.entries(reactions ?? {}).filter(
    ([emoji, users]) => emoji.length > 0 && Array.isArray(users) && users.length > 0,
  );

  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={onClose}>
      <View style={[styles.modalOverlay, { paddingTop: safeArea.top + 28, paddingBottom: safeArea.bottom + 28 }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close reactions" />
        <View style={styles.modalCard}>
          <Text style={styles.modalTitle}>Reactions</Text>
          {entries.length === 0 ? (
            <Text style={styles.modalEmpty}>No reactions yet</Text>
          ) : (
            entries.map(([emoji, users]) => {
              const mine = Boolean(currentUserId && users.includes(currentUserId));
              const names = users
                .map((id) => (id === currentUserId ? 'You' : peerName))
                .join(', ');
              return (
                <View key={emoji} style={styles.modalRow}>
                  <Text style={styles.modalEmoji}>{emoji}</Text>
                  <View style={styles.modalInfo}>
                    <Text style={styles.modalNames} numberOfLines={2}>{names}</Text>
                    <Text style={styles.modalCount}>{users.length} {users.length === 1 ? 'reaction' : 'reactions'}</Text>
                  </View>
                  <Pressable
                    onPress={() => {
                      triggerLightHaptic();
                      onToggle(emoji);
                    }}
                    style={({ pressed }) => [
                      styles.modalAction,
                      mine ? styles.modalActionRemove : styles.modalActionReact,
                      pressed && styles.pressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={mine ? `Remove ${emoji} reaction` : `React with ${emoji}`}
                  >
                    <Ionicons
                      name={mine ? 'trash-outline' : 'add'}
                      size={15}
                      color={mine ? colors.danger : colors.primaryText}
                    />
                    <Text style={[styles.modalActionText, mine && styles.modalActionTextRemove]}>
                      {mine ? 'Remove' : 'React'}
                    </Text>
                  </Pressable>
                </View>
              );
            })
          )}
          <Pressable
            onPress={onClose}
            style={({ pressed }) => [styles.modalClose, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Close reactions"
          >
            <Text style={styles.modalCloseText}>Close</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = createThemedStyles(() => ({
  pressed: {
    opacity: 0.65,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.border,
    shadowColor: '#000000',
    shadowOpacity: 0.55,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 10,
  },
  emojiButton: {
    width: 40,
    height: 40,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emojiButtonActive: {
    backgroundColor: colors.primarySoft,
  },
  emoji: {
    fontSize: 25,
    lineHeight: 30,
  },
  pills: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 4,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.border,
    shadowColor: '#000000',
    shadowOpacity: 0.35,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  pillActive: {
    backgroundColor: colors.primarySoft,
    borderColor: colors.primaryText,
  },
  pillEmoji: {
    fontSize: 13,
    lineHeight: 18,
  },
  pillCount: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.textMuted,
  },
  pillCountActive: {
    color: colors.primaryText,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
  },
  modalCard: {
    width: '100%',
    maxWidth: 340,
    borderRadius: radius.lg,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    gap: 10,
  },
  modalTitle: {
    fontSize: 15,
    fontWeight: '800',
    color: colors.text,
    textAlign: 'center',
  },
  modalEmpty: {
    fontSize: 13,
    color: colors.textMuted,
    textAlign: 'center',
    paddingVertical: 8,
  },
  modalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  modalEmoji: {
    fontSize: 26,
    lineHeight: 32,
  },
  modalInfo: {
    flex: 1,
    gap: 1,
  },
  modalNames: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.text,
  },
  modalCount: {
    fontSize: 11,
    color: colors.textMuted,
  },
  modalAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  modalActionRemove: {
    backgroundColor: colors.dangerSoft,
    borderColor: 'rgba(248,113,113,0.45)',
  },
  modalActionReact: {
    backgroundColor: colors.primarySoft,
    borderColor: colors.border,
  },
  modalActionText: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.primaryText,
  },
  modalActionTextRemove: {
    color: colors.danger,
  },
  modalClose: {
    alignItems: 'center',
    paddingVertical: 10,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
  },
  modalCloseText: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.textMuted,
  },
}));
