import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  SectionList,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Avatar } from '../../components/Avatar';
import { ProfilePhotoModal } from '../../components/ProfilePhotoModal';
import { showAlert } from '../../lib/alert';
import { useCall } from '../../lib/CallContext';
import { callKindLabel, formatCallDuration, type CallKind, type CallRow } from '../../lib/calls';
import { formatListTime, profileDisplayName } from '../../lib/format';
import { useResponsiveLayout } from '../../lib/layout';
import { visibleAvatarUri } from '../../lib/privacy';
import { withProfileSource } from '../../lib/profiles';
import { supabase } from '../../lib/supabase';
import { colors, createThemedStyles, radius } from '../../lib/theme';
import type { Profile } from '../../lib/types';
import { useTheme } from '../../lib/ThemeContext';

type CallCategory = 'missed' | 'incoming' | 'outgoing';

interface CallItem {
  call: CallRow;
  peer: Profile | null;
}

interface CallSection {
  key: CallCategory;
  title: string;
  subtitle: string;
  data: CallItem[];
}

const CATEGORY_META: Record<
  CallCategory,
  { title: string; subtitle: string; icon: keyof typeof Ionicons.glyphMap }
> = {
  missed: {
    title: 'Missed',
    subtitle: 'Calls you missed or did not connect',
    icon: 'call-outline',
  },
  incoming: {
    title: 'Incoming',
    subtitle: 'Calls you received',
    icon: 'arrow-down',
  },
  outgoing: {
    title: 'Outgoing',
    subtitle: 'Calls you started',
    icon: 'arrow-up',
  },
};

function categorizeCall(call: CallRow, me: string): CallCategory {
  const isCaller = call.caller_id === me;
  if (call.status === 'ended' || call.status === 'accepted') {
    return isCaller ? 'outgoing' : 'incoming';
  }
  if (call.status === 'ringing') {
    return isCaller ? 'outgoing' : 'incoming';
  }
  // cancelled / missed / declined / declined_busy -> didn't connect
  return 'missed';
}

function callDurationSeconds(call: CallRow): number | null {
  if (!call.answered_at) return null;
  const endMs = call.ended_at ? Date.parse(call.ended_at) : Date.now();
  const startMs = Date.parse(call.answered_at);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) return null;
  return Math.round((endMs - startMs) / 1000);
}

function callStatusLabel(call: CallRow, me: string): string {
  const isCaller = call.caller_id === me;
  switch (call.status) {
    case 'missed':
      return isCaller ? 'No answer' : 'Missed';
    case 'cancelled':
      return isCaller ? 'Cancelled' : 'Missed';
    case 'declined':
      return isCaller ? 'Declined' : 'Declined';
    case 'declined_busy':
      return isCaller ? 'Busy' : 'Declined';
    case 'ringing':
      return isCaller ? 'Ringing…' : 'Incoming…';
    case 'accepted':
    case 'ended': {
      const seconds = callDurationSeconds(call);
      return seconds != null ? formatCallDuration(seconds) : 'Ended';
    }
    default:
      return 'Ended';
  }
}

export default function CallsScreen() {
  useTheme();
  const { horizontalPadding } = useResponsiveLayout();
  const { startOutgoingCall } = useCall();
  const [me, setMe] = useState<string | null>(null);
  const [sections, setSections] = useState<CallSection[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [startingId, setStartingId] = useState<string | null>(null);
  const [viewingProfile, setViewingProfile] = useState<Profile | null>(null);
  const hasLoadedRef = useRef(false);

  const load = useCallback(async (showSpinner: boolean) => {
    if (showSpinner) setLoading(true);
    setError(null);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const user = session?.user;
      if (!user) {
        setMe(null);
        setSections([]);
        return;
      }
      setMe(user.id);

      const { data: callsData, error: callsError } = await supabase
        .from('calls')
        .select('*')
        .or(`caller_id.eq.${user.id},callee_id.eq.${user.id}`)
        .order('created_at', { ascending: false })
        .limit(200);
      if (callsError) throw callsError;

      const rows = (callsData ?? []) as CallRow[];
      const peerIds = Array.from(
        new Set(rows.map((call) => (call.caller_id === user.id ? call.callee_id : call.caller_id))),
      );

      const profileMap = new Map<string, Profile>();
      if (peerIds.length > 0) {
        const { data: profilesData, error: profilesError } = await withProfileSource((table) =>
          supabase.from(table).select('*').in('id', peerIds),
        );
        if (profilesError) throw profilesError;
        for (const profile of (profilesData ?? []) as Profile[]) {
          profileMap.set(profile.id, profile);
        }
      }

      const grouped: Record<CallCategory, CallItem[]> = {
        missed: [],
        incoming: [],
        outgoing: [],
      };
      for (const call of rows) {
        const peerId = call.caller_id === user.id ? call.callee_id : call.caller_id;
        const category = categorizeCall(call, user.id);
        grouped[category].push({ call, peer: profileMap.get(peerId) ?? null });
      }

      const nextSections: CallSection[] = (['missed', 'incoming', 'outgoing'] as CallCategory[])
        .filter((key) => grouped[key].length > 0)
        .map((key) => ({
          key,
          title: CATEGORY_META[key].title,
          subtitle: CATEGORY_META[key].subtitle,
          data: grouped[key],
        }));

      setSections(nextSections);
      hasLoadedRef.current = true;
    } catch (unexpected) {
      const message =
        unexpected instanceof Error ? unexpected.message : 'Failed to load call history.';
      const hint = /relation .*calls|does not exist|schema cache/i.test(message)
        ? ' Run supabase_calls_migration.sql in the Supabase SQL Editor.'
        : '';
      setError(`${message}${hint}`);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load(!hasLoadedRef.current);
    }, [load]),
  );

  // Live updates whenever a call is created or changes state.
  useEffect(() => {
    if (!me) return;
    let active = true;
    const channel = supabase
      .channel(`calls-history:${me}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'calls', filter: `caller_id=eq.${me}` },
        () => {
          if (active) void load(false);
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'calls', filter: `callee_id=eq.${me}` },
        () => {
          if (active) void load(false);
        },
      )
      .subscribe();
    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [me, load]);

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void load(false);
  }, [load]);

  async function callBack(item: CallItem) {
    if (!item.peer || startingId) return;
    const kind: CallKind = item.call.kind;
    setStartingId(item.call.id);
    try {
      await startOutgoingCall(item.peer.id, kind);
    } catch (unexpected) {
      showAlert(
        'Could not start call',
        unexpected instanceof Error ? unexpected.message : 'Please try again.',
      );
    } finally {
      setStartingId(null);
    }
  }

  const totalCalls = sections.reduce((sum, section) => sum + section.data.length, 0);

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <View style={[styles.header, { paddingHorizontal: horizontalPadding }]}>
        <View style={styles.headerText}>
          <Text style={styles.title} maxFontSizeMultiplier={1.1}>Calls</Text>
          <Text style={styles.subtitle} maxFontSizeMultiplier={1.1}>Voice & video call history</Text>
        </View>
        <View style={styles.headerIcon}>
          <Ionicons name="time-outline" size={22} color={colors.textMuted} />
        </View>
      </View>

      {error ? (
        <View style={[styles.errorBanner, { marginHorizontal: horizontalPadding }]}>
          <Ionicons name="alert-circle" size={18} color={colors.danger} />
          <Text style={styles.errorText}>{error}</Text>
          <Pressable onPress={() => void load(true)} hitSlop={8}>
            <Text style={styles.retryText}>Retry</Text>
          </Pressable>
        </View>
      ) : null}

      {loading && totalCalls === 0 ? (
        <View style={styles.centerState}>
          <ActivityIndicator size="large" color={colors.primaryText} />
          <Text style={styles.centerStateText}>Loading call history…</Text>
        </View>
      ) : (
        <SectionList
          sections={sections}
          keyExtractor={(item) => item.call.id}
          stickySectionHeadersEnabled={false}
          contentContainerStyle={[
            totalCalls === 0 ? styles.emptyListContent : styles.listContent,
            { paddingHorizontal: horizontalPadding },
          ]}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              tintColor={colors.primaryText}
              colors={[colors.primaryText]}
              progressBackgroundColor={colors.surfaceRaised}
            />
          }
          renderSectionHeader={({ section }) => {
            const meta = CATEGORY_META[section.key as CallCategory];
            return (
              <View style={styles.sectionHeader}>
                <View
                  style={[
                    styles.sectionIcon,
                    section.key === 'missed' && styles.sectionIconMissed,
                  ]}
                >
                  <Ionicons
                    name={meta.icon}
                    size={15}
                    color={section.key === 'missed' ? colors.danger : colors.primaryText}
                  />
                </View>
                <View style={styles.sectionHeaderText}>
                  <Text
                    style={[
                      styles.sectionTitle,
                      section.key === 'missed' && styles.sectionTitleMissed,
                    ]}
                  >
                    {section.title}
                  </Text>
                  <Text style={styles.sectionSubtitle}>{section.subtitle}</Text>
                </View>
                <View style={styles.countBadge}>
                  <Text style={styles.countBadgeText}>{section.data.length}</Text>
                </View>
              </View>
            );
          }}
          renderItem={({ item }) => {
            const name = profileDisplayName(item.peer);
            const isMissed = categorizeCall(item.call, me ?? '') === 'missed';
            const isCaller = item.call.caller_id === me;
            const isVideo = item.call.kind === 'video';
            const isStarting = startingId === item.call.id;
            return (
              <Pressable
                style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                onPress={() => void callBack(item)}
                disabled={!item.peer || isStarting}
                accessibilityRole="button"
                accessibilityLabel={`Call ${name} back`}
              >
                <Avatar
                  name={name}
                  uri={visibleAvatarUri(me, item.peer ?? { id: '' })}
                  size={52}
                  onPress={() => setViewingProfile(item.peer)}
                />
                <View style={styles.rowBody}>
                  <Text
                    style={[styles.name, isMissed && styles.nameMissed]}
                    numberOfLines={1}
                    maxFontSizeMultiplier={1.2}
                  >
                    {name}
                  </Text>
                  <View style={styles.rowMetaLine}>
                    <Ionicons
                      name={isCaller ? 'arrow-up' : 'arrow-down'}
                      size={13}
                      color={isMissed ? colors.danger : colors.success}
                    />
                    <Text
                      style={[styles.meta, isMissed && styles.metaMissed]}
                      numberOfLines={1}
                      maxFontSizeMultiplier={1.1}
                    >
                      {callStatusLabel(item.call, me ?? '')}
                      {' · '}
                      {callKindLabel(item.call.kind)}
                    </Text>
                  </View>
                </View>
                <View style={styles.rowRight}>
                  <Text style={styles.time} maxFontSizeMultiplier={1.1}>{formatListTime(item.call.created_at)}</Text>
                  <View style={styles.callBackButton}>
                    {isStarting ? (
                      <ActivityIndicator size="small" color={colors.primaryText} />
                    ) : (
                      <Ionicons
                        name={isVideo ? 'videocam' : 'call'}
                        size={18}
                        color={colors.primaryText}
                      />
                    )}
                  </View>
                </View>
              </Pressable>
            );
          }}
          ListEmptyComponent={
            <View style={styles.centerState}>
              <View style={styles.emptyIcon}>
                <Ionicons name="call-outline" size={34} color={colors.primaryText} />
              </View>
              <Text style={styles.emptyTitle}>No calls yet</Text>
              <Text style={styles.centerStateText}>
                Start a voice or video call from any chat — your history will show up here in
                Missed, Incoming and Outgoing sections.
              </Text>
            </View>
          }
        />
      )}

      <ProfilePhotoModal
        visible={viewingProfile != null}
        profile={viewingProfile}
        avatarUri={viewingProfile ? visibleAvatarUri(me, viewingProfile) : null}
        onClose={() => setViewingProfile(null)}
      />
    </SafeAreaView>
  );
}

const styles = createThemedStyles(() => ({
  safeArea: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 8,
    paddingBottom: 14,
    gap: 12,
  },
  headerText: { flex: 1 },
  title: { fontSize: 24, fontWeight: '800', color: colors.text, letterSpacing: -0.5 },
  subtitle: { marginTop: 2, fontSize: 13, color: colors.textMuted },
  headerIcon: {
    width: 38,
    height: 38,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 10,
    padding: 12,
    borderRadius: radius.md,
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.25)',
  },
  errorText: { flex: 1, fontSize: 13, color: colors.danger },
  retryText: { fontSize: 13, fontWeight: '700', color: colors.danger },
  listContent: { paddingBottom: 28 },
  emptyListContent: { flexGrow: 1, justifyContent: 'center' },
  centerState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
    paddingHorizontal: 16,
    gap: 12,
  },
  centerStateText: { fontSize: 14, lineHeight: 20, color: colors.textMuted, textAlign: 'center' },
  emptyIcon: {
    width: 72,
    height: 72,
    borderRadius: 24,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 16,
    marginBottom: 8,
    paddingHorizontal: 2,
  },
  sectionIcon: {
    width: 30,
    height: 30,
    borderRadius: radius.sm,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionIconMissed: {
    backgroundColor: colors.dangerSoft,
    borderColor: 'rgba(248,113,113,0.25)',
  },
  sectionHeaderText: { flex: 1 },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: colors.primaryText,
  },
  sectionTitleMissed: { color: colors.danger },
  sectionSubtitle: { fontSize: 11.5, color: colors.textMuted, marginTop: 1 },
  countBadge: {
    minWidth: 26,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
  },
  countBadgeText: { fontSize: 12, fontWeight: '700', color: colors.textMuted },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  rowPressed: { backgroundColor: colors.primarySoft },
  rowBody: { flex: 1, gap: 5 },
  name: { fontSize: 15.5, fontWeight: '700', color: colors.text },
  nameMissed: { color: colors.danger },
  rowMetaLine: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  meta: { flex: 1, fontSize: 12.5, color: colors.textMuted },
  metaMissed: { color: colors.danger },
  rowRight: { alignItems: 'flex-end', gap: 6 },
  time: { fontSize: 11.5, color: colors.textMuted },
  callBackButton: {
    width: 34,
    height: 34,
    borderRadius: radius.pill,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
}));
