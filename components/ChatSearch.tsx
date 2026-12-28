import { ActivityIndicator, FlatList, Pressable, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { formatMessageInfoTime } from '../lib/format';
import { parseMessageContent } from '../lib/messageContent';
import { colors, createThemedStyles, radius } from '../lib/theme';
import type { Message } from '../lib/types';

export interface ChatSearchBarProps {
  query: string;
  onQueryChange: (value: string) => void;
  resultCount: number;
  activeIndex: number;
  loading: boolean;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}

/** WhatsApp-style inline search bar with result navigation. */
export function ChatSearchBar({
  query,
  onQueryChange,
  resultCount,
  activeIndex,
  loading,
  onPrev,
  onNext,
  onClose,
}: ChatSearchBarProps) {
  return (
    <View style={styles.bar}>
      <Pressable
        onPress={onClose}
        style={styles.iconButton}
        accessibilityRole="button"
        accessibilityLabel="Close search"
        hitSlop={8}
      >
        <Ionicons name="arrow-back" size={20} color={colors.text} />
      </Pressable>
      <View style={styles.inputWrap}>
        <Ionicons name="search" size={16} color={colors.textMuted} />
        <TextInput
          style={styles.input}
          value={query}
          onChangeText={onQueryChange}
          placeholder="Search messages…"
          placeholderTextColor={colors.textMuted}
          autoFocus
          returnKeyType="search"
          maxFontSizeMultiplier={1.1}
          selectionColor={colors.primaryText}
          cursorColor={colors.primaryText}
        />
        {loading ? (
          <ActivityIndicator size="small" color={colors.primaryText} />
        ) : query.length > 0 ? (
          <Pressable
            onPress={() => onQueryChange('')}
            style={styles.smallButton}
            accessibilityRole="button"
            accessibilityLabel="Clear search"
            hitSlop={8}
          >
            <Ionicons name="close-circle" size={17} color={colors.textMuted} />
          </Pressable>
        ) : null}
      </View>
      {resultCount > 0 ? (
        <Text style={styles.counter} maxFontSizeMultiplier={1}>
          {`${Math.min(activeIndex + 1, resultCount)}/${resultCount}`}
        </Text>
      ) : null}
      <Pressable
        onPress={onPrev}
        disabled={resultCount === 0}
        style={[styles.iconButton, resultCount === 0 && styles.disabled]}
        accessibilityRole="button"
        accessibilityLabel="Previous result"
      >
        <Ionicons name="chevron-up" size={19} color={colors.text} />
      </Pressable>
      <Pressable
        onPress={onNext}
        disabled={resultCount === 0}
        style={[styles.iconButton, resultCount === 0 && styles.disabled]}
        accessibilityRole="button"
        accessibilityLabel="Next result"
      >
        <Ionicons name="chevron-down" size={19} color={colors.text} />
      </Pressable>
    </View>
  );
}

export interface ChatSearchResultsProps {
  query: string;
  results: Message[];
  loading: boolean;
  myUserId: string | null;
  peerName: string;
  onSelect: (message: Message) => void;
  activeIndex?: number;
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const needle = query.trim();
  if (!needle) return <Text style={styles.resultText} maxFontSizeMultiplier={1.1}>{text}</Text>;

  const lower = text.toLowerCase();
  const target = needle.toLowerCase();
  const parts: Array<{ value: string; match: boolean }> = [];
  let cursor = 0;
  let idx = lower.indexOf(target, cursor);
  while (idx >= 0) {
    if (idx > cursor) parts.push({ value: text.slice(cursor, idx), match: false });
    parts.push({ value: text.slice(idx, idx + target.length), match: true });
    cursor = idx + target.length;
    idx = lower.indexOf(target, cursor);
  }
  if (cursor < text.length) parts.push({ value: text.slice(cursor), match: false });

  return (
    <Text style={styles.resultText} numberOfLines={2} maxFontSizeMultiplier={1.1}>
      {parts.map((part, index) => (
        <Text key={index} style={part.match ? styles.match : undefined}>
          {part.value}
        </Text>
      ))}
    </Text>
  );
}

/** Full result list shown while a search query is active. */
export function ChatSearchResults({
  query,
  results,
  loading,
  myUserId,
  peerName,
  onSelect,
  activeIndex = 0,
}: ChatSearchResultsProps) {
  if (!query.trim()) return null;

  return (
    <View style={styles.resultsContainer}>
      {results.length === 0 && !loading ? (
        <View style={styles.empty}>
          <Ionicons name="search-outline" size={30} color={colors.textMuted} />
          <Text style={styles.emptyTitle} maxFontSizeMultiplier={1.1}>No messages found</Text>
          <Text style={styles.emptyHint} maxFontSizeMultiplier={1}>
            Try a different word or phrase from this chat.
          </Text>
        </View>
      ) : (
        <FlatList
          data={results}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.resultsContent}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            results.length > 0 ? (
              <Text style={styles.resultsHeader} maxFontSizeMultiplier={1}>
                {`${results.length} ${results.length === 1 ? 'result' : 'results'}`}
              </Text>
            ) : undefined
          }
          renderItem={({ item, index }) => {
            const parsed = parseMessageContent(item.content);
            const preview = parsed.isDeleted
              ? '🚫 This message was deleted'
              : parsed.text.trim() ||
                (item.media_type === 'video'
                  ? '🎬 Video'
                  : item.media_type === 'image'
                    ? '🖼️ Photo'
                    : 'Message');
            return (
              <Pressable
                style={({ pressed }) => [
                  styles.resultItem,
                  index === activeIndex && styles.resultItemActive,
                  pressed && styles.pressed,
                ]}
                onPress={() => onSelect(item)}
                accessibilityRole="button"
              >
                <View style={styles.resultTop}>
                  <Text style={styles.sender} maxFontSizeMultiplier={1.1}>
                    {item.sender_id === myUserId ? 'You' : peerName}
                  </Text>
                  <Text style={styles.time} maxFontSizeMultiplier={1}>
                    {formatMessageInfoTime(item.created_at)}
                  </Text>
                </View>
                <HighlightedText text={preview} query={query} />
              </Pressable>
            );
          }}
        />
      )}
    </View>
  );
}

const styles = createThemedStyles(() => ({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 6,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  iconButton: {
    width: 32,
    height: 34,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  smallButton: { padding: 2 },
  inputWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    height: 38,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
  },
  input: { flex: 1, fontSize: 14, color: colors.text, maxFontSizeMultiplier: 1.1 },
  counter: { fontSize: 11, fontWeight: '700', color: colors.textMuted, paddingHorizontal: 2 },
  disabled: { opacity: 0.35 },
  resultsContainer: { flex: 1, backgroundColor: colors.background },
  resultsContent: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 24, gap: 8 },
  resultsHeader: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.textMuted,
    textTransform: 'uppercase',
    marginBottom: 2,
  },
  resultItem: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 4,
  },
  resultTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  sender: { fontSize: 12.5, fontWeight: '700', color: colors.primaryText },
  time: { fontSize: 11, color: colors.textMuted },
  resultItemActive: { borderColor: colors.primaryText },
  resultText: { fontSize: 13.5, lineHeight: 19, color: colors.text },
  match: { backgroundColor: colors.warningSoft, color: colors.warning, fontWeight: '800' },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 32 },
  emptyTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  emptyHint: { fontSize: 12.5, color: colors.textMuted, textAlign: 'center' },
  pressed: { opacity: 0.7 },
}));
