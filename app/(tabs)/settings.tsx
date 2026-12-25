import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import Constants from 'expo-constants';

import { showAlert, confirmAction } from '../../lib/alert';
import { Avatar } from '../../components/Avatar';
import { toPickedAttachment, uploadMediaToCloudinary, validatePickedMedia } from '../../lib/cloudinary';
import { profileDisplayName } from '../../lib/format';
import { useResponsiveLayout } from '../../lib/layout';
import { supabase } from '../../lib/supabase';
import { colors, radius } from '../../lib/theme';
import type { Profile } from '../../lib/types';

type Feedback = {
  kind: 'success' | 'error';
  text: string;
};

const MAX_DISPLAY_NAME_LENGTH = 40;

export default function SettingsScreen() {
  const { width, horizontalPadding, contentMaxWidth, keyboardBehavior } = useResponsiveLayout();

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

  const hasLoadedRef = useRef(false);

  const loadProfile = useCallback(async (showSpinner: boolean) => {
    if (showSpinner) setLoading(true);
    setLoadError(null);
    setFeedback(null);
    setNameError(null);
    setNameSaved(false);

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const user = session?.user;
      if (!user) {
        setLoadError('You are not signed in.');
        return;
      }

      setUserId(user.id);
      setEmail(user.email ?? '');

      const result = await supabase.from('profiles').select('*').eq('id', user.id).maybeSingle();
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
      hasLoadedRef.current = true;
    } catch (unexpected) {
      setLoadError(
        unexpected instanceof Error ? unexpected.message : 'Failed to load your profile.',
      );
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

  async function updateProfile(
    patch: Partial<Pick<Profile, 'display_name' | 'avatar_url'>>,
  ): Promise<Profile> {
    if (!userId) throw new Error('You are not signed in.');
    const { data, error } = await supabase
      .from('profiles')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', userId)
      .select('*')
      .single();
    if (error) throw error;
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

  function confirmLogout() {
    confirmAction({
      title: 'Log out',
      message: 'Are you sure you want to log out of Varta?',
      confirmText: 'Log out',
      destructive: true,
      onConfirm: () => {
        void supabase.auth.signOut().then(({ error: signOutError }) => {
          if (signOutError) {
            showAlert('Log out failed', signOutError.message);
          }
        });
      },
    });
  }

  const avatarSize = Math.min(104, Math.max(84, Math.round(width * 0.25)));
  const effectiveName = displayName.trim() || profileDisplayName(profile);
  const nameChanged = displayName.trim() !== (profile?.display_name ?? '').trim();
  const canSaveName = nameChanged && !nameBusy;
  const version = Constants.expoConfig?.version ?? '1.0.0';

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
              <Text style={styles.title}>Settings</Text>
              <Text style={styles.subtitle}>Profile, appearance & account</Text>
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
              </View>
            ) : (
              <>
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

                <Text style={styles.sectionLabel}>Appearance</Text>
                <View style={styles.card}>
                  <View style={styles.settingRow}>
                    <View style={styles.settingIcon}>
                      <Ionicons name="moon" size={20} color={colors.primaryText} />
                    </View>
                    <View style={styles.settingText}>
                      <View style={styles.settingTitleRow}>
                        <Text style={styles.settingTitle}>AMOLED Dark</Text>
                        <View style={styles.activeBadge}>
                          <Text style={styles.activeBadgeText}>On</Text>
                        </View>
                      </View>
                      <Text style={styles.settingDescription}>
                        True black backgrounds with a violet accent — easy on the eyes and saves
                        battery on OLED screens.
                      </Text>
                    </View>
                  </View>
                </View>

                <Text style={styles.sectionLabel}>Account</Text>
                <View style={styles.card}>
                  <View style={styles.settingRow}>
                    <View style={styles.settingIcon}>
                      <Ionicons name="mail-outline" size={20} color={colors.primaryText} />
                    </View>
                    <View style={styles.settingText}>
                      <Text style={styles.settingTitle}>Email</Text>
                      <Text style={styles.accountValue} numberOfLines={1}>
                        {email || profile?.email || '—'}
                      </Text>
                    </View>
                  </View>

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
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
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
    fontSize: 28,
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
    height: StyleSheet.hairlineWidth,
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
  settingIcon: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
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
  activeBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.border,
  },
  activeBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.primaryText,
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
});
