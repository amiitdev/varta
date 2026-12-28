import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Avatar } from '../../components/Avatar';
import { getRequestStatus, lookupInviteCode, type InviteLookupResult } from '../../lib/chatRequests';
import { colors, radius, createThemedStyles } from '../../lib/theme';
import { useTheme } from '../../lib/ThemeContext';
import { supabase } from '../../lib/supabase';

export default function InviteScreen() {
  useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ code?: string | string[] }>();
  const rawCode = Array.isArray(params.code) ? params.code[0] : params.code;
  const code = (rawCode ?? '').trim();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [user, setUser] = useState<InviteLookupResult | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [myId, setMyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setUser(null);
    setStatusNote(null);
    try {
      const { data } = await supabase.auth.getSession();
      const me = data.session?.user.id ?? null;
      setMyId(me);
      const found = await lookupInviteCode(code);
      if (!found) {
        setError('This invite code is invalid, expired, or belongs to a blocked account.');
        return;
      }
      setUser(found);
      if (me && found.id === me) {
        setStatusNote('This is your own invite code.');
        return;
      }
      const state = await getRequestStatus(found.id);
      const name = found.display_name?.trim() || found.username || 'Varta user';
      if (state.status === 'accepted') {
        setStatusNote(`You and ${name} are already connected.`);
      } else if (state.status === 'pending_outgoing') {
        setStatusNote(`You already sent ${name} a chat request.`);
      } else if (state.status === 'pending_incoming') {
        setStatusNote(`${name} sent you a chat request — open Message Requests to respond.`);
      } else if (state.status === 'declined') {
        setStatusNote(
          state.cooldownUntil && Date.parse(state.cooldownUntil) > Date.now()
            ? 'A previous chat request was declined. You can request again after 24 hours.'
            : 'A previous chat request was declined.',
        );
      }
    } catch (unexpected) {
      setError(unexpected instanceof Error ? unexpected.message : 'Could not look up this invite.');
    } finally {
      setLoading(false);
    }
  }, [code]);

  useEffect(() => {
    void load();
  }, [load]);

  function goBack() {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)');
  }

  const name = user ? user.display_name?.trim() || user.username || 'Varta user' : 'Varta user';
  const isOwn = Boolean(user && myId && user.id === myId);
  const alreadyAccepted = statusNote?.includes('already connected');

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable
          onPress={goBack}
          style={({ pressed }) => [styles.backButton, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          hitSlop={8}
        >
          <Ionicons name="arrow-back" size={22} color={colors.text} />
        </Pressable>
        <Text style={styles.headerTitle}>Invite</Text>
        <View style={styles.backButton} />
      </View>

      <View style={styles.body}>
        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator size="large" color={colors.primaryText} />
            <Text style={styles.muted}>Looking up invite code…</Text>
          </View>
        ) : error || !user ? (
          <View style={styles.center}>
            <View style={styles.iconBox}>
              <Ionicons name="person-remove-outline" size={34} color={colors.danger} />
            </View>
            <Text style={styles.title}>Invite unavailable</Text>
            <Text style={styles.muted}>{error ?? 'This invite code could not be found.'}</Text>
            <Pressable
              style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}
              onPress={goBack}
              accessibilityRole="button"
            >
              <Text style={styles.primaryButtonText}>Back to Chats</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.card}>
            <Avatar name={name} uri={user.avatar_url} size={84} />
            <Text style={styles.title}>{name}</Text>
            {user.username ? <Text style={styles.username}>@{user.username}</Text> : null}
            <Text style={styles.muted}>
              {isOwn
                ? 'Share this code with someone to let them send you a chat request.'
                : `${name} shared their Varta invite code with you.`}
            </Text>
            {statusNote ? (
              <View style={styles.noteBox}>
                <Ionicons name="information-circle-outline" size={17} color={colors.primaryText} />
                <Text style={styles.noteText}>{statusNote}</Text>
              </View>
            ) : null}
            {!isOwn ? (
              <Pressable
                style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}
                onPress={() =>
                  router.replace({
                    pathname: '/chat/[userId]',
                    params: { userId: user.id, via: 'invite' },
                  })
                }
                accessibilityRole="button"
              >
                <Ionicons name="chatbubble-ellipses-outline" size={18} color={colors.textOnPrimary} />
                <Text style={styles.primaryButtonText}>
                  {alreadyAccepted ? 'Open chat' : 'Send chat request'}
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
              onPress={goBack}
              accessibilityRole="button"
            >
              <Text style={styles.secondaryButtonText}>Not now</Text>
            </Pressable>
          </View>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = createThemedStyles(() => ({
  safeArea: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
    paddingVertical: 10,
  },
  backButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { fontSize: 17, fontWeight: '700', color: colors.text },
  pressed: { opacity: 0.7 },
  body: { flex: 1, justifyContent: 'center', paddingHorizontal: 24 },
  center: { alignItems: 'center', gap: 14 },
  iconBox: {
    width: 76,
    height: 76,
    borderRadius: radius.lg,
    backgroundColor: colors.dangerSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    alignItems: 'center',
    gap: 12,
    padding: 24,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  title: { fontSize: 21, fontWeight: '800', color: colors.text, textAlign: 'center' },
  username: { fontSize: 14, color: colors.primaryText },
  muted: { fontSize: 14, lineHeight: 20, color: colors.textMuted, textAlign: 'center' },
  noteBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: radius.md,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.border,
  },
  noteText: { flex: 1, fontSize: 13, lineHeight: 18, color: colors.text },
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 6,
    paddingVertical: 13,
    paddingHorizontal: 20,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  primaryButtonText: { fontSize: 15, fontWeight: '700', color: colors.textOnPrimary },
  secondaryButton: { paddingVertical: 10, paddingHorizontal: 16 },
  secondaryButtonText: { fontSize: 14, fontWeight: '600', color: colors.textMuted },
}));
