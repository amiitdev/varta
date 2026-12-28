import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { formatMessageTime, profileDisplayName } from '../lib/format';
import { parseMessageContent } from '../lib/messageContent';
import { colors, createThemedStyles, radius } from '../lib/theme';
import { useModalSafeArea } from '../lib/useModalSafeArea';
import type { Message, Profile } from '../lib/types';

interface MessageListSheetProps {
  visible: boolean;
  title: string;
  icon: keyof typeof Ionicons.glyphMap;
  messages: Message[];
  myUserId: string | null;
  peer: Profile | null;
  onSelect: (messageId: string) => void;
  onClose: () => void;
}

/** Modal list of pinned or starred messages in the current conversation. */
export function MessageListSheet({
  visible,
  title,
  icon,
  messages,
  myUserId,
  peer,
  onSelect,
  onClose,
}: MessageListSheetProps) {
  const peerName = profileDisplayName(peer);
  const safeArea = useModalSafeArea();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <Pressable
          style={styles.backdrop}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={`Close ${title}`}
        />
        <View style={[styles.sheet, { paddingBottom: safeArea.bottom + 16 }]}>
          <View style={styles.header}>
            <Ionicons name={icon} size={20} color={colors.warning} />
            <Text style={styles.title}>{title}</Text>
            <Pressable
              onPress={onClose}
              style={styles.closeButton}
              accessibilityRole="button"
              accessibilityLabel="Close"
              hitSlop={8}
            >
              <Ionicons name="close" size={18} color={colors.textMuted} />
            </Pressable>
          </View>

          {messages.length === 0 ? (
            <View style={styles.empty}>
              <Ionicons name={icon} size={28} color={colors.textMuted} />
              <Text style={styles.emptyText}>No {title.toLowerCase()} yet</Text>
              <Text style={styles.emptyHint}>
                Tap any message to pin or star it for quick access.
              </Text>
            </View>
          ) : (
            <ScrollView style={styles.list} keyboardShouldPersistTaps="handled">
              {messages.map((message) => {
                const parsed = parseMessageContent(message.content);
                const isOwn = message.sender_id === myUserId;
                const preview = parsed.isDeleted
                  ? '🚫 This message was deleted'
                  : parsed.text.trim() ||
                    (message.media_type === 'video'
                      ? '🎬 Video'
                      : message.media_type === 'image'
                        ? '🖼️ Photo'
                        : 'Message');
                return (
                  <Pressable
                    key={message.id}
                    style={({ pressed }) => [styles.item, pressed && styles.pressed]}
                    onPress={() => onSelect(message.id)}
                    accessibilityRole="button"
                  >
                    <View style={styles.itemTop}>
                      <Text style={styles.sender}>
                        {isOwn ? 'You' : peerName}
                      </Text>
                      <Text style={styles.time}>{formatMessageTime(message.created_at)}</Text>
                    </View>
                    <Text style={styles.preview} numberOfLines={3}>
                      {preview}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = createThemedStyles(() => ({
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.65)' },
  backdrop: StyleSheet.absoluteFill,
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    borderColor: colors.border,
    borderBottomWidth: 0,
    maxHeight: '80%',
    paddingHorizontal: 14,
    overflow: 'hidden',
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 12 },
  title: { flex: 1, fontSize: 17, fontWeight: '800', color: colors.text },
  closeButton: {
    width: 30,
    height: 30,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  list: { flexGrow: 0, flexShrink: 1 },
  item: {
    backgroundColor: colors.background,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    gap: 5,
    marginBottom: 8,
  },
  itemTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sender: { fontSize: 12, fontWeight: '700', color: colors.primaryText },
  time: { fontSize: 11, color: colors.textMuted },
  preview: { fontSize: 14, color: colors.text, lineHeight: 20 },
  empty: { alignItems: 'center', paddingVertical: 36, gap: 8 },
  emptyText: { fontSize: 15, fontWeight: '700', color: colors.text },
  emptyHint: { fontSize: 12.5, color: colors.textMuted, textAlign: 'center', paddingHorizontal: 24 },
  pressed: { opacity: 0.7 },
}));
