import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Avatar } from '../components/Avatar';
import { confirmAction, showAlert } from '../lib/alert';
import { useResponsiveLayout } from '../lib/layout';
import { supabase } from '../lib/supabase';
import { colors, createThemedStyles, radius } from '../lib/theme';
import { useTheme } from '../lib/ThemeContext';
import { showToast } from '../lib/toast';

type AdminUser = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  createdAt: string | null;
  lastSignInAt: string | null;
  bannedUntil: string | null;
  isAdmin: boolean;
  isSelf: boolean;
};

type ListResponse = {
  users: AdminUser[];
  page: number;
  perPage: number;
  total: number;
  hasMore: boolean;
};

type ActionKind = 'delete' | 'ban' | 'unban' | 'reset' | 'promote' | 'demote';

type Busy = { userId: string; action: ActionKind } | null;

type Access = 'checking' | 'allowed' | 'denied' | 'error';

const PAGE_SIZE = 20;
const ACCESS_HINT = 'Make sure supabase_admin_migration.sql and the admin-users Edge Function are deployed.';

async function callAdmin<T>(body: Record<string, unknown>): Promise<T> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const token = session?.access_token;
  if (!token) throw new Error('You are not signed in.');

  const { data, error } = await supabase.functions.invoke('admin-users', {
    headers: { Authorization: `Bearer ${token}` },
    body,
  });
  if (error) {
    let message = error.message || 'Admin request failed.';
    const context = (error as { context?: Response }).context;
    if (context && typeof context.json === 'function') {
      try {
        const parsed = (await context.clone().json()) as { error?: string };
        if (parsed?.error) message = parsed.error;
      } catch {
        // Keep the SDK error message.
      }
    }
    if (/Failed to send a request|not found|404/i.test(message)) {
      message = `${message} Make sure the admin-users Edge Function is deployed.`;
    }
    throw new Error(message);
  }
  return data as T;
}

function isBanned(user: AdminUser): boolean {
  if (!user.bannedUntil) return false;
  const until = new Date(user.bannedUntil).getTime();
  return !Number.isNaN(until) && until > Date.now();
}

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export default function AdminScreen() {
  useTheme();
  const router = useRouter();
  const { horizontalPadding } = useResponsiveLayout();

  const [access, setAccess] = useState<Access>('checking');
  const [accessError, setAccessError] = useState<string | null>(null);

  const [users, setUsers] = useState<AdminUser[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [query, setQuery] = useState('');
  const [queryInput, setQueryInput] = useState('');

  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);

  const accessCheckedRef = useRef(false);

  const loadList = useCallback(
    async (nextPage: number, nextQuery: string, mode: 'replace' | 'append' | 'refresh') => {
      if (mode === 'refresh') setRefreshing(true);
      else if (mode === 'append') setLoadingMore(true);
      else setLoading(true);
      setError(null);

      try {
        const result = await callAdmin<ListResponse>({
          action: 'list',
          page: nextPage,
          perPage: PAGE_SIZE,
          query: nextQuery || undefined,
        });
        const incoming = Array.isArray(result.users) ? result.users : [];
        setUsers((previous) => (mode === 'append' ? [...previous, ...incoming] : incoming));
        setPage(result.page || nextPage);
        setTotal(typeof result.total === 'number' ? result.total : incoming.length);
        setHasMore(Boolean(result.hasMore));
        setQuery(nextQuery);
      } catch (unexpected) {
        const message = unexpected instanceof Error ? unexpected.message : 'Could not load users.';
        if (mode === 'append') showAlert('Could not load more users', message);
        else setError(message);
      } finally {
        setLoading(false);
        setRefreshing(false);
        setLoadingMore(false);
      }
    },
    [],
  );

  const checkAccess = useCallback(async () => {
    setAccessError(null);
    try {
      const { data, error: rpcError } = await supabase.rpc('is_admin');
      if (rpcError) {
        const hint = /does not exist|schema cache|Could not find the function/i.test(rpcError.message)
          ? ` ${ACCESS_HINT}`
          : '';
        setAccessError(`${rpcError.message}${hint}`);
        setAccess('error');
        return;
      }
      if (data !== true) {
        setAccess('denied');
        return;
      }
      setAccess('allowed');
      await loadList(1, '', 'replace');
    } catch (unexpected) {
      setAccessError(
        unexpected instanceof Error ? unexpected.message : 'Could not verify admin access.',
      );
      setAccess('error');
    }
  }, [loadList]);

  useFocusEffect(
    useCallback(() => {
      if (accessCheckedRef.current) return;
      accessCheckedRef.current = true;
      void checkAccess();
    }, [checkAccess]),
  );

  function applySearch() {
    if (loading) return;
    void loadList(1, queryInput.trim(), 'replace');
  }

  function clearSearch() {
    setQueryInput('');
    if (loading) return;
    void loadList(1, '', 'replace');
  }

  function loadMore() {
    if (loadingMore || loading || refreshing || !hasMore) return;
    void loadList(page + 1, query, 'append');
  }

  async function runAction(user: AdminUser, action: ActionKind, payload: Record<string, unknown>) {
    if (busy) return;
    setBusy({ userId: user.id, action });
    try {
      await callAdmin<{ ok: boolean }>(payload);
      if (action === 'delete') {
        setUsers((previous) => previous.filter((item) => item.id !== user.id));
        setTotal((previous) => Math.max(0, previous - 1));
        showToast(`${user.displayName} was deleted.`, 'success', 'User deleted');
      } else if (action === 'ban') {
        setUsers((previous) =>
          previous.map((item) =>
            item.id === user.id
              ? { ...item, bannedUntil: new Date(Date.now() + 100 * 365 * 24 * 60 * 60 * 1000).toISOString() }
              : item,
          ),
        );
        showToast(`${user.displayName} can no longer sign in.`, 'success', 'User banned');
      } else if (action === 'unban') {
        setUsers((previous) =>
          previous.map((item) => (item.id === user.id ? { ...item, bannedUntil: null } : item)),
        );
        showToast(`${user.displayName} can sign in again.`, 'success', 'Ban removed');
      } else if (action === 'promote') {
        setUsers((previous) =>
          previous.map((item) => (item.id === user.id ? { ...item, isAdmin: true } : item)),
        );
        showToast(`${user.displayName} is now an admin.`, 'success', 'Admin added');
      } else if (action === 'demote') {
        setUsers((previous) =>
          previous.map((item) => (item.id === user.id ? { ...item, isAdmin: false } : item)),
        );
        showToast(`${user.displayName} is no longer an admin.`, 'success', 'Admin removed');
      } else if (action === 'reset') {
        showToast(
          `Password reset code sent to ${user.email}.`,
          'success',
          'Reset code sent',
        );
      }
    } catch (unexpected) {
      showAlert(
        'Action failed',
        unexpected instanceof Error ? unexpected.message : 'Please try again.',
      );
    } finally {
      setBusy(null);
    }
  }

  function confirmDelete(user: AdminUser) {
    if (busy) return;
    confirmAction({
      title: `Delete ${user.displayName}?`,
      message: `This permanently removes ${user.email} and all of their profile, messages, media links, calls and devices. This cannot be undone.`,
      confirmText: 'Delete user',
      destructive: true,
      onConfirm: () => void runAction(user, 'delete', { action: 'delete', userId: user.id }),
    });
  }

  function confirmBan(user: AdminUser) {
    if (busy) return;
    const banned = isBanned(user);
    if (banned) {
      confirmAction({
        title: `Unban ${user.displayName}?`,
        message: `${user.email} will be able to sign in again.`,
        confirmText: 'Unban',
        onConfirm: () => void runAction(user, 'unban', { action: 'ban', userId: user.id, banned: false }),
      });
    } else {
      confirmAction({
        title: `Ban ${user.displayName}?`,
        message: `${user.email} will no longer be able to sign in. Existing sessions expire when their token refreshes.`,
        confirmText: 'Ban user',
        destructive: true,
        onConfirm: () => void runAction(user, 'ban', { action: 'ban', userId: user.id, banned: true }),
      });
    }
  }

  function confirmAdminToggle(user: AdminUser) {
    if (busy) return;
    if (user.isAdmin) {
      confirmAction({
        title: `Remove admin access?`,
        message: `${user.displayName} (${user.email}) will lose access to this admin panel.`,
        confirmText: 'Remove admin',
        destructive: true,
        onConfirm: () => void runAction(user, 'demote', { action: 'set-admin', userId: user.id, isAdmin: false }),
      });
    } else {
      confirmAction({
        title: `Make ${user.displayName} an admin?`,
        message: `${user.email} will be able to list, ban and delete users and manage other admins.`,
        confirmText: 'Make admin',
        onConfirm: () => void runAction(user, 'promote', { action: 'set-admin', userId: user.id, isAdmin: true }),
      });
    }
  }

  function confirmReset(user: AdminUser) {
    if (busy) return;
    confirmAction({
      title: 'Send reset code?',
      message: `Email a 6-digit password reset code to ${user.email}.`,
      confirmText: 'Send code',
      onConfirm: () => void runAction(user, 'reset', { action: 'send-reset', userId: user.id }),
    });
  }

  function renderUser({ item }: { item: AdminUser }) {
    const banned = isBanned(item);
    const isBusy = busy?.userId === item.id;
    const busyAction = isBusy ? busy?.action : null;
    const disabled = Boolean(busy) || item.isSelf;

    return (
      <View style={styles.userCard}>
        <View style={styles.userTop}>
          <Avatar name={item.displayName} uri={item.avatarUrl} size={46} />
          <View style={styles.userInfo}>
            <View style={styles.userNameRow}>
              <Text style={styles.userName} numberOfLines={1}>
                {item.displayName}
              </Text>
              {item.isSelf ? (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>You</Text>
                </View>
              ) : null}
              {item.isAdmin ? (
                <View style={[styles.badge, styles.badgeAdmin]}>
                  <Ionicons name="shield-checkmark" size={11} color={colors.primaryText} />
                  <Text style={styles.badgeText}>Admin</Text>
                </View>
              ) : null}
              {banned ? (
                <View style={[styles.badge, styles.badgeDanger]}>
                  <Text style={[styles.badgeText, styles.badgeDangerText]}>Banned</Text>
                </View>
              ) : null}
            </View>
            <Text style={styles.userEmail} numberOfLines={1}>
              {item.email || '—'}
            </Text>
            <Text style={styles.userMeta} numberOfLines={1}>
              Joined {formatDate(item.createdAt)} · Last seen {formatDate(item.lastSignInAt)}
            </Text>
          </View>
        </View>

        <View style={styles.actionsRow}>
          <Pressable
            style={({ pressed }) => [
              styles.actionButton,
              (disabled || Boolean(busy)) && styles.actionDisabled,
              pressed && !disabled && styles.pressed,
            ]}
            onPress={() => confirmReset(item)}
            disabled={disabled || Boolean(busy)}
            accessibilityRole="button"
            accessibilityLabel={`Send reset code to ${item.displayName}`}
          >
            {busyAction === 'reset' ? (
              <ActivityIndicator size="small" color={colors.primaryText} />
            ) : (
              <Ionicons name="key-outline" size={15} color={colors.primaryText} />
            )}
            <Text style={styles.actionText}>Reset code</Text>
          </Pressable>

          <Pressable
            style={({ pressed }) => [
              styles.actionButton,
              (disabled || Boolean(busy) || item.isAdmin) && styles.actionDisabled,
              pressed && !disabled && !item.isAdmin && styles.pressed,
            ]}
            onPress={() => confirmBan(item)}
            disabled={disabled || Boolean(busy) || item.isAdmin}
            accessibilityRole="button"
            accessibilityLabel={banned ? `Unban ${item.displayName}` : `Ban ${item.displayName}`}
          >
            {busyAction === 'ban' || busyAction === 'unban' ? (
              <ActivityIndicator size="small" color={colors.text} />
            ) : (
              <Ionicons
                name={banned ? 'checkmark-circle-outline' : 'ban-outline'}
                size={15}
                color={colors.text}
              />
            )}
            <Text style={styles.actionTextNeutral}>{banned ? 'Unban' : 'Ban'}</Text>
          </Pressable>

          <Pressable
            style={({ pressed }) => [
              styles.actionButton,
              (disabled || Boolean(busy)) && styles.actionDisabled,
              pressed && !disabled && styles.pressed,
            ]}
            onPress={() => confirmAdminToggle(item)}
            disabled={disabled || Boolean(busy)}
            accessibilityRole="button"
            accessibilityLabel={
              item.isAdmin ? `Remove admin from ${item.displayName}` : `Make ${item.displayName} admin`
            }
          >
            {busyAction === 'promote' || busyAction === 'demote' ? (
              <ActivityIndicator size="small" color={colors.primaryText} />
            ) : (
              <Ionicons
                name={item.isAdmin ? 'shield-outline' : 'shield-checkmark-outline'}
                size={15}
                color={colors.primaryText}
              />
            )}
            <Text style={styles.actionText}>{item.isAdmin ? 'Remove admin' : 'Make admin'}</Text>
          </Pressable>

          <Pressable
            style={({ pressed }) => [
              styles.actionButton,
              styles.actionDanger,
              (disabled || Boolean(busy) || item.isAdmin) && styles.actionDisabled,
              pressed && !disabled && !item.isAdmin && styles.pressed,
            ]}
            onPress={() => confirmDelete(item)}
            disabled={disabled || Boolean(busy) || item.isAdmin}
            accessibilityRole="button"
            accessibilityLabel={`Delete ${item.displayName}`}
          >
            {busyAction === 'delete' ? (
              <ActivityIndicator size="small" color={colors.danger} />
            ) : (
              <Ionicons name="trash-outline" size={15} color={colors.danger} />
            )}
            <Text style={styles.actionTextDanger}>Delete</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  function renderAccessState() {
    const isChecking = access === 'checking';
    const isError = access === 'error';
    return (
      <View style={styles.stateWrap}>
        <View style={[styles.stateIcon, isError && styles.stateIconDanger]}>
          {isChecking ? (
            <ActivityIndicator size="large" color={colors.primaryText} />
          ) : (
            <Ionicons
              name={isError ? 'alert-circle-outline' : 'shield-outline'}
              size={34}
              color={isError ? colors.danger : colors.primaryText}
            />
          )}
        </View>
        <Text style={styles.stateTitle}>
          {isChecking ? 'Checking access…' : isError ? 'Admin panel unavailable' : 'Admins only'}
        </Text>
        {!isChecking ? (
          <Text style={styles.stateText}>
            {isError
              ? accessError
              : 'Your account does not have admin access. Ask an existing admin to promote you.'}
          </Text>
        ) : null}
        {!isChecking ? (
          <View style={styles.stateActions}>
            {isError ? (
              <Pressable
                style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}
                onPress={() => {
                  accessCheckedRef.current = true;
                  void checkAccess();
                }}
                accessibilityRole="button"
              >
                <Text style={styles.primaryButtonText}>Try again</Text>
              </Pressable>
            ) : null}
            <Pressable
              style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
              onPress={() => router.replace('/(tabs)/settings')}
              accessibilityRole="button"
            >
              <Text style={styles.secondaryButtonText}>Back to Settings</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <View style={[styles.headerRow, { paddingHorizontal: horizontalPadding + 2 }]}>
        <Pressable
          onPress={() => router.back()}
          hitSlop={10}
          style={({ pressed }) => [styles.backButton, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Ionicons name="chevron-back" size={24} color={colors.text} />
        </Pressable>
        <View style={styles.headerText}>
          <Text style={styles.title}>Admin</Text>
          <Text style={styles.subtitle}>Manage users and access</Text>
        </View>
      </View>

      {access !== 'allowed' ? (
        renderAccessState()
      ) : (
        <FlatList
          data={users}
          keyExtractor={(item) => item.id}
          renderItem={renderUser}
          contentContainerStyle={[styles.listContent, { paddingHorizontal: horizontalPadding }]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          ItemSeparatorComponent={() => <View style={styles.separator} />}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadList(1, query, 'refresh')}
              tintColor={colors.primaryText}
              colors={[colors.primaryText]}
              progressBackgroundColor={colors.surfaceRaised}
            />
          }
          ListHeaderComponent={
            <View>
              <View style={styles.searchRow}>
                <View style={styles.searchBox}>
                  <Ionicons name="search-outline" size={18} color={colors.textMuted} />
                  <TextInput
                    style={styles.searchInput}
                    value={queryInput}
                    onChangeText={setQueryInput}
                    placeholder="Search name or email"
                    placeholderTextColor={colors.textMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="search"
                    onSubmitEditing={applySearch}
                    editable={!loading}
                    selectionColor={colors.primaryText}
                    cursorColor={colors.primaryText}
                    keyboardAppearance="dark"
                  />
                  {queryInput.length > 0 ? (
                    <Pressable
                      onPress={clearSearch}
                      hitSlop={10}
                      accessibilityRole="button"
                      accessibilityLabel="Clear search"
                    >
                      <Ionicons name="close-circle" size={18} color={colors.textMuted} />
                    </Pressable>
                  ) : null}
                </View>
                <Pressable
                  style={({ pressed }) => [styles.searchButton, pressed && styles.pressed]}
                  onPress={applySearch}
                  disabled={loading}
                  accessibilityRole="button"
                  accessibilityLabel="Search users"
                >
                  <Text style={styles.searchButtonText}>Search</Text>
                </Pressable>
              </View>

              <View style={styles.summaryRow}>
                <Ionicons name="people-outline" size={16} color={colors.textMuted} />
                <Text style={styles.summaryText}>
                  {query
                    ? `${total} ${total === 1 ? 'result' : 'results'} for “${query}”`
                    : `${total} ${total === 1 ? 'user' : 'users'}`}
                </Text>
                {loading ? (
                  <ActivityIndicator size="small" color={colors.primaryText} />
                ) : null}
              </View>

              {error ? (
                <View style={styles.errorBox}>
                  <Ionicons name="alert-circle" size={18} color={colors.danger} />
                  <Text style={styles.errorText}>{error}</Text>
                  <Pressable
                    onPress={() => void loadList(1, query, 'replace')}
                    hitSlop={8}
                    accessibilityRole="button"
                  >
                    <Text style={styles.retryText}>Retry</Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          }
          ListEmptyComponent={
            loading ? undefined : (
              <View style={styles.emptyWrap}>
                <Ionicons name="people-outline" size={30} color={colors.textMuted} />
                <Text style={styles.emptyText}>
                  {error ? 'Could not load users.' : query ? 'No users match your search.' : 'No users yet.'}
                </Text>
              </View>
            )
          }
          ListFooterComponent={
            users.length === 0 ? undefined : hasMore ? (
              <Pressable
                style={({ pressed }) => [styles.loadMoreButton, pressed && styles.pressed]}
                onPress={loadMore}
                disabled={loadingMore}
                accessibilityRole="button"
              >
                {loadingMore ? (
                  <ActivityIndicator size="small" color={colors.primaryText} />
                ) : (
                  <Text style={styles.loadMoreText}>
                    Load more ({Math.max(0, total - users.length)} remaining)
                  </Text>
                )}
              </Pressable>
            ) : (
              <Text style={styles.endText}>You have reached the end of the list.</Text>
            )
          }
        />
      )}
    </SafeAreaView>
  );
}

const styles = createThemedStyles(() => ({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 6,
    paddingBottom: 12,
    gap: 4,
  },
  backButton: {
    width: 38,
    height: 38,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerText: {
    flex: 1,
  },
  title: {
    fontSize: 26,
    fontWeight: '800',
    color: colors.text,
    letterSpacing: -0.5,
  },
  subtitle: {
    marginTop: 1,
    fontSize: 12.5,
    color: colors.textMuted,
  },
  listContent: {
    paddingBottom: 32,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 12,
  },
  searchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    backgroundColor: colors.surface,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 10,
    fontSize: 14,
    color: colors.text,
  },
  searchButton: {
    minHeight: 42,
    paddingHorizontal: 14,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchButtonText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: colors.textOnPrimary,
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 10,
    paddingHorizontal: 2,
  },
  summaryText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.textMuted,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(255, 123, 123, 0.25)',
    borderRadius: radius.sm,
    padding: 10,
    marginBottom: 12,
  },
  errorText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: colors.danger,
  },
  retryText: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.danger,
  },
  separator: {
    height: 12,
  },
  userCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    gap: 12,
  },
  userTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  userInfo: {
    flex: 1,
    gap: 3,
  },
  userNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  userName: {
    fontSize: 15.5,
    fontWeight: '700',
    color: colors.text,
    flexShrink: 1,
  },
  userEmail: {
    fontSize: 13,
    color: colors.textMuted,
  },
  userMeta: {
    fontSize: 11.5,
    color: colors.textMuted,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.border,
  },
  badgeAdmin: {
    backgroundColor: colors.primarySoft,
    borderColor: colors.primaryText,
  },
  badgeDanger: {
    backgroundColor: colors.dangerSoft,
    borderColor: colors.danger,
  },
  badgeText: {
    fontSize: 10.5,
    fontWeight: '700',
    color: colors.primaryText,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  badgeDangerText: {
    color: colors.danger,
  },
  actionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  actionButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 10,
    minHeight: 34,
    borderRadius: radius.sm + 1,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
  },
  actionDanger: {
    borderColor: 'rgba(248, 113, 113, 0.35)',
  },
  actionDisabled: {
    opacity: 0.4,
  },
  actionText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.primaryText,
  },
  actionTextNeutral: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.text,
  },
  actionTextDanger: {
    fontSize: 12.5,
    fontWeight: '600',
    color: colors.danger,
  },
  emptyWrap: {
    alignItems: 'center',
    gap: 8,
    paddingVertical: 44,
  },
  emptyText: {
    fontSize: 14,
    color: colors.textMuted,
    textAlign: 'center',
  },
  loadMoreButton: {
    minHeight: 44,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 14,
  },
  loadMoreText: {
    fontSize: 13.5,
    fontWeight: '600',
    color: colors.primaryText,
  },
  endText: {
    marginTop: 16,
    fontSize: 12,
    color: colors.textMuted,
    textAlign: 'center',
  },
  stateWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    gap: 12,
  },
  stateIcon: {
    width: 72,
    height: 72,
    borderRadius: 24,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  stateIconDanger: {
    backgroundColor: colors.dangerSoft,
  },
  stateTitle: {
    fontSize: 19,
    fontWeight: '700',
    color: colors.text,
    textAlign: 'center',
  },
  stateText: {
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
    textAlign: 'center',
  },
  stateActions: {
    alignSelf: 'stretch',
    alignItems: 'center',
    gap: 6,
    marginTop: 8,
  },
  primaryButton: {
    alignSelf: 'stretch',
    maxWidth: 320,
    width: '100%',
    minHeight: 46,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.textOnPrimary,
  },
  secondaryButton: {
    alignSelf: 'stretch',
    maxWidth: 320,
    width: '100%',
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  secondaryButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.textMuted,
  },
  pressed: {
    opacity: 0.7,
  },
}));
