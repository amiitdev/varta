import { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  Share,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useModalSafeArea } from '../../lib/useModalSafeArea';
import * as ImagePicker from 'expo-image-picker';
import * as Clipboard from 'expo-clipboard';
import Constants from 'expo-constants';

import { showAlert, confirmAction } from '../../lib/alert';
import { forceLocalSignOut, isAccountRemovedError } from '../../lib/accountSession';
import { fetchMyBlockedIds, unblockPeer } from '../../lib/blocks';
import { getMyInviteCode, inviteLinkFromCode, regenerateInviteCode } from '../../lib/chatRequests';
import { showToast } from '../../lib/toast';
import { Avatar } from '../../components/Avatar';
import { toPickedAttachment, uploadMediaToCloudinary, validatePickedMedia } from '../../lib/cloudinary';
import { profileDisplayName } from '../../lib/format';
import { visibleAvatarUri } from '../../lib/privacy';
import { useResponsiveLayout } from '../../lib/layout';
import {
  getNotificationPermission,
  registerPushToken,
  requestNotificationPermission,
  showLocalNotification,
  unregisterPushToken,
  type NotificationPermissionState,
} from '../../lib/notifications';
import {
  isMissingColumnError,
  MISSING_MIGRATION_HINT,
  withProfileSource,
} from '../../lib/profiles';
import { supabase } from '../../lib/supabase';
import { Platform } from 'react-native';
import { stopNativeNotifications, syncNativeNotifications } from '../../lib/nativeNotifications';
import { colors, createThemedStyles, radius } from '../../lib/theme';
import { useTheme } from '../../lib/ThemeContext';
import type { AvatarVisibility, Profile } from '../../lib/types';

type Feedback = {
  kind: 'success' | 'error';
  text: string;
};

type ProfilePatch = Partial<
  Pick<
    Profile,
    | 'display_name'
    | 'avatar_url'
    | 'avatar_visibility'
    | 'avatar_exceptions'
    | 'hide_email'
    | 'notifications_enabled'
    | 'blue_ticks'
    | 'hide_last_seen'
  >
>;

const MAX_DISPLAY_NAME_LENGTH = 40;

export default function SettingsScreen() {
  const router = useRouter();
  const { width, horizontalPadding, contentMaxWidth, keyboardBehavior } = useResponsiveLayout();
  const { themeId, themes, setTheme } = useTheme();
  const safeArea = useModalSafeArea();

  const [userId, setUserId] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [profile, setProfile] = useState<Profile | null>(null);
  const [displayName, setDisplayName] = useState('');

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarProgress, setAvatarProgress] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const [nameBusy, setNameBusy] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [nameSaved, setNameSaved] = useState(false);

  const [privacyBusy, setPrivacyBusy] = useState(false);
  const [privacyFeedback, setPrivacyFeedback] = useState<Feedback | null>(null);

  const [notifBusy, setNotifBusy] = useState(false);
  const [notifFeedback, setNotifFeedback] = useState<Feedback | null>(null);
  const [notifPermission, setNotifPermission] =
    useState<NotificationPermissionState>('undetermined');

  const [exceptionsVisible, setExceptionsVisible] = useState(false);
  const [exceptionProfiles, setExceptionProfiles] = useState<Profile[]>([]);
  const [selectedExceptions, setSelectedExceptions] = useState<string[]>([]);
  const [exceptionSearch, setExceptionSearch] = useState('');
  const [exceptionsLoading, setExceptionsLoading] = useState(false);
  const [exceptionsSaving, setExceptionsSaving] = useState(false);
  const [blockedVisible, setBlockedVisible] = useState(false);
  const [blockedIds, setBlockedIds] = useState<string[]>([]);
  const [blockedProfiles, setBlockedProfiles] = useState<Profile[]>([]);
  const [blockedLoading, setBlockedLoading] = useState(false);
  const [unblockingId, setUnblockingId] = useState<string | null>(null);

  const [deleteBusy, setDeleteBusy] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);

  const hasLoadedRef = useRef(false);

  const loadProfile = useCallback(async (showSpinner: boolean) => {
    if (showSpinner) setLoading(true);
    setLoadError(null);
    setFeedback(null);
    setNameError(null);
    setNameSaved(false);
    setPrivacyFeedback(null);
    setNotifFeedback(null);

    try {
      // getUser() validates the JWT with Supabase Auth; if an admin deleted or
      // banned this account, the local session is stale and must be cleared.
      const { data: authData, error: authError } = await supabase.auth.getUser();
      let user = authData.user ?? null;
      if (authError) {
        if (isAccountRemovedError(authError) || authError.status === 401) {
          await forceLocalSignOut();
          setLoadError('Your account was deleted or disabled. Signing you out…');
          return;
        }
        // Offline / transient error: keep using the locally persisted session.
        const {
          data: { session },
        } = await supabase.auth.getSession();
        user = session?.user ?? null;
      }
      if (!user) {
        setLoadError('You are not signed in.');
        return;
      }

      setUserId(user.id);
      setEmail(user.email ?? '');
      setNotifPermission(await getNotificationPermission());
      void fetchMyBlockedIds(user.id).then(setBlockedIds).catch(() => {});

      // Only admins see the Admin panel entry. The RPC returns false when the
      // admin migration has not been applied, so this degrades gracefully.
      try {
        const { data: adminFlag, error: adminFlagError } = await supabase.rpc('is_admin');
        setIsAdmin(!adminFlagError && adminFlag === true);
      } catch {
        setIsAdmin(false);
      }

      // profile_directory returns the owner's real email and avatar, plus all
      // privacy / notification preferences.
      const result = await withProfileSource((table) =>
        supabase.from(table).select('*').eq('id', user.id).maybeSingle(),
      );
      if (result.error) throw result.error;

      let row = result.data as Profile | null;
      if (!row) {
        // Self-heal accounts created before the profile trigger existed.
        const metaName =
          typeof user.user_metadata?.display_name === 'string' ? user.user_metadata.display_name : '';
        const fallbackName =
          metaName.trim() || (user.email ? user.email.split('@')[0] : 'New user');
        const created = await supabase
          .from('profiles')
          .upsert({
            id: user.id,
            email: user.email ?? '',
            display_name: fallbackName,
            updated_at: new Date().toISOString(),
          })
          .select('*')
          .single();
        if (created.error) throw created.error;
        row = created.data as Profile;
      }

      setProfile(row);
      setDisplayName(row.display_name ?? '');
      setInviteCode(row.invite_code ?? (await getMyInviteCode().catch(() => null)));
      hasLoadedRef.current = true;
    } catch (unexpected) {
      if (isAccountRemovedError(unexpected)) {
        await forceLocalSignOut();
        setLoadError('Your account was deleted or disabled. Signing you out…');
      } else {
        setLoadError(
          unexpected instanceof Error ? unexpected.message : 'Failed to load your profile.',
        );
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadProfile(!hasLoadedRef.current);
    }, [loadProfile]),
  );

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void loadProfile(false);
  }, [loadProfile]);

  async function updateProfile(patch: ProfilePatch): Promise<Profile> {
    if (!userId) throw new Error('You are not signed in.');
    const { data, error } = await supabase
      .from('profiles')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', userId)
      .select('*')
      .single();
    if (error) {
      if (isMissingColumnError(error)) {
        console.warn(
          '[settings] Profile column missing — apply supabase_privacy_notifications_migration.sql:',
          error.message,
        );
        throw new Error(MISSING_MIGRATION_HINT.trim());
      }
      throw error;
    }
    return data as Profile;
  }

  function handleNameChange(value: string) {
    setDisplayName(value);
    setNameError(null);
    setNameSaved(false);
  }

  async function saveDisplayName() {
    if (nameBusy) return;
    const trimmed = displayName.trim();
    if (!trimmed) {
      setNameError('Display name cannot be empty.');
      return;
    }
    if (trimmed.length > MAX_DISPLAY_NAME_LENGTH) {
      setNameError(`Display name must be ${MAX_DISPLAY_NAME_LENGTH} characters or fewer.`);
      return;
    }
    if (trimmed === (profile?.display_name ?? '').trim()) return;

    setNameBusy(true);
    setNameError(null);
    setNameSaved(false);
    try {
      const updated = await updateProfile({ display_name: trimmed });
      setProfile(updated);
      setDisplayName(trimmed);
      setNameSaved(true);
    } catch (unexpected) {
      setNameError(
        unexpected instanceof Error ? unexpected.message : 'Could not save your display name.',
      );
    } finally {
      setNameBusy(false);
    }
  }

  async function chooseAvatar() {
    if (avatarBusy) return;
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.9,
      });
      if (result.canceled || result.assets.length === 0) return;

      const picked = toPickedAttachment(result.assets[0]);
      if (!picked || picked.type !== 'image') {
        showAlert('Unsupported file', 'Please choose a photo.');
        return;
      }

      const validationError = validatePickedMedia(picked);
      if (validationError) {
        showAlert('Cannot use this photo', validationError);
        return;
      }

      setAvatarBusy(true);
      setAvatarProgress(0);
      setFeedback(null);

      const uploaded = await uploadMediaToCloudinary(picked.uri, 'image', (progress) => {
        setAvatarProgress(progress);
      });
      const updated = await updateProfile({ avatar_url: uploaded.url });
      setProfile(updated);
      setFeedback({ kind: 'success', text: 'Profile photo updated.' });
    } catch (unexpected) {
      setFeedback({
        kind: 'error',
        text: unexpected instanceof Error ? unexpected.message : 'Could not update your photo.',
      });
    } finally {
      setAvatarBusy(false);
      setAvatarProgress(null);
    }
  }

  function removeAvatar() {
    if (!userId || avatarBusy || !profile?.avatar_url) return;
    confirmAction({
      title: 'Remove profile photo',
      message: 'Your profile will go back to showing your initials.',
      confirmText: 'Remove',
      destructive: true,
      onConfirm: () => {
        void (async () => {
          setAvatarBusy(true);
          setFeedback(null);
          try {
            const updated = await updateProfile({ avatar_url: null });
            setProfile(updated);
            setFeedback({ kind: 'success', text: 'Profile photo removed.' });
          } catch (unexpected) {
            setFeedback({
              kind: 'error',
              text:
                unexpected instanceof Error
                  ? unexpected.message
                  : 'Could not remove your photo.',
            });
          } finally {
            setAvatarBusy(false);
          }
        })();
      },
    });
  }

  /* ------------------------------ Notifications ----------------------------- */

  async function toggleNotifications(next: boolean) {
    if (notifBusy || !userId) return;
    setNotifBusy(true);
    setNotifFeedback(null);
    try {
      if (next) {
        const granted = await requestNotificationPermission();
        setNotifPermission(granted ? 'granted' : 'denied');
        if (!granted) {
          setNotifFeedback({
            kind: 'error',
            text: 'Notification permission was denied. Allow notifications for Varta in your device settings and try again.',
          });
          return;
        }
      }

      const updated = await updateProfile({ notifications_enabled: next });
      setProfile(updated);

      if (next) {
        let registered = false;
        if (Platform.OS === 'android') {
          const { data: sessionData } = await supabase.auth.getSession();
          const session = sessionData.session;
          if (session) {
            registered = await syncNativeNotifications({
              userId,
              accessToken: session.access_token,
              refreshToken: session.refresh_token,
              notificationsEnabled: true,
            });
          }
        } else {
          registered = await registerPushToken(userId);
        }
        setNotifFeedback({
          kind: registered || Platform.OS === 'android' ? 'success' : 'error',
          text:
            registered || Platform.OS === 'android'
              ? 'Message notifications are on. You will get alerts for new messages even in the background.'
              : 'Message notifications are on for this device, but push registration failed.',
        });
      } else {
        await unregisterPushToken();
        if (Platform.OS === 'android') await stopNativeNotifications();
        setNotifFeedback({ kind: 'success', text: 'Message notifications are off.' });
      }
    } catch (unexpected) {
      setNotifFeedback({
        kind: 'error',
        text:
          unexpected instanceof Error ? unexpected.message : 'Could not update notifications.',
      });
    } finally {
      setNotifBusy(false);
    }
  }

  async function sendTestNotification() {
    if (notifBusy) return;
    setNotifBusy(true);
    setNotifFeedback(null);
    try {
      const granted = await requestNotificationPermission();
      setNotifPermission(granted ? 'granted' : 'denied');
      if (!granted) {
        setNotifFeedback({
          kind: 'error',
          text: 'Notifications are blocked by the system. Enable them for Varta in device settings.',
        });
        return;
      }
      await showLocalNotification('Varta', 'Notifications are working 🎉', {
        peerId: userId,
      });
      setNotifFeedback({ kind: 'success', text: 'Test notification sent.' });
    } catch {
      setNotifFeedback({ kind: 'error', text: 'Could not send a test notification.' });
    } finally {
      setNotifBusy(false);
    }
  }

  /* --------------------------------- Privacy -------------------------------- */

  async function updatePrivacy(patch: ProfilePatch, successText: string) {
    if (privacyBusy || !userId) return;
    setPrivacyBusy(true);
    setPrivacyFeedback(null);
    try {
      const updated = await updateProfile(patch);
      setProfile(updated);
      setPrivacyFeedback({ kind: 'success', text: successText });
    } catch (unexpected) {
      setPrivacyFeedback({
        kind: 'error',
        text: unexpected instanceof Error ? unexpected.message : 'Could not update privacy.',
      });
    } finally {
      setPrivacyBusy(false);
    }
  }

  function toggleAvatarVisibility() {
    const next: AvatarVisibility =
      (profile?.avatar_visibility ?? 'everyone') === 'everyone' ? 'nobody' : 'everyone';
    void updatePrivacy(
      { avatar_visibility: next },
      next === 'everyone'
        ? 'Your profile photo is visible to everyone (except your exceptions).'
        : 'Your profile photo is hidden from everyone (except your exceptions).',
    );
  }

  function toggleHideEmail() {
    const next = !(profile?.hide_email ?? true);
    void updatePrivacy(
      { hide_email: next },
      next
        ? 'Your email is now hidden from other users.'
        : 'Your email is now visible to other users.',
    );
  }

  function toggleBlueTicks() {
    const next = !(profile?.blue_ticks ?? true);
    void updatePrivacy(
      { blue_ticks: next },
      next
        ? 'Blue ticks are on — read receipts are shared and shown.'
        : 'Blue ticks are off — others will not see when you read their messages, and you will not see theirs.',
    );
  }

  function toggleHideLastSeen() {
    const next = !(profile?.hide_last_seen ?? false);
    void updatePrivacy(
      { hide_last_seen: next },
      next
        ? 'Your last seen is hidden from other users.'
        : 'Other users can see when you were last active.',
    );
  }

  async function openExceptionsModal() {
    setExceptionsVisible(true);
    setExceptionSearch('');
    setSelectedExceptions(profile?.avatar_exceptions ?? []);
    if (!userId) return;
    setExceptionsLoading(true);
    try {
      const { data, error } = await supabase
        .from('profile_directory')
        .select('*')
        .neq('id', userId)
        .order('display_name', { ascending: true });
      if (error) throw error;
      setExceptionProfiles((data ?? []) as Profile[]);
    } catch (unexpected) {
      showAlert(
        'Could not load people',
        unexpected instanceof Error ? unexpected.message : 'Please try again.',
      );
    } finally {
      setExceptionsLoading(false);
    }
  }

  function toggleException(id: string) {
    setSelectedExceptions((previous) =>
      previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id],
    );
  }

  async function saveExceptions() {
    if (exceptionsSaving) return;
    setExceptionsSaving(true);
    try {
      const updated = await updateProfile({ avatar_exceptions: selectedExceptions });
      setProfile(updated);
      setExceptionsVisible(false);
      setPrivacyFeedback({ kind: 'success', text: 'Profile photo exceptions saved.' });
    } catch (unexpected) {
      showAlert(
        'Could not save exceptions',
        unexpected instanceof Error ? unexpected.message : 'Please try again.',
      );
    } finally {
      setExceptionsSaving(false);
    }
  }

  async function openBlockedModal() {
    setBlockedVisible(true);
    if (!userId) return;
    setBlockedLoading(true);
    try {
      const ids = await fetchMyBlockedIds(userId);
      setBlockedIds(ids);
      if (ids.length === 0) {
        setBlockedProfiles([]);
        return;
      }
      const result = await withProfileSource((table) =>
        supabase.from(table).select('*').in('id', ids),
      );
      if (!result.error && result.data) setBlockedProfiles(result.data as Profile[]);
    } catch {
      // Keep whatever local list we already have.
    } finally {
      setBlockedLoading(false);
    }
  }

  function confirmedUnblock(item: Profile) {
    const name = profileDisplayName(item);
    confirmAction({
      title: `Unblock ${name}?`,
      message: `${name} will be able to message and call you again.`,
      confirmText: 'Unblock',
      destructive: true,
      onConfirm: () => { void doUnblock(item); },
    });
  }

  async function doUnblock(item: Profile) {
    if (!userId || unblockingId) return;
    setUnblockingId(item.id);
    try {
      await unblockPeer(userId, item.id);
      setBlockedIds((prev) => prev.filter((id) => id !== item.id));
      setBlockedProfiles((prev) => prev.filter((p) => p.id !== item.id));
      showToast(`${profileDisplayName(item)} unblocked.`, 'success', 'Done');
    } catch (unexpected) {
      showAlert(
        'Could not unblock user',
        unexpected instanceof Error ? unexpected.message : 'Please try again.',
      );
    } finally {
      setUnblockingId(null);
    }
  }

  /* -------------------------------- Invite & Share ------------------------------- */

  async function copyInviteLink() {
    if (!inviteCode) return;
    try {
      await Clipboard.setStringAsync(inviteLinkFromCode(inviteCode));
      showToast('Invite link copied.', 'success', 'Done');
    } catch {
      showAlert('Could not copy link', 'Please try again.');
    }
  }

  async function shareInviteLink() {
    if (!inviteCode) return;
    const link = inviteLinkFromCode(inviteCode);
    try {
      await Share.share({
        message: `Chat with me on Varta! Send a chat request using my invite link: ${link}`,
        url: link,
        title: 'Varta invite',
      });
    } catch {
      // User dismissed the share sheet.
    }
  }

  function promptRegenerateInvite() {
    confirmAction({
      title: 'Regenerate invite code?',
      message: 'Your old invite link will stop working. Anyone with the new code can send you a chat request.',
      confirmText: 'Regenerate',
      destructive: true,
      onConfirm: () => { void doRegenerateInvite(); },
    });
  }

  async function doRegenerateInvite() {
    setInviteBusy(true);
    try {
      const next = await regenerateInviteCode();
      setInviteCode(next);
      setProfile((prev) => (prev ? { ...prev, invite_code: next } : prev));
      showToast('New invite code ready.', 'success', 'Done');
    } catch (unexpected) {
      showAlert(
        'Could not regenerate code',
        unexpected instanceof Error ? unexpected.message : 'Please try again.',
      );
    } finally {
      setInviteBusy(false);
    }
  }

  /* --------------------------------- Account -------------------------------- */

  function confirmLogout() {
    confirmAction({
      title: 'Log out',
      message: 'Are you sure you want to log out of Varta?',
      confirmText: 'Log out',
      destructive: true,
      onConfirm: () => {
        void supabase.auth.signOut().then(({ error: signOutError }) => {
          if (signOutError) {
            // Deleted/banned accounts cannot revoke tokens server-side.
            void forceLocalSignOut('You have been logged out.');
          }
        });
      },
    });
  }

  function confirmDeleteAccount() {
    if (deleteBusy) return;
    confirmAction({
      title: 'Delete account?',
      message:
        'Warning: all your data will be permanently lost — your profile, profile photo, messages, media, call history and settings. This action cannot be undone.',
      confirmText: 'Delete everything',
      destructive: true,
      onConfirm: () => {
        void performDeleteAccount();
      },
    });
  }

  async function performDeleteAccount() {
    if (deleteBusy) return;
    setDeleteBusy(true);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) throw new Error('You are not signed in.');

      const { error } = await supabase.functions.invoke('delete-account', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (error) {
        let message = error.message || 'Could not delete your account.';
        const context = (error as { context?: Response }).context;
        if (context && typeof context.json === 'function') {
          try {
            const body = (await context.clone().json()) as { error?: string };
            if (body?.error) message = body.error;
          } catch {
            // Keep the SDK error message.
          }
        }
        const hint = /Failed to send a request|not found|404/i.test(message)
          ? ' Make sure the delete-account Edge Function is deployed.'
          : '';
        throw new Error(`${message}${hint}`);
      }

      await unregisterPushToken();
      await supabase.auth.signOut().catch(() => {});
    } catch (unexpected) {
      showAlert(
        'Could not delete account',
        unexpected instanceof Error ? unexpected.message : 'Please try again.',
      );
    } finally {
      setDeleteBusy(false);
    }
  }

  const filteredExceptionProfiles = useMemo(() => {
    const query = exceptionSearch.trim().toLowerCase();
    if (!query) return exceptionProfiles;
    return exceptionProfiles.filter((item) =>
      profileDisplayName(item).toLowerCase().includes(query),
    );
  }, [exceptionProfiles, exceptionSearch]);

  const avatarSize = Math.min(104, Math.max(84, Math.round(width * 0.25)));
  const effectiveName = displayName.trim() || profileDisplayName(profile);
  const nameChanged = displayName.trim() !== (profile?.display_name ?? '').trim();
  const canSaveName = nameChanged && !nameBusy;
  const version = Constants.expoConfig?.version ?? '1.0.0';

  const avatarVisible = (profile?.avatar_visibility ?? 'everyone') === 'everyone';
  const hideEmail = profile?.hide_email ?? true;
  const blueTicks = profile?.blue_ticks ?? true;
  const hideLastSeen = profile?.hide_last_seen ?? false;
  const notificationsEnabled = profile?.notifications_enabled ?? true;
  const exceptionsCount = profile?.avatar_exceptions?.length ?? 0;

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <KeyboardAvoidingView style={styles.flex} behavior={keyboardBehavior}>
        <ScrollView
          style={styles.flex}
          contentContainerStyle={[styles.scrollContent, { paddingHorizontal: horizontalPadding }]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              tintColor={colors.primaryText}
              colors={[colors.primaryText]}
              progressBackgroundColor={colors.surfaceRaised}
            />
          }
        >
          <View style={[styles.content, { maxWidth: contentMaxWidth }]}>
            <View style={styles.header}>
              <Text style={styles.title} maxFontSizeMultiplier={1.1}>Settings</Text>
              <Text style={styles.subtitle} maxFontSizeMultiplier={1.1}>Profile, themes, privacy & account</Text>
            </View>

            {loading && !profile ? (
              <View style={[styles.card, styles.centerCard]}>
                <ActivityIndicator size="large" color={colors.primaryText} />
                <Text style={styles.centerText}>Loading your profile…</Text>
              </View>
            ) : loadError && !profile ? (
              <View style={[styles.card, styles.centerCard]}>
                <View style={styles.errorIcon}>
                  <Ionicons name="alert-circle-outline" size={30} color={colors.danger} />
                </View>
                <Text style={styles.centerTitle}>Could not load settings</Text>
                <Text style={styles.centerText}>{loadError}</Text>
                <Pressable
                  style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}
                  onPress={() => void loadProfile(true)}
                  accessibilityRole="button"
                >
                  <Text style={styles.primaryButtonText}>Try again</Text>
                </Pressable>
                <Pressable
                  style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
                  onPress={confirmLogout}
                  accessibilityRole="button"
                >
                  <Text style={styles.secondaryButtonText}>Log out</Text>
                </Pressable>
              </View>
            ) : (
              <>
                {/* ------------------------------ Profile ------------------------------ */}
                <Text style={styles.sectionLabel}>Profile</Text>
                <View style={styles.card}>
                  <View style={styles.avatarArea}>
                    <Pressable
                      onPress={() => void chooseAvatar()}
                      disabled={avatarBusy}
                      accessibilityRole="button"
                      accessibilityLabel="Change profile photo"
                      style={({ pressed }) => [
                        styles.avatarButton,
                        { width: avatarSize, height: avatarSize, borderRadius: avatarSize / 2 },
                        pressed && styles.pressed,
                      ]}
                    >
                      <Avatar
                        name={effectiveName}
                        uri={profile?.avatar_url}
                        size={avatarSize}
                        style={styles.avatar}
                      />
                      {avatarBusy ? (
                        <View style={styles.avatarOverlay}>
                          <ActivityIndicator color={colors.textOnPrimary} />
                        </View>
                      ) : (
                        <View style={styles.cameraBadge}>
                          <Ionicons name="camera" size={15} color={colors.textOnPrimary} />
                        </View>
                      )}
                    </Pressable>

                    <Text style={styles.avatarName} numberOfLines={1}>
                      {profileDisplayName(profile)}
                    </Text>
                    <View style={styles.photoButtons}>
                      <Pressable
                        style={({ pressed }) => [
                          styles.secondaryButton,
                          avatarBusy && styles.disabled,
                          pressed && !avatarBusy && styles.pressed,
                        ]}
                        onPress={() => void chooseAvatar()}
                        disabled={avatarBusy}
                        accessibilityRole="button"
                      >
                        <Ionicons name="image-outline" size={16} color={colors.primaryText} />
                        <Text style={styles.secondaryButtonText}>
                          {avatarBusy
                            ? 'Please wait…'
                            : profile?.avatar_url
                              ? 'Change photo'
                              : 'Add photo'}
                        </Text>
                      </Pressable>
                      {profile?.avatar_url ? (
                        <Pressable
                          style={({ pressed }) => [
                            styles.ghostButton,
                            avatarBusy && styles.disabled,
                            pressed && styles.pressed,
                          ]}
                          onPress={removeAvatar}
                          disabled={avatarBusy}
                          accessibilityRole="button"
                        >
                          <Text style={styles.ghostButtonText}>Remove</Text>
                        </Pressable>
                      ) : null}
                    </View>

                    {avatarProgress != null ? (
                      <View style={styles.uploadProgress}>
                        <Text style={styles.uploadProgressText}>
                          Uploading photo… {Math.round(avatarProgress * 100)}%
                        </Text>
                        <View style={styles.progressTrack}>
                          <View
                            style={[
                              styles.progressFill,
                              { width: `${Math.round(avatarProgress * 100)}%` },
                            ]}
                          />
                        </View>
                      </View>
                    ) : null}

                    {feedback ? (
                      <View
                        style={[
                          styles.feedbackBox,
                          feedback.kind === 'error' ? styles.feedbackError : styles.feedbackSuccess,
                        ]}
                      >
                        <Ionicons
                          name={
                            feedback.kind === 'error'
                              ? 'alert-circle-outline'
                              : 'checkmark-circle-outline'
                          }
                          size={17}
                          color={feedback.kind === 'error' ? colors.danger : colors.success}
                        />
                        <Text
                          style={[
                            styles.feedbackText,
                            feedback.kind === 'error'
                              ? styles.feedbackTextError
                              : styles.feedbackTextSuccess,
                          ]}
                        >
                          {feedback.text}
                        </Text>
                      </View>
                    ) : null}
                  </View>

                  <View style={styles.divider} />

                  <Text style={styles.fieldLabel}>Display name</Text>
                  <View style={styles.inputRow}>
                    <Ionicons name="person-outline" size={18} color={colors.textMuted} />
                    <TextInput
                      style={styles.input}
                      value={displayName}
                      onChangeText={handleNameChange}
                      placeholder="How should people see you?"
                      placeholderTextColor={colors.textMuted}
                      maxLength={MAX_DISPLAY_NAME_LENGTH}
                      editable={!nameBusy}
                      autoCapitalize="words"
                      autoCorrect={false}
                      returnKeyType="done"
                      onSubmitEditing={() => void saveDisplayName()}
                      selectionColor={colors.primaryText}
                      cursorColor={colors.primaryText}
                      keyboardAppearance="dark"
                    />
                  </View>

                  {nameError ? (
                    <View style={styles.feedbackBox}>
                      <Ionicons name="alert-circle-outline" size={17} color={colors.danger} />
                      <Text style={[styles.feedbackText, styles.feedbackTextError]}>{nameError}</Text>
                    </View>
                  ) : null}

                  <View style={styles.nameActions}>
                    <Pressable
                      style={({ pressed }) => [
                        styles.saveButton,
                        !canSaveName && styles.saveButtonDisabled,
                        pressed && canSaveName && styles.pressed,
                      ]}
                      onPress={() => void saveDisplayName()}
                      disabled={!canSaveName}
                      accessibilityRole="button"
                    >
                      {nameBusy ? (
                        <ActivityIndicator size="small" color={colors.textOnPrimary} />
                      ) : (
                        <Text
                          style={[
                            styles.saveButtonText,
                            !canSaveName && styles.saveButtonTextDisabled,
                          ]}
                        >
                          Save name
                        </Text>
                      )}
                    </Pressable>
                    {nameSaved ? (
                      <View style={styles.savedBadge}>
                        <Ionicons name="checkmark-circle" size={16} color={colors.success} />
                        <Text style={styles.savedText}>Saved</Text>
                      </View>
                    ) : null}
                  </View>
                </View>

                {/* --------------------------- Invite & Share -------------------------- */}
                <Text style={styles.sectionLabel}>Invite &amp; Share</Text>
                <View style={styles.card}>
                  <View style={styles.settingRow}>
                    <View style={styles.settingIcon}>
                      <Ionicons name="person-add-outline" size={20} color={colors.primaryText} />
                    </View>
                    <View style={styles.settingText}>
                      <Text style={styles.settingTitle}>Your invite code</Text>
                      <Text style={styles.settingDescription}>
                        Share your link so new people can send you a chat request. You approve every request before they can message or call.
                      </Text>
                    </View>
                  </View>
                  {inviteCode ? (
                    <>
                      <View style={styles.inviteCodeBox}>
                        <Text style={styles.inviteCodeLabel}>CODE</Text>
                        <Text style={styles.inviteCodeText} selectable>{inviteCode}</Text>
                      </View>
                      <View style={styles.inviteActions}>
                        <Pressable
                          style={({ pressed }) => [styles.invitePrimaryButton, pressed && styles.pressed]}
                          onPress={() => void copyInviteLink()}
                          accessibilityRole="button"
                          accessibilityLabel="Copy invite link"
                        >
                          <Ionicons name="copy-outline" size={16} color={colors.textOnPrimary} />
                          <Text style={styles.saveButtonText}>Copy link</Text>
                        </Pressable>
                        <Pressable
                          style={({ pressed }) => [styles.inviteSecondaryButton, pressed && styles.pressed]}
                          onPress={() => void shareInviteLink()}
                          accessibilityRole="button"
                          accessibilityLabel="Share invite link"
                        >
                          <Ionicons name="share-outline" size={16} color={colors.primaryText} />
                          <Text style={styles.inviteSecondaryButtonText}>Share</Text>
                        </Pressable>
                      </View>
                      <Pressable
                        style={({ pressed }) => [styles.inviteRegenerateButton, pressed && styles.pressed]}
                        onPress={promptRegenerateInvite}
                        disabled={inviteBusy}
                        accessibilityRole="button"
                      >
                        {inviteBusy ? (
                          <ActivityIndicator size="small" color={colors.danger} />
                        ) : (
                          <>
                            <Ionicons name="refresh-outline" size={15} color={colors.danger} />
                            <Text style={styles.inviteRegenerateText}>Regenerate code</Text>
                          </>
                        )}
                      </Pressable>
                    </>
                  ) : (
                    <Text style={styles.settingDescription}>
                      Invite codes will appear after supabase_chat_requests_migration.sql is applied.
                    </Text>
                  )}
                </View>

                {/* ----------------------------- Appearance ---------------------------- */}
                <Text style={styles.sectionLabel}>Appearance · Dark themes</Text>
                <View style={styles.card}>
                  <View style={styles.settingRow}>
                    <View style={styles.settingIcon}>
                      <Ionicons name="color-palette-outline" size={20} color={colors.primaryText} />
                    </View>
                    <View style={styles.settingText}>
                      <Text style={styles.settingTitle}>Choose a dark theme</Text>
                      <Text style={styles.settingDescription}>
                        Tap a theme to apply it instantly. Saved on this device.
                      </Text>
                    </View>
                  </View>

                  <View style={styles.themeGrid}>
                    {themes.map((theme) => {
                      const active = theme.id === themeId;
                      return (
                        <Pressable
                          key={theme.id}
                          style={({ pressed }) => [
                            styles.themeCard,
                            active && styles.themeCardActive,
                            pressed && styles.pressed,
                          ]}
                          onPress={() => void setTheme(theme.id)}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          accessibilityLabel={`${theme.name} theme`}
                        >
                          <View style={styles.themeCardTop}>
                            <View
                              style={[
                                styles.themePreview,
                                { backgroundColor: theme.colors.background, borderColor: theme.colors.border },
                              ]}
                            >
                              <View
                                style={[
                                  styles.themePreviewBubble,
                                  { backgroundColor: theme.colors.ownBubble },
                                ]}
                              />
                              <View
                                style={[
                                  styles.themePreviewBubbleSmall,
                                  { backgroundColor: theme.colors.peerBubble },
                                ]}
                              />
                              <View
                                style={[
                                  styles.themePreviewAccent,
                                  { backgroundColor: theme.colors.primaryText },
                                ]}
                              />
                            </View>
                            {active ? (
                              <View style={styles.themeCheck}>
                                <Ionicons name="checkmark" size={14} color={colors.textOnPrimary} />
                              </View>
                            ) : null}
                          </View>
                          <Text style={styles.themeName} numberOfLines={1}>
                            {theme.name}
                          </Text>
                          <Text style={styles.themeDescription} numberOfLines={2}>
                            {theme.description}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>

                {/* ---------------------------- Notifications -------------------------- */}
                <Text style={styles.sectionLabel}>Notifications</Text>
                <View style={styles.card}>
                  <View style={styles.settingRow}>
                    <View style={styles.settingIcon}>
                      <Ionicons name="notifications-outline" size={20} color={colors.primaryText} />
                    </View>
                    <View style={styles.settingText}>
                      <Text style={styles.settingTitle}>Message notifications</Text>
                      <Text style={styles.settingDescription}>
                        Get notified when you send a message and when someone messages you.
                        Turn off to silence all message alerts.
                      </Text>
                    </View>
                    <Switch
                      value={notificationsEnabled}
                      onValueChange={(value) => void toggleNotifications(value)}
                      disabled={notifBusy}
                      trackColor={{ false: colors.surfaceRaised, true: colors.primary }}
                      thumbColor={notificationsEnabled ? colors.textOnPrimary : colors.textMuted}
                      accessibilityLabel="Toggle message notifications"
                    />
                  </View>

                  <View style={styles.divider} />

                  <Pressable
                    style={({ pressed }) => [
                      styles.inlineAction,
                      notifBusy && styles.disabled,
                      pressed && styles.pressed,
                    ]}
                    onPress={() => void sendTestNotification()}
                    disabled={notifBusy}
                    accessibilityRole="button"
                  >
                    <Ionicons name="paper-plane-outline" size={17} color={colors.primaryText} />
                    <Text style={styles.inlineActionText}>
                      {notifBusy ? 'Please wait…' : 'Send a test notification'}
                    </Text>
                  </Pressable>

                  <Text style={styles.permissionHint}>
                    System permission: {notifPermission}
                    {notificationsEnabled ? ' · enabled in app' : ' · disabled in app'}
                  </Text>

                  {notifFeedback ? (
                    <View
                      style={[
                        styles.feedbackBox,
                        notifFeedback.kind === 'error'
                          ? styles.feedbackError
                          : styles.feedbackSuccess,
                      ]}
                    >
                      <Ionicons
                        name={
                          notifFeedback.kind === 'error'
                            ? 'alert-circle-outline'
                            : 'checkmark-circle-outline'
                        }
                        size={17}
                        color={notifFeedback.kind === 'error' ? colors.danger : colors.success}
                      />
                      <Text
                        style={[
                          styles.feedbackText,
                          notifFeedback.kind === 'error'
                            ? styles.feedbackTextError
                            : styles.feedbackTextSuccess,
                        ]}
                      >
                        {notifFeedback.text}
                      </Text>
                    </View>
                  ) : null}
                </View>

                {/* ------------------------------ Privacy ------------------------------ */}
                <Text style={styles.sectionLabel}>Privacy</Text>
                <View style={styles.card}>
                  <View style={styles.settingRow}>
                    <View style={styles.settingIcon}>
                      <Ionicons name="eye-outline" size={20} color={colors.primaryText} />
                    </View>
                    <View style={styles.settingText}>
                      <Text style={styles.settingTitle}>Show my profile photo</Text>
                      <Text style={styles.settingDescription}>
                        {avatarVisible
                          ? 'Everyone can see your photo, except the people you exclude below.'
                          : 'Your photo is hidden. Only the people you allow below can see it.'}
                      </Text>
                    </View>
                    <Switch
                      value={avatarVisible}
                      onValueChange={toggleAvatarVisibility}
                      disabled={privacyBusy}
                      trackColor={{ false: colors.surfaceRaised, true: colors.primary }}
                      thumbColor={avatarVisible ? colors.textOnPrimary : colors.textMuted}
                      accessibilityLabel="Toggle who can see your profile photo"
                    />
                  </View>

                  <Pressable
                    style={({ pressed }) => [
                      styles.settingRowButton,
                      privacyBusy && styles.disabled,
                      pressed && styles.pressed,
                    ]}
                    onPress={() => void openExceptionsModal()}
                    disabled={privacyBusy}
                    accessibilityRole="button"
                    accessibilityLabel="Manage profile photo exceptions"
                  >
                    <View style={[styles.settingIcon, styles.settingIconSmall]}>
                      <Ionicons name="people-outline" size={18} color={colors.primaryText} />
                    </View>
                    <View style={styles.settingText}>
                      <Text style={styles.settingTitle}>
                        {avatarVisible ? 'Hide photo from…' : 'Show photo only to…'}
                      </Text>
                      <Text style={styles.settingDescription}>
                        {exceptionsCount > 0
                          ? `${exceptionsCount} ${exceptionsCount === 1 ? 'person selected' : 'people selected'}`
                          : 'No one selected yet'}
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
                  </Pressable>

                  <View style={styles.divider} />

                  <View style={styles.settingRow}>
                    <View style={styles.settingIcon}>
                      <Ionicons name="mail-outline" size={20} color={colors.primaryText} />
                    </View>
                    <View style={styles.settingText}>
                      <Text style={styles.settingTitle}>Hide my email</Text>
                      <Text style={styles.settingDescription}>
                        Other users only see your display name. Your email stays private unless you
                        turn this off.
                      </Text>
                    </View>
                    <Switch
                      value={hideEmail}
                      onValueChange={toggleHideEmail}
                      disabled={privacyBusy}
                      trackColor={{ false: colors.surfaceRaised, true: colors.primary }}
                      thumbColor={hideEmail ? colors.textOnPrimary : colors.textMuted}
                      accessibilityLabel="Toggle hide email"
                    />
                  </View>

                  <View style={styles.divider} />

                  <View style={styles.settingRow}>
                    <View style={styles.settingIcon}>
                      <Ionicons name="checkmark-done" size={20} color={colors.primaryText} />
                    </View>
                    <View style={styles.settingText}>
                      <Text style={styles.settingTitle}>Blue ticks</Text>
                      <Text style={styles.settingDescription}>
                        {blueTicks
                          ? 'On — read receipts are shared. Others see blue ticks when you read their messages.'
                          : 'Off — others will not see when you read their messages, and you will not see their blue ticks.'}
                      </Text>
                    </View>
                    <Switch
                      value={blueTicks}
                      onValueChange={toggleBlueTicks}
                      disabled={privacyBusy}
                      trackColor={{ false: colors.surfaceRaised, true: colors.primary }}
                      thumbColor={blueTicks ? colors.textOnPrimary : colors.textMuted}
                      accessibilityLabel="Toggle blue ticks"
                    />
                  </View>

                  <View style={styles.divider} />

                  <View style={styles.settingRow}>
                    <View style={styles.settingIcon}>
                      <Ionicons name="time-outline" size={20} color={colors.primaryText} />
                    </View>
                    <View style={styles.settingText}>
                      <Text style={styles.settingTitle}>Hide last seen</Text>
                      <Text style={styles.settingDescription}>
                        {hideLastSeen
                          ? 'Hidden — other users cannot see when you were last active.'
                          : 'Visible — other users see your last seen time in chat.'}
                      </Text>
                    </View>
                    <Switch
                      value={hideLastSeen}
                      onValueChange={toggleHideLastSeen}
                      disabled={privacyBusy}
                      trackColor={{ false: colors.surfaceRaised, true: colors.primary }}
                      thumbColor={hideLastSeen ? colors.textOnPrimary : colors.textMuted}
                      accessibilityLabel="Toggle hide last seen"
                    />
                  </View>

                  <View style={styles.divider} />

                  <Pressable
                    style={({ pressed }) => [styles.settingRowButton, pressed && styles.pressed]}
                    onPress={() => void openBlockedModal()}
                    accessibilityRole="button"
                    accessibilityLabel="Manage blocked contacts"
                  >
                    <View style={[styles.settingIcon, styles.settingIconSmall]}>
                      <Ionicons name="ban-outline" size={18} color={colors.danger} />
                    </View>
                    <View style={styles.settingText}>
                      <Text style={styles.settingTitle}>Blocked contacts</Text>
                      <Text style={styles.settingDescription}>
                        {blockedIds.length > 0
                          ? `${blockedIds.length} ${blockedIds.length === 1 ? 'person' : 'people'} blocked · tap to manage or unblock`
                          : 'No blocked contacts'}
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
                  </Pressable>

                  {privacyFeedback ? (
                    <View
                      style={[
                        styles.feedbackBox,
                        privacyFeedback.kind === 'error'
                          ? styles.feedbackError
                          : styles.feedbackSuccess,
                      ]}
                    >
                      <Ionicons
                        name={
                          privacyFeedback.kind === 'error'
                            ? 'alert-circle-outline'
                            : 'checkmark-circle-outline'
                        }
                        size={17}
                        color={privacyFeedback.kind === 'error' ? colors.danger : colors.success}
                      />
                      <Text
                        style={[
                          styles.feedbackText,
                          privacyFeedback.kind === 'error'
                            ? styles.feedbackTextError
                            : styles.feedbackTextSuccess,
                        ]}
                      >
                        {privacyFeedback.text}
                      </Text>
                    </View>
                  ) : null}
                </View>

                {/* ------------------------------ Account ------------------------------ */}
                <Text style={styles.sectionLabel}>Account</Text>
                <View style={styles.card}>
                  {isAdmin ? (
                    <>
                      <Pressable
                        style={({ pressed }) => [styles.settingRow, pressed && styles.pressed]}
                        onPress={() => router.push('/admin')}
                        accessibilityRole="button"
                        accessibilityLabel="Open admin panel"
                      >
                        <View style={styles.settingIcon}>
                          <Ionicons name="shield-checkmark-outline" size={20} color={colors.primaryText} />
                        </View>
                        <View style={styles.settingText}>
                          <Text style={styles.settingTitle}>Admin panel</Text>
                          <Text style={styles.settingDescription}>
                            Manage users, bans, password resets and admin access.
                          </Text>
                        </View>
                        <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
                      </Pressable>

                      <View style={styles.divider} />
                    </>
                  ) : null}

                  <View style={styles.settingRow}>
                    <View style={styles.settingIcon}>
                      <Ionicons name="mail-outline" size={20} color={colors.primaryText} />
                    </View>
                    <View style={styles.settingText}>
                      <Text style={styles.settingTitle}>Email</Text>
                      <Text style={styles.accountValue} numberOfLines={1}>
                        {email || profile?.email || '—'}
                      </Text>
                      <Text style={styles.settingDescription}>
                        Only you can see this. Others see your display name.
                      </Text>
                    </View>
                  </View>

                  <View style={styles.divider} />

                  <Pressable
                    style={({ pressed }) => [
                      styles.logoutRow,
                      (deleteBusy || !userId) && styles.disabled,
                      pressed && styles.pressed,
                    ]}
                    onPress={confirmDeleteAccount}
                    disabled={deleteBusy || !userId}
                    accessibilityRole="button"
                    accessibilityLabel="Delete account"
                  >
                    <View style={[styles.settingIcon, styles.dangerIcon]}>
                      {deleteBusy ? (
                        <ActivityIndicator size="small" color={colors.danger} />
                      ) : (
                        <Ionicons name="trash-outline" size={20} color={colors.danger} />
                      )}
                    </View>
                    <View style={styles.settingText}>
                      <Text style={styles.logoutText}>Delete account</Text>
                      <Text style={styles.settingDescription}>
                        All your data will be permanently lost.
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={18} color={colors.danger} />
                  </Pressable>

                  <View style={styles.divider} />

                  <Pressable
                    style={({ pressed }) => [styles.logoutRow, pressed && styles.pressed]}
                    onPress={confirmLogout}
                    accessibilityRole="button"
                    accessibilityLabel="Log out"
                  >
                    <View style={[styles.settingIcon, styles.dangerIcon]}>
                      <Ionicons name="log-out-outline" size={20} color={colors.danger} />
                    </View>
                    <Text style={styles.logoutText}>Log out</Text>
                    <Ionicons name="chevron-forward" size={18} color={colors.danger} />
                  </Pressable>
                </View>

                <Text style={styles.footer}>Varta · v{version}</Text>
              </>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* Profile photo exceptions picker */}
      <Modal
        visible={exceptionsVisible}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setExceptionsVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <Pressable
            style={styles.modalBackdrop}
            onPress={() => setExceptionsVisible(false)}
            accessibilityRole="button"
            accessibilityLabel="Close exceptions"
          />
          <View style={[styles.modalSheet, { paddingBottom: safeArea.bottom + 20 }]}>
            <View style={styles.modalHandle} />
            <View style={styles.modalHeader}>
              <View style={styles.modalHeaderText}>
                <Text style={styles.modalTitle}>Profile photo exceptions</Text>
                <Text style={styles.modalSubtitle}>
                  {avatarVisible
                    ? 'Choose people who should NOT see your profile photo.'
                    : 'Choose people who CAN see your profile photo.'}
                </Text>
              </View>
              <Pressable
                onPress={() => setExceptionsVisible(false)}
                style={({ pressed }) => [styles.modalClose, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Close"
                hitSlop={8}
              >
                <Ionicons name="close" size={20} color={colors.text} />
              </Pressable>
            </View>

            <View style={styles.inputRow}>
              <Ionicons name="search" size={17} color={colors.textMuted} />
              <TextInput
                style={styles.input}
                value={exceptionSearch}
                onChangeText={setExceptionSearch}
                placeholder="Search people…"
                placeholderTextColor={colors.textMuted}
                autoCorrect={false}
                selectionColor={colors.primaryText}
                cursorColor={colors.primaryText}
                keyboardAppearance="dark"
              />
            </View>

            <ScrollView
              style={styles.modalList}
              contentContainerStyle={styles.modalListContent}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {exceptionsLoading ? (
                <View style={styles.modalCenter}>
                  <ActivityIndicator color={colors.primaryText} />
                  <Text style={styles.centerText}>Loading people…</Text>
                </View>
              ) : filteredExceptionProfiles.length === 0 ? (
                <View style={styles.modalCenter}>
                  <Text style={styles.centerText}>
                    {exceptionProfiles.length === 0
                      ? 'No other users yet.'
                      : 'No one matches your search.'}
                  </Text>
                </View>
              ) : (
                filteredExceptionProfiles.map((item) => {
                  const name = profileDisplayName(item);
                  const selected = selectedExceptions.includes(item.id);
                  return (
                    <Pressable
                      key={item.id}
                      style={({ pressed }) => [
                        styles.exceptionRow,
                        selected && styles.exceptionRowSelected,
                        pressed && styles.pressed,
                      ]}
                      onPress={() => toggleException(item.id)}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: selected }}
                      accessibilityLabel={`${name}`}
                    >
                      <Avatar name={name} uri={visibleAvatarUri(userId, item)} size={40} />
                      <Text style={styles.exceptionName} numberOfLines={1}>
                        {name}
                      </Text>
                      <View style={[styles.checkbox, selected && styles.checkboxChecked]}>
                        {selected ? (
                          <Ionicons name="checkmark" size={15} color={colors.textOnPrimary} />
                        ) : null}
                      </View>
                    </Pressable>
                  );
                })
              )}
            </ScrollView>

            <View style={styles.modalFooter}>
              <Pressable
                style={({ pressed }) => [styles.modalCancelButton, pressed && styles.pressed]}
                onPress={() => setExceptionsVisible(false)}
                accessibilityRole="button"
              >
                <Text style={styles.modalCancelText}>Cancel</Text>
              </Pressable>
              <Pressable
                style={({ pressed }) => [
                  styles.modalSaveButton,
                  exceptionsSaving && styles.disabled,
                  pressed && styles.pressed,
                ]}
                onPress={() => void saveExceptions()}
                disabled={exceptionsSaving}
                accessibilityRole="button"
              >
                {exceptionsSaving ? (
                  <ActivityIndicator size="small" color={colors.textOnPrimary} />
                ) : (
                  <Text style={styles.modalSaveText}>
                    Save ({selectedExceptions.length})
                  </Text>
                )}
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Blocked contacts */}
      <Modal
        visible={blockedVisible}
        transparent
        animationType="slide"
        statusBarTranslucent
        onRequestClose={() => setBlockedVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <Pressable
            style={styles.modalBackdrop}
            onPress={() => setBlockedVisible(false)}
            accessibilityRole="button"
            accessibilityLabel="Close blocked contacts"
          />
          <View style={[styles.modalSheet, { paddingBottom: safeArea.bottom + 20 }]}>
            <View style={styles.modalHandle} />
            <View style={styles.modalHeader}>
              <View style={styles.modalHeaderText}>
                <Text style={styles.modalTitle}>Blocked contacts</Text>
                <Text style={styles.modalSubtitle}>
                  Unblock someone to allow messages and calls again.
                </Text>
              </View>
              <Pressable
                onPress={() => setBlockedVisible(false)}
                style={({ pressed }) => [styles.modalClose, pressed && styles.pressed]}
                accessibilityRole="button"
                accessibilityLabel="Close"
                hitSlop={8}
              >
                <Ionicons name="close" size={20} color={colors.text} />
              </Pressable>
            </View>

            <ScrollView
              style={styles.modalList}
              contentContainerStyle={styles.modalListContent}
              showsVerticalScrollIndicator={false}
            >
              {blockedLoading ? (
                <View style={styles.modalCenter}>
                  <ActivityIndicator color={colors.primaryText} />
                  <Text style={styles.centerText}>Loading blocked contacts…</Text>
                </View>
              ) : blockedProfiles.length === 0 ? (
                <View style={styles.modalCenter}>
                  <Text style={styles.centerText}>
                    {blockedIds.length === 0
                      ? 'You have not blocked anyone.'
                      : 'Blocked profiles are no longer available.'}
                  </Text>
                </View>
              ) : (
                blockedProfiles.map((item) => {
                  const name = profileDisplayName(item);
                  return (
                    <View key={item.id} style={styles.exceptionRow}>
                      <Avatar name={name} uri={visibleAvatarUri(userId, item)} size={40} />
                      <Text style={styles.exceptionName} numberOfLines={1}>
                        {name}
                      </Text>
                      <Pressable
                        onPress={() => confirmedUnblock(item)}
                        disabled={unblockingId === item.id}
                        style={({ pressed }) => [styles.settingRowButton, pressed && styles.pressed]}
                        accessibilityRole="button"
                        accessibilityLabel={`Unblock ${name}`}
                      >
                        {unblockingId === item.id ? (
                          <ActivityIndicator size="small" color={colors.danger} />
                        ) : (
                          <Text style={styles.blockedUnblockText}>Unblock</Text>
                        )}
                      </Pressable>
                    </View>
                  );
                })
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = createThemedStyles(() => ({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  flex: {
    flex: 1,
  },
  scrollContent: {
    paddingTop: 8,
    paddingBottom: 32,
  },
  content: {
    width: '100%',
    alignSelf: 'center',
  },
  header: {
    marginBottom: 18,
  },
  title: {
    fontSize: 24,
    fontWeight: '800',
    color: colors.text,
    letterSpacing: -0.5,
  },
  subtitle: {
    marginTop: 2,
    fontSize: 13,
    color: colors.textMuted,
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    color: colors.textMuted,
    marginBottom: 8,
    marginTop: 16,
    paddingHorizontal: 2,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
  },
  inviteCodeBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    marginTop: 14,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.border,
  },
  inviteCodeLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
    color: colors.textMuted,
  },
  inviteCodeText: {
    fontSize: 19,
    fontWeight: '800',
    letterSpacing: 2,
    color: colors.primaryText,
  },
  inviteActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 12,
  },
  invitePrimaryButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 42,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  inviteSecondaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    flex: 1,
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.border,
  },
  inviteSecondaryButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.primaryText,
  },
  inviteRegenerateButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    marginTop: 12,
    paddingVertical: 6,
  },
  inviteRegenerateText: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.danger,
  },
  centerCard: {
    alignItems: 'center',
    paddingVertical: 36,
    gap: 10,
  },
  centerTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: colors.text,
  },
  centerText: {
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
    textAlign: 'center',
  },
  errorIcon: {
    width: 64,
    height: 64,
    borderRadius: 20,
    backgroundColor: colors.dangerSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 2,
  },
  primaryButton: {
    marginTop: 6,
    minHeight: 44,
    paddingHorizontal: 20,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.textOnPrimary,
  },
  avatarArea: {
    alignItems: 'center',
    paddingTop: 4,
    paddingBottom: 4,
  },
  avatarButton: {
    position: 'relative',
  },
  avatar: {
    borderWidth: 2,
    borderColor: colors.border,
  },
  avatarOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cameraBadge: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    width: 32,
    height: 32,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
    borderWidth: 3,
    borderColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarName: {
    marginTop: 12,
    fontSize: 18,
    fontWeight: '700',
    color: colors.text,
    maxWidth: '90%',
  },
  photoButtons: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    marginTop: 10,
  },
  secondaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: radius.pill,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.border,
  },
  secondaryButtonText: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.primaryText,
  },
  ghostButton: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: radius.pill,
  },
  ghostButtonText: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.danger,
  },
  uploadProgress: {
    width: '100%',
    marginTop: 14,
    gap: 6,
  },
  uploadProgressText: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.primaryText,
    textAlign: 'center',
  },
  progressTrack: {
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.primarySoft,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  feedbackBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    width: '100%',
    marginTop: 12,
    padding: 10,
    borderRadius: radius.md,
    backgroundColor: colors.dangerSoft,
  },
  feedbackError: {
    backgroundColor: colors.dangerSoft,
  },
  feedbackSuccess: {
    backgroundColor: colors.successSoft,
  },
  feedbackText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  feedbackTextError: {
    color: colors.danger,
  },
  feedbackTextSuccess: {
    color: colors.success,
  },
  divider: {
    height: 1,
    backgroundColor: colors.border,
    marginVertical: 16,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.text,
    marginBottom: 7,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    backgroundColor: colors.background,
  },
  input: {
    flex: 1,
    paddingVertical: 12,
    fontSize: 15,
    color: colors.text,
  },
  nameActions: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 12,
  },
  saveButton: {
    minHeight: 42,
    paddingHorizontal: 18,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveButtonDisabled: {
    backgroundColor: colors.surfaceRaised,
  },
  saveButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.textOnPrimary,
  },
  saveButtonTextDisabled: {
    color: colors.textMuted,
  },
  savedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  savedText: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.success,
  },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  settingRowButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 14,
    paddingVertical: 4,
  },
  settingIcon: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  settingIconSmall: {
    width: 34,
    height: 34,
    borderRadius: radius.sm,
  },
  dangerIcon: {
    backgroundColor: colors.dangerSoft,
  },
  settingText: {
    flex: 1,
    gap: 3,
  },
  settingTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  settingTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.text,
  },
  settingDescription: {
    fontSize: 12.5,
    lineHeight: 17,
    color: colors.textMuted,
  },
  accountValue: {
    fontSize: 13.5,
    color: colors.textMuted,
  },
  inlineAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  inlineActionText: {
    fontSize: 13.5,
    fontWeight: '600',
    color: colors.primaryText,
  },
  permissionHint: {
    marginTop: 8,
    fontSize: 11.5,
    color: colors.textMuted,
    textTransform: 'capitalize',
  },
  themeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 14,
  },
  themeCard: {
    width: '47%',
    flexGrow: 1,
    padding: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
    gap: 4,
  },
  themeCardActive: {
    borderColor: colors.primaryText,
    backgroundColor: colors.primarySoft,
  },
  themeCardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  themePreview: {
    width: 62,
    height: 40,
    borderRadius: 10,
    borderWidth: 1,
    padding: 5,
    justifyContent: 'space-between',
  },
  themePreviewBubble: {
    alignSelf: 'flex-end',
    width: 26,
    height: 8,
    borderRadius: 4,
  },
  themePreviewBubbleSmall: {
    alignSelf: 'flex-start',
    width: 20,
    height: 7,
    borderRadius: 4,
  },
  themePreviewAccent: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  themeCheck: {
    width: 22,
    height: 22,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  themeName: {
    fontSize: 13.5,
    fontWeight: '700',
    color: colors.text,
  },
  themeDescription: {
    fontSize: 11.5,
    lineHeight: 15,
    color: colors.textMuted,
  },
  logoutRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 2,
  },
  logoutText: {
    flex: 1,
    fontSize: 15,
    fontWeight: '600',
    color: colors.danger,
  },
  footer: {
    marginTop: 20,
    fontSize: 12,
    color: colors.textMuted,
    textAlign: 'center',
  },
  pressed: {
    opacity: 0.7,
  },
  disabled: {
    opacity: 0.45,
  },
  /* ------------------------------- Modal styles ------------------------------ */
  modalOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
  },
  modalBackdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  modalSheet: {
    maxHeight: '84%',
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 20,
    gap: 12,
  },
  modalHandle: {
    alignSelf: 'center',
    width: 42,
    height: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.border,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  modalHeaderText: {
    flex: 1,
    gap: 3,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: colors.text,
  },
  modalSubtitle: {
    fontSize: 12.5,
    lineHeight: 17,
    color: colors.textMuted,
  },
  modalClose: {
    width: 34,
    height: 34,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalList: {
    flexGrow: 0,
    maxHeight: 340,
  },
  modalListContent: {
    gap: 8,
    paddingBottom: 4,
  },
  modalCenter: {
    alignItems: 'center',
    paddingVertical: 28,
    gap: 8,
  },
  exceptionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    padding: 10,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
  },
  exceptionRowSelected: {
    borderColor: colors.primaryText,
    backgroundColor: colors.primarySoft,
  },
  exceptionName: {
    flex: 1,
    fontSize: 14.5,
    fontWeight: '600',
    color: colors.text,
  },
  blockedUnblockText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: colors.danger,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  checkbox: {
    width: 24,
    height: 24,
    borderRadius: 7,
    borderWidth: 1.5,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxChecked: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  modalFooter: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 2,
  },
  modalCancelButton: {
    flex: 1,
    minHeight: 46,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalCancelText: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.text,
  },
  modalSaveButton: {
    flex: 1.4,
    minHeight: 46,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalSaveText: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.textOnPrimary,
  },
}));
