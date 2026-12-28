import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Avatar } from './Avatar';
import { showAlert } from '../lib/alert';
import { fetchMyBlockedIds, isKnownBlocked } from '../lib/blocks';
import { formatLastSeen, profileDisplayName } from '../lib/format';
import { visibleAvatarUri } from '../lib/privacy';
import { withProfileSource } from '../lib/profiles';
import { supabase } from '../lib/supabase';
import { colors, radius, createThemedStyles } from '../lib/theme';
import type { Profile } from '../lib/types';
import { useTheme } from '../lib/ThemeContext';

interface ForwardSheetProps {
  visible: boolean;
  me: string | null;
  onClose: () => void;
  onSend: (recipientIds: string[]) => Promise<void>;
}

/** WhatsApp-style contact picker shown when forwarding a message. */
export function ForwardSheet({ visible, me, onClose, onSend }: ForwardSheetProps) {
  useTheme();
  const [contacts, setContacts] = useState<Profile[]>([]);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!me) return;
    setLoading(true);
    setError(null);
    try {
      const [profilesResult, blocked] = await Promise.all([
        withProfileSource((table) =>
          supabaseSelectProfiles(table),
        ),
        fetchMyBlockedIds(me),
      ]);
      if (profilesResult.error) throw profilesResult.error;
      const blockedSet = new Set(blocked);
      const list = ((profilesResult.data ?? []) as Profile[])
        .filter((profile) => profile.id !== me && !blockedSet.has(profile.id) && !isKnownBlocked(profile.id))
        .sort((a, b) => profileDisplayName(a).localeCompare(profileDisplayName(b)));
      setContacts(list);
    } catch (unexpected) {
      setError(unexpected instanceof Error ? unexpected.message : 'Could not load contacts.');
    } finally {
      setLoading(false);
    }
  }, [me]);

  useEffect(() => {
    if (visible) {
      setQuery('');
      setSelected([]);
      void load();
    }
  }, [visible, load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (profile) =>
        profileDisplayName(profile).toLowerCase().includes(q) ||
        (profile.email ?? '').toLowerCase().includes(q),
    );
  }, [contacts, query]);

  function toggle(id: string) {
    setSelected((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  async function handleSend() {
    if (selected.length === 0 || sending) return;
    setSending(true);
    try {
      await onSend(selected);
      setSelected([]);
      onClose();
    } catch (unexpected) {
      showAlert(
        'Could not forward message',
        unexpected instanceof Error ? unexpected.message : 'Please try again.',
      );
    } finally {
      setSending(false);
    }
  }

  return (
    <Modal
      visible={visible}
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
        <View style={styles.header}>
          <Pressable
            style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Close forward screen"
            hitSlop={6}
          >
            <Ionicons name="arrow-back" size={22} color={colors.text} />
          </Pressable>
          <View style={styles.headerText}>
            <Text style={styles.headerTitle} maxFontSizeMultiplier={1.1}>Forward to…</Text>
            {selected.length > 0 ? (
              <Text style={styles.headerSubtitle} maxFontSizeMultiplier={1}>
                {selected.length} {selected.length === 1 ? 'contact' : 'contacts'} selected
              </Text>
            ) : null}
          </View>
          {selected.length > 0 ? (
            <Pressable
              style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
              onPress={() => setSelected([])}
              accessibilityRole="button"
              accessibilityLabel="Clear selection"
              hitSlop={6}
            >
              <Ionicons name="close" size={20} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>

        <View style={styles.searchWrap}>
          <Ionicons name="search-outline" size={18} color={colors.textMuted} />
          <TextInput
            style={styles.searchInput}
            value={query}
            onChangeText={setQuery}
            placeholder="Search contacts"
            placeholderTextColor={colors.textMuted}
            autoCorrect={false}
            maxFontSizeMultiplier={1.1}
          />
          {query.length > 0 ? (
            <Pressable onPress={() => setQuery('')} hitSlop={8} accessibilityRole="button" accessibilityLabel="Clear search">
              <Ionicons name="close-circle" size={17} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>

        {loading ? (
          <View style={styles.centerState}>
            <ActivityIndicator size="small" color={colors.primaryText} />
          </View>
        ) : error ? (
          <View style={styles.centerState}>
            <Ionicons name="alert-circle-outline" size={32} color={colors.danger} />
            <Text style={styles.emptyText}>{error}</Text>
            <Pressable style={styles.retryButton} onPress={() => void load()}>
              <Text style={styles.retryText}>Retry</Text>
            </Pressable>
          </View>
        ) : filtered.length === 0 ? (
          <View style={styles.centerState}>
            <Ionicons name="people-outline" size={36} color={colors.textMuted} />
            <Text style={styles.emptyText}>
              {contacts.length === 0
                ? 'No contacts available to forward to yet.'
                : 'No matching contacts'}
            </Text>
          </View>
        ) : (
          <FlatList
            data={filtered}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.listContent}
            renderItem={({ item }) => {
              const name = profileDisplayName(item);
              const checked = selected.includes(item.id);
              return (
                <Pressable
                  style={({ pressed }) => [styles.row, pressed && styles.pressed]}
                  onPress={() => toggle(item.id)}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked }}
                  accessibilityLabel={`Forward to ${name}`}
                >
                  <Avatar name={name} uri={visibleAvatarUri(me, item)} size={48} />
                  <View style={styles.rowBody}>
                    <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={1.2}>{name}</Text>
                    <Text style={styles.status} numberOfLines={1} maxFontSizeMultiplier={1.1}>
                      {formatLastSeen(item.last_seen_at, item.hide_last_seen === true)}
                    </Text>
                  </View>
                  <View style={[styles.checkCircle, checked && styles.checkCircleActive]}>
                    {checked ? (
                      <Ionicons name="checkmark" size={16} color={colors.textOnPrimary} />
                    ) : null}
                  </View>
                </Pressable>
              );
            }}
          />
        )}

        <View style={styles.footer}>
          <Pressable
            style={({ pressed }) => [
              styles.sendButton,
              selected.length === 0 && styles.sendDisabled,
              pressed && styles.pressed,
            ]}
            onPress={() => void handleSend()}
            disabled={selected.length === 0 || sending}
            accessibilityRole="button"
            accessibilityLabel="Send forwarded message"
          >
            {sending ? (
              <ActivityIndicator size="small" color={colors.textOnPrimary} />
            ) : (
              <>
                <Ionicons name="arrow-forward" size={18} color={colors.textOnPrimary} />
                <Text style={styles.sendText}>
                  {selected.length > 0 ? `Send to ${selected.length}` : 'Select contacts'}
                </Text>
              </>
            )}
          </Pressable>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

function supabaseSelectProfiles(table: 'profile_directory' | 'profiles') {
  return supabase.from(table).select('*');
}

const styles = createThemedStyles(() => ({
  safeArea: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  headerText: { flex: 1 },
  headerTitle: { fontSize: 18, fontWeight: '800', color: colors.text },
  headerSubtitle: { fontSize: 12, color: colors.primaryText, marginTop: 2 },
  iconButton: {
    width: 40,
    height: 40,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.7 },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    height: 44,
    marginHorizontal: 14,
    marginVertical: 10,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
  },
  searchInput: { flex: 1, fontSize: 15, color: colors.text, paddingVertical: 0 },
  listContent: { paddingBottom: 12 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  rowBody: { flex: 1, gap: 4 },
  name: { fontSize: 16, fontWeight: '700', color: colors.text },
  status: { fontSize: 12.5, color: colors.textMuted },
  checkCircle: {
    width: 24,
    height: 24,
    borderRadius: radius.pill,
    borderWidth: 2,
    borderColor: colors.textMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkCircleActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  centerState: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 24 },
  emptyText: { fontSize: 14, color: colors.textMuted, textAlign: 'center' },
  retryButton: {
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderRadius: radius.pill,
    backgroundColor: colors.primarySoft,
  },
  retryText: { fontSize: 13, fontWeight: '700', color: colors.primaryText },
  footer: {
    paddingHorizontal: 16,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  sendButton: {
    height: 48,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  sendDisabled: { opacity: 0.45 },
  sendText: { fontSize: 15, fontWeight: '700', color: colors.textOnPrimary },
}));
