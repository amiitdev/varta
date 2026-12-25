import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { AuthError } from '@supabase/supabase-js';

import { supabase } from '../../lib/supabase';
import { setPasswordRecoveryInProgress } from '../../lib/passwordRecovery';
import { useResponsiveLayout } from '../../lib/layout';
import { colors, radius, createThemedStyles } from '../../lib/theme';
import { useTheme } from '../../lib/ThemeContext';

type Step = 'email' | 'reset';

const EMAIL_PATTERN = /^\S+@\S+\.\S+$/;
const MIN_PASSWORD_LENGTH = 6;
const CODE_LENGTH = 6;
const RESEND_COOLDOWN_SECONDS = 60;

function friendlyRecoveryError(error: unknown, fallback: string): string {
  const candidate = error as Partial<AuthError> | null;
  const code = typeof candidate?.code === 'string' ? candidate.code : '';
  const message =
    typeof candidate?.message === 'string' && candidate.message.trim()
      ? candidate.message
      : fallback;

  if (code === 'otp_expired' || /expired/i.test(message)) {
    return 'That code has expired or is no longer valid. Request a new code and try again.';
  }
  if (code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit' || /rate limit/i.test(message)) {
    return 'Too many attempts. Please wait a minute before requesting another code.';
  }
  if (/invalid.*(otp|token)|token.*invalid|invalid.*code/i.test(message)) {
    return 'That code is incorrect. Check the 6 digits and try again.';
  }
  if (code === 'same_password' || /different from the old password/i.test(message)) {
    return 'Your new password must be different from your current password.';
  }
  if (/password/i.test(message) && /(short|least|characters)/i.test(message)) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  return message;
}

export default function ResetPasswordScreen() {
  useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ email?: string }>();
  const { horizontalPadding, isTablet, keyboardBehavior } = useResponsiveLayout();

  const initialEmail =
    typeof params.email === 'string' ? params.email.trim().toLowerCase() : '';

  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // True once verifyOtp succeeded — the user now has a temporary recovery
  // session and only needs to save the new password.
  const [sessionReady, setSessionReady] = useState(false);
  const recoverySessionRef = useRef(false);

  // Resend cooldown countdown.
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setInterval(() => {
      setCooldown((seconds) => (seconds <= 1 ? 0 : seconds - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  // Leaving the screen (back gesture, hardware back, redirect) while a recovery
  // session exists must revoke it, otherwise the user is left signed in without
  // having set a password. Keep the redirect guard paused until sign-out ends.
  useEffect(() => {
    return () => {
      if (recoverySessionRef.current) {
        recoverySessionRef.current = false;
        void supabase.auth
          .signOut({ scope: 'local' })
          .catch(() => {})
          .finally(() => setPasswordRecoveryInProgress(false));
      } else {
        setPasswordRecoveryInProgress(false);
      }
    };
  }, []);

  async function abandonRecoverySession() {
    if (recoverySessionRef.current) {
      try {
        await supabase.auth.signOut({ scope: 'local' });
      } catch {
        // Best-effort: the session is cleared locally by supabase-js anyway.
      }
      recoverySessionRef.current = false;
    }
    setSessionReady(false);
    setPasswordRecoveryInProgress(false);
  }

  async function handleSendCode() {
    if (submitting) return;
    setError(null);
    setNotice(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(cleanEmail)) {
      setError('Enter a valid email address.');
      return;
    }

    setSubmitting(true);
    try {
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(cleanEmail);
      if (resetError) {
        setError(friendlyRecoveryError(resetError, 'Could not send the reset code. Please try again.'));
        return;
      }
      setEmail(cleanEmail);
      setCode('');
      setPassword('');
      setConfirmPassword('');
      setSessionReady(false);
      setStep('reset');
      setCooldown(RESEND_COOLDOWN_SECONDS);
      setNotice(
        `If an account exists for ${cleanEmail}, we sent a 6-digit reset code. Check your inbox and spam folder.`,
      );
    } catch (unexpected) {
      setError(
        unexpected instanceof Error ? unexpected.message : 'Could not send the reset code. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResendCode() {
    if (resending || submitting || cooldown > 0) return;
    setError(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(cleanEmail)) {
      setError('Enter a valid email address first.');
      return;
    }

    setResending(true);
    try {
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(cleanEmail);
      if (resetError) {
        setError(friendlyRecoveryError(resetError, 'Could not resend the code. Please try again.'));
        return;
      }
      setCooldown(RESEND_COOLDOWN_SECONDS);
      setNotice(`A new code is on its way to ${cleanEmail}. The previous code no longer works.`);
    } catch (unexpected) {
      setError(
        unexpected instanceof Error ? unexpected.message : 'Could not resend the code. Please try again.',
      );
    } finally {
      setResending(false);
    }
  }

  async function handleResetSubmit() {
    if (submitting) return;
    if (resending) return;
    setError(null);
    setNotice(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!sessionReady) {
      if (code.length !== CODE_LENGTH) {
        setError(`Enter the ${CODE_LENGTH}-digit code from your email.`);
        return;
      }
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      if (!sessionReady) {
        // Pause the root redirect before the recovery session exists.
        setPasswordRecoveryInProgress(true);
        const { data, error: verifyError } = await supabase.auth.verifyOtp({
          type: 'recovery',
          email: cleanEmail,
          token: code,
        });
        if (verifyError || !data.session) {
          setPasswordRecoveryInProgress(false);
          setError(
            friendlyRecoveryError(verifyError, 'That code is incorrect or has expired. Request a new one.'),
          );
          return;
        }
        recoverySessionRef.current = true;
        setSessionReady(true);
      }

      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) {
        // Keep the recovery session so the user can retry without a new code.
        setError(friendlyRecoveryError(updateError, 'Could not update your password. Please try again.'));
        return;
      }

      // Password saved: revoke sessions on every device and require a fresh
      // sign-in with the new password.
      try {
        await supabase.auth.signOut({ scope: 'global' });
      } catch {
        // Fall back to clearing this device's session below.
      }
      const { data: stillSignedIn } = await supabase.auth.getSession();
      if (stillSignedIn.session) {
        await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
      }
      recoverySessionRef.current = false;
      setSessionReady(false);
      setPasswordRecoveryInProgress(false);

      router.replace({
        pathname: '/(auth)/login',
        params: {
          email: cleanEmail,
          notice: 'Password updated. Sign in with your new password.',
          noticeAt: String(Date.now()),
        },
      });
    } catch (unexpected) {
      if (!recoverySessionRef.current) {
        setPasswordRecoveryInProgress(false);
      }
      setError(
        unexpected instanceof Error ? unexpected.message : 'Something went wrong. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleChangeEmail() {
    if (submitting || resending) return;
    await abandonRecoverySession();
    setStep('email');
    setCode('');
    setPassword('');
    setConfirmPassword('');
    setCooldown(0);
    setError(null);
    setNotice(null);
  }

  async function handleBackToSignIn() {
    if (submitting || resending) return;
    await abandonRecoverySession();
    router.replace({
      pathname: '/(auth)/login',
      params: email.trim() ? { email: email.trim().toLowerCase() } : {},
    });
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <KeyboardAvoidingView style={styles.flex} behavior={keyboardBehavior}>
        <ScrollView
          contentContainerStyle={[
            styles.scrollContent,
            { paddingHorizontal: horizontalPadding + 4 },
          ]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.brand}>
            <View style={styles.logo}>
              <Ionicons name="key-outline" size={30} color={colors.textOnPrimary} />
            </View>
            <Text style={styles.title}>Reset password</Text>
            <Text style={styles.subtitle}>
              {step === 'email'
                ? 'We will email you a 6-digit code to verify it is you.'
                : 'Enter the code from your email and choose a new password.'}
            </Text>
          </View>

          <View style={[styles.card, { maxWidth: isTablet ? 480 : 420 }]}>
            {step === 'email' ? (
              <>
                <View style={styles.field}>
                  <Text style={styles.label}>Email</Text>
                  <View style={styles.inputRow}>
                    <Ionicons name="mail-outline" size={20} color={colors.textMuted} />
                    <TextInput
                      style={styles.input}
                      value={email}
                      onChangeText={(value) => {
                        setEmail(value);
                        setError(null);
                      }}
                      placeholder="you@example.com"
                      placeholderTextColor={colors.textMuted}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete="email"
                      textContentType="emailAddress"
                      editable={!submitting}
                      returnKeyType="done"
                      onSubmitEditing={() => void handleSendCode()}
                      keyboardAppearance="dark"
                      selectionColor={colors.primaryText}
                      cursorColor={colors.primaryText}
                    />
                  </View>
                </View>

                {error ? (
                  <View style={styles.errorBox}>
                    <Ionicons name="alert-circle" size={18} color={colors.danger} />
                    <Text style={styles.errorText}>{error}</Text>
                  </View>
                ) : null}

                <Pressable
                  style={({ pressed }) => [
                    styles.primaryButton,
                    submitting && styles.buttonDisabled,
                    pressed && !submitting && styles.buttonPressed,
                  ]}
                  onPress={() => void handleSendCode()}
                  disabled={submitting}
                  accessibilityRole="button"
                  accessibilityLabel="Send reset code"
                >
                  {submitting ? (
                    <ActivityIndicator color={colors.textOnPrimary} />
                  ) : (
                    <Text style={styles.primaryButtonText}>Send reset code</Text>
                  )}
                </Pressable>

                <Pressable
                  style={styles.secondaryButton}
                  onPress={() => void handleBackToSignIn()}
                  disabled={submitting}
                  accessibilityRole="button"
                >
                  <Text style={styles.secondaryButtonText}>Back to sign in</Text>
                </Pressable>
              </>
            ) : (
              <>
                <View style={styles.emailChip}>
                  <Ionicons name="mail-open-outline" size={18} color={colors.primaryText} />
                  <Text style={styles.emailChipText} numberOfLines={1}>
                    {email}
                  </Text>
                </View>

                {notice ? (
                  <View style={styles.noticeBox}>
                    <Ionicons name="information-circle" size={18} color={colors.primaryText} />
                    <Text style={styles.noticeText}>{notice}</Text>
                  </View>
                ) : null}

                {sessionReady ? (
                  <View style={styles.noticeBox}>
                    <Ionicons name="checkmark-circle" size={18} color={colors.success} />
                    <Text style={styles.noticeText}>
                      Code verified. Choose a new password to finish.
                    </Text>
                  </View>
                ) : (
                  <View style={styles.field}>
                    <Text style={styles.label}>Reset code</Text>
                    <View style={styles.inputRow}>
                      <Ionicons name="keypad-outline" size={20} color={colors.textMuted} />
                      <TextInput
                        style={[styles.input, styles.codeInput]}
                        value={code}
                        onChangeText={(value) => {
                          setCode(value.replace(/\D/g, '').slice(0, CODE_LENGTH));
                          setError(null);
                        }}
                        placeholder="6-digit code"
                        placeholderTextColor={colors.textMuted}
                        keyboardType="number-pad"
                        maxLength={CODE_LENGTH}
                        autoComplete="one-time-code"
                        textContentType="oneTimeCode"
                        editable={!submitting && !sessionReady}
                        returnKeyType="next"
                        keyboardAppearance="dark"
                        selectionColor={colors.primaryText}
                        cursorColor={colors.primaryText}
                      />
                    </View>
                  </View>
                )}

                <View style={styles.field}>
                  <Text style={styles.label}>New password</Text>
                  <View style={styles.inputRow}>
                    <Ionicons name="lock-closed-outline" size={20} color={colors.textMuted} />
                    <TextInput
                      style={styles.input}
                      value={password}
                      onChangeText={(value) => {
                        setPassword(value);
                        setError(null);
                      }}
                      placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
                      placeholderTextColor={colors.textMuted}
                      secureTextEntry={!showPassword}
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete="new-password"
                      textContentType="newPassword"
                      editable={!submitting}
                      returnKeyType="next"
                      keyboardAppearance="dark"
                      selectionColor={colors.primaryText}
                      cursorColor={colors.primaryText}
                    />
                    <Pressable
                      onPress={() => setShowPassword((visible) => !visible)}
                      hitSlop={10}
                      accessibilityRole="button"
                      accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
                    >
                      <Ionicons
                        name={showPassword ? 'eye-off-outline' : 'eye-outline'}
                        size={20}
                        color={colors.textMuted}
                      />
                    </Pressable>
                  </View>
                </View>

                <View style={styles.field}>
                  <Text style={styles.label}>Confirm new password</Text>
                  <View style={styles.inputRow}>
                    <Ionicons name="lock-closed-outline" size={20} color={colors.textMuted} />
                    <TextInput
                      style={styles.input}
                      value={confirmPassword}
                      onChangeText={(value) => {
                        setConfirmPassword(value);
                        setError(null);
                      }}
                      placeholder="Type it again"
                      placeholderTextColor={colors.textMuted}
                      secureTextEntry={!showPassword}
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete="new-password"
                      textContentType="newPassword"
                      editable={!submitting}
                      returnKeyType="done"
                      onSubmitEditing={() => void handleResetSubmit()}
                      keyboardAppearance="dark"
                      selectionColor={colors.primaryText}
                      cursorColor={colors.primaryText}
                    />
                  </View>
                </View>

                {error ? (
                  <View style={styles.errorBox}>
                    <Ionicons name="alert-circle" size={18} color={colors.danger} />
                    <Text style={styles.errorText}>{error}</Text>
                  </View>
                ) : null}

                <Pressable
                  style={({ pressed }) => [
                    styles.primaryButton,
                    submitting && styles.buttonDisabled,
                    pressed && !submitting && styles.buttonPressed,
                  ]}
                  onPress={() => void handleResetSubmit()}
                  disabled={submitting}
                  accessibilityRole="button"
                  accessibilityLabel="Set new password"
                >
                  {submitting ? (
                    <ActivityIndicator color={colors.textOnPrimary} />
                  ) : (
                    <Text style={styles.primaryButtonText}>Set new password</Text>
                  )}
                </Pressable>

                <View style={styles.rowActions}>
                  {!sessionReady ? (
                    <Pressable
                      onPress={() => void handleResendCode()}
                      disabled={resending || submitting || cooldown > 0}
                      hitSlop={6}
                      accessibilityRole="button"
                      accessibilityLabel="Resend reset code"
                      style={({ pressed }) => [
                        pressed && styles.buttonPressed,
                        (resending || cooldown > 0 || submitting) && styles.actionDisabled,
                      ]}
                    >
                      <Text style={styles.linkText}>
                        {resending
                          ? 'Sending…'
                          : cooldown > 0
                            ? `Resend code in ${cooldown}s`
                            : 'Resend code'}
                      </Text>
                    </Pressable>
                  ) : null}

                  <Pressable
                    onPress={() => void handleChangeEmail()}
                    disabled={submitting || resending}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel="Use a different email"
                    style={({ pressed }) => [
                      pressed && styles.buttonPressed,
                      (submitting || resending) && styles.actionDisabled,
                    ]}
                  >
                    <Text style={styles.linkText}>Use a different email</Text>
                  </Pressable>
                </View>

                <Pressable
                  style={styles.secondaryButton}
                  onPress={() => void handleBackToSignIn()}
                  disabled={submitting || resending}
                  accessibilityRole="button"
                >
                  <Text style={styles.secondaryButtonText}>Back to sign in</Text>
                </Pressable>
              </>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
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
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 32,
  },
  brand: {
    alignItems: 'center',
    marginBottom: 28,
  },
  logo: {
    width: 72,
    height: 72,
    borderRadius: 22,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
    shadowColor: colors.primary,
    shadowOpacity: 0.3,
    shadowOffset: { width: 0, height: 8 },
    shadowRadius: 16,
    elevation: 6,
  },
  title: {
    fontSize: 26,
    fontWeight: '800',
    color: colors.text,
    letterSpacing: -0.5,
  },
  subtitle: {
    marginTop: 6,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
    textAlign: 'center',
    paddingHorizontal: 16,
  },
  card: {
    width: '100%',
    alignSelf: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: 20,
    borderWidth: 1,
    borderColor: colors.border,
    shadowColor: '#000000',
    shadowOpacity: 0.5,
    shadowOffset: { width: 0, height: 10 },
    shadowRadius: 24,
    elevation: 3,
  },
  field: {
    marginBottom: 16,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.text,
    marginBottom: 6,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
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
  codeInput: {
    letterSpacing: 4,
    fontSize: 18,
    fontWeight: '700',
  },
  emailChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'center',
    backgroundColor: colors.primarySoft,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: 8,
    paddingHorizontal: 14,
    marginBottom: 16,
    maxWidth: '100%',
  },
  emailChipText: {
    flexShrink: 1,
    fontSize: 13.5,
    fontWeight: '600',
    color: colors.primaryText,
  },
  errorBox: {
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: 'rgba(255, 123, 123, 0.25)',
    borderRadius: radius.sm,
    padding: 10,
    marginBottom: 14,
  },
  errorText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: colors.danger,
  },
  noticeBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    padding: 10,
    marginBottom: 14,
  },
  noticeText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    color: colors.primaryText,
  },
  primaryButton: {
    alignSelf: 'stretch',
    minHeight: 50,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  buttonPressed: {
    opacity: 0.75,
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  primaryButtonText: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.textOnPrimary,
  },
  secondaryButton: {
    alignSelf: 'stretch',
    minHeight: 46,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 10,
    paddingHorizontal: 16,
  },
  secondaryButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.textMuted,
  },
  rowActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 18,
    marginTop: 14,
  },
  linkText: {
    fontSize: 13.5,
    fontWeight: '600',
    color: colors.primaryText,
  },
  actionDisabled: {
    opacity: 0.45,
  },
}));
