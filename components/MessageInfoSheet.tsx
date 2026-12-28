import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { formatMessageInfoTime } from '../lib/format';
import { parseMessageContent } from '../lib/messageContent';
import { QUICK_REACTIONS } from '../lib/chatService';
import { colors, radius, createThemedStyles } from '../lib/theme';
import type { UIMessage } from '../lib/types';
import { useModalSafeArea } from '../lib/useModalSafeArea';

export interface MessageInfoSheetProps {
  visible: boolean;
  message: UIMessage | null;
  isOwn: boolean;
  senderName: string;
  isPinned: boolean;
  isStarred: boolean;
  canEdit: boolean;
  showBlueTicks: boolean;
  onClose: () => void;
  onTogglePin: (message: UIMessage) => void;
  onToggleStar: (message: UIMessage) => void;
  onCopy: (message: UIMessage) => void;
  onTranslate: (message: UIMessage) => void;
  onForward: (message: UIMessage) => void;
  onReply: (message: UIMessage) => void;
  onEdit: (message: UIMessage) => void;
  onDeleteForMe: (message: UIMessage) => void;
  onDeleteForEveryone: (message: UIMessage) => void;
  onViewImage: (message: UIMessage) => void;
  onReact: (message: UIMessage, emoji: string) => void;
}

interface ActionDef {
  key: string;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
  danger?: boolean;
  highlight?: boolean;
}

/** Popup shown when the user taps a message: details + pin/star/copy/translate & more. */
export function MessageInfoSheet({
  visible,
  message,
  isOwn,
  senderName,
  isPinned,
  isStarred,
  canEdit,
  showBlueTicks,
  onClose,
  onTogglePin,
  onToggleStar,
  onCopy,
  onTranslate,
  onForward,
  onReply,
  onEdit,
  onDeleteForMe,
  onDeleteForEveryone,
  onViewImage,
  onReact,
}: MessageInfoSheetProps) {
  if (!message) return null;

  const parsed = parseMessageContent(message.content);
  const isDeleted = parsed.isDeleted;
  const hasText = !isDeleted && parsed.text.trim().length > 0;
  const hasImage = !isDeleted && message.media_type === 'image' && message.media_url != null;
  const statusLabel = !isOwn
    ? 'Received'
    : message.localState === 'sending'
      ? 'Sending…'
      : message.localState === 'pending'
        ? 'Waiting for network'
        : message.status === 'read' && showBlueTicks
          ? 'Read'
          : message.status === 'delivered' || message.status === 'read'
            ? 'Delivered'
            : 'Sent';

  const actions: ActionDef[] = [];
  if (!isDeleted && !message.localState) {
    actions.push(
      {
        key: 'pin',
        label: isPinned ? 'Unpin' : 'Pin',
        icon: isPinned ? 'pin' : 'pin-outline',
        onPress: () => onTogglePin(message),
        highlight: isPinned,
      },
      {
        key: 'star',
        label: isStarred ? 'Remove star' : 'Star',
        icon: isStarred ? 'star' : 'star-outline',
        onPress: () => onToggleStar(message),
        highlight: isStarred,
      },
      {
        key: 'copy',
        label: 'Copy',
        icon: 'copy-outline',
        onPress: () => onCopy(message),
      },
      {
        key: 'translate',
        label: 'Translate',
        icon: 'language-outline',
        onPress: () => onTranslate(message),
      },
      {
        key: 'forward',
        label: 'Forward',
        icon: 'arrow-forward-outline',
        onPress: () => onForward(message),
      },
      {
        key: 'reply',
        label: 'Reply',
        icon: 'arrow-undo-outline',
        onPress: () => onReply(message),
      },
    );
    if (hasImage) {
      actions.push({
        key: 'view',
        label: 'View photo',
        icon: 'image-outline',
        onPress: () => onViewImage(message),
      });
    }
    if (canEdit) {
      actions.push({
        key: 'edit',
        label: 'Edit',
        icon: 'create-outline',
        onPress: () => onEdit(message),
      });
    }
  }
  actions.push({
    key: 'delete-me',
    label: 'Delete for Me',
    icon: 'eye-off-outline',
    onPress: () => onDeleteForMe(message),
    danger: true,
  });
  if (isOwn && !isDeleted && !message.localState) {
    actions.push({
      key: 'delete-all',
      label: 'Delete for Everyone',
      icon: 'trash-outline',
      onPress: () => onDeleteForEveryone(message),
      danger: true,
    });
  }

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
          style={styles.backdrop}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close message info"
        />
        <View style={[styles.sheet, { paddingBottom: safeArea.bottom + 14 }]}>
          <View style={styles.handle} />
          <View style={styles.sheetHeader}>
            <Ionicons name="information-circle-outline" size={20} color={colors.primaryText} />
            <Text style={styles.sheetTitle} maxFontSizeMultiplier={1.1}>Message info</Text>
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

          {/* Details */}
          <View style={styles.infoCard}>
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel} maxFontSizeMultiplier={1}>From</Text>
              <Text style={styles.infoValue} maxFontSizeMultiplier={1.1}>{senderName}</Text>
            </View>
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel} maxFontSizeMultiplier={1}>Time</Text>
              <Text style={styles.infoValue} maxFontSizeMultiplier={1.1}>{formatMessageInfoTime(message.created_at)}</Text>
            </View>
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel} maxFontSizeMultiplier={1}>Status</Text>
              <Text style={styles.infoValue} maxFontSizeMultiplier={1.1}>{statusLabel}</Text>
            </View>
            {parsed.text.trim().length > 0 && !isDeleted ? (
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel} maxFontSizeMultiplier={1}>Message</Text>
                <Text style={[styles.infoValue, styles.infoMessage]} numberOfLines={4} maxFontSizeMultiplier={1.1}>
                  {parsed.text.trim()}
                </Text>
              </View>
            ) : null}
            {!isDeleted && message.media_type === 'image' ? (
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel} maxFontSizeMultiplier={1}>Attachment</Text>
                <Text style={styles.infoValue} maxFontSizeMultiplier={1.1}>🖼️ Photo</Text>
              </View>
            ) : null}
            {!isDeleted && message.media_type === 'video' ? (
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel} maxFontSizeMultiplier={1}>Attachment</Text>
                <Text style={styles.infoValue} maxFontSizeMultiplier={1.1}>🎬 Video</Text>
              </View>
            ) : null}
            {message.is_edited && !isDeleted ? (
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel} maxFontSizeMultiplier={1}>Edited</Text>
                <Text style={styles.infoValue} maxFontSizeMultiplier={1.1}>{formatMessageInfoTime(message.edited_at ?? message.created_at)}</Text>
              </View>
            ) : null}
          </View>

          {/* Quick reactions */}
          {!isDeleted && !message.localState ? (
            <View style={styles.reactionStrip}>
              {QUICK_REACTIONS.map((emoji) => (
                <Pressable
                  key={emoji}
                  style={styles.emojiButton}
                  onPress={() => onReact(message, emoji)}
                  accessibilityRole="button"
                  accessibilityLabel={`React ${emoji}`}
                >
                  <Text style={styles.emojiText}>{emoji}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}

          <ScrollView style={styles.actionsScroll} keyboardShouldPersistTaps="handled">
            <View style={styles.actionGrid}>
              {actions.map((action) => (
                <Pressable
                  key={action.key}
                  style={({ pressed }) => [
                    styles.actionTile,
                    pressed && styles.pressed,
                    action.highlight && styles.actionTileHighlight,
                  ]}
                  onPress={action.onPress}
                  accessibilityRole="button"
                >
                  <Ionicons
                    name={action.icon}
                    size={20}
                    color={action.danger ? colors.danger : action.highlight ? colors.warning : colors.primaryText}
                  />
                  <Text
                    style={[
                      styles.actionLabel,
                      action.danger && styles.actionLabelDanger,
                      action.highlight && styles.actionLabelHighlight,
                    ]}
                    numberOfLines={1}
                    maxFontSizeMultiplier={1}
                    adjustsFontSizeToFit
                  >
                    {action.label}
                  </Text>
                </Pressable>
              ))}
            </View>
          </ScrollView>

          <Pressable
            style={({ pressed }) => [styles.cancelButton, pressed && styles.pressed]}
            onPress={onClose}
            accessibilityRole="button"
          >
            <Text style={styles.cancelText}>Close</Text>
          </Pressable>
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
    paddingHorizontal: 14,
    maxHeight: '90%',
    overflow: 'hidden',
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.border,
    alignSelf: 'center',
    marginTop: 8,
    marginBottom: 6,
  },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
  sheetTitle: { flex: 1, fontSize: 16, fontWeight: '800', color: colors.text },
  closeButton: {
    width: 30,
    height: 30,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoCard: {
    backgroundColor: colors.background,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    gap: 8,
    marginBottom: 10,
  },
  infoRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  infoLabel: { width: 72, fontSize: 12, fontWeight: '700', color: colors.textMuted },
  infoValue: { flex: 1, fontSize: 13, color: colors.text, lineHeight: 18 },
  infoMessage: { fontStyle: 'italic' },
  reactionStrip: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  emojiButton: {
    flex: 1,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emojiText: { fontSize: 20 },
  actionsScroll: { flexGrow: 0, flexShrink: 1 },
  actionGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 },
  actionTile: {
    width: '30.6%',
    minHeight: 68,
    borderRadius: radius.md,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 4,
  },
  actionTileHighlight: { borderColor: 'rgba(251, 191, 36, 0.45)' },
  actionLabel: { fontSize: 12, fontWeight: '600', color: colors.text, textAlign: 'center' },
  actionLabelDanger: { color: colors.danger },
  actionLabelHighlight: { color: colors.warning },
  pressed: { opacity: 0.7 },
  cancelButton: {
    paddingVertical: 13,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
  },
  cancelText: { fontSize: 15, fontWeight: '700', color: colors.textMuted },
}));
