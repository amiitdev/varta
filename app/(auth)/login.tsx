import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { supabase } from '../../lib/supabase';
import { useResponsiveLayout } from '../../lib/layout';
import { colors, radius, createThemedStyles } from '../../lib/theme';
import { useTheme } from '../../lib/ThemeContext';

type Mode = 'login' | 'signup';

const EMAIL_PATTERN = /^\S+@\S+\.\S+$/;
const MIN_PASSWORD_LENGTH = 6;

export default function LoginScreen() {
  useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ email?: string; notice?: string; noticeAt?: string }>();
  const { horizontalPadding, isTablet, keyboardBehavior } = useResponsiveLayout();
  const [mode, setMode] = useState<Mode>('login');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState(
    typeof params.email === 'string' ? params.email.trim() : '',
  );
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [awaitingConfirmation, setAwaitingConfirmation] = useState(false);

  // Returning from the reset-password screen: prefill the email and show the
  // success message passed via route params.
  const paramEmail = typeof params.email === 'string' ? params.email.trim() : '';
  const paramNotice = typeof params.notice === 'string' ? params.notice : '';
  const paramNoticeAt = typeof params.noticeAt === 'string' ? params.noticeAt : '';
  useEffect(() => {
    if (paramEmail) setEmail(paramEmail);
  }, [paramEmail]);
  useEffect(() => {
    if (!paramNotice) return;
    setMode('login');
    setAwaitingConfirmation(false);
    setPassword('');
    setError(null);
    setNotice(paramNotice);
  }, [paramNotice, paramNoticeAt]);

  function goToForgotPassword() {
    if (submitting) return;
    const cleanEmail = email.trim().toLowerCase();
    router.push({
      pathname: '/(auth)/reset-password',
      params: cleanEmail ? { email: cleanEmail } : {},
    });
  }

  function switchMode(nextMode: Mode) {
    if (submitting || nextMode === mode) return;
    setMode(nextMode);
    setError(null);
    setNotice(null);
    setAwaitingConfirmation(false);
  }

  async function handleSubmit() {
    if (submitting) return;

    setError(null);
    setNotice(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(cleanEmail)) {
      setError('Enter a valid email address.');
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'login') {
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password,
        });

        if (signInError) {
          if (signInError.code === 'email_not_confirmed' || /not confirmed/i.test(signInError.message)) {
            setAwaitingConfirmation(true);
            setError('Your email is not confirmed yet. Check your inbox or resend the confirmation link.');
          } else {
            setError(signInError.message);
          }
          return;
        }
        // Success: the auth listener in app/_layout.tsx redirects to (tabs).
      } else {
        const { data, error: signUpError } = await supabase.auth.signUp({
          email: cleanEmail,
          password,
          options: {
            data: {
              display_name: displayName.trim() || cleanEmail.split('@')[0],
            },
          },
        });

        if (signUpError) {
          setError(signUpError.message);
          return;
        }

        if (!data.session) {
          // Email confirmation is enabled in the Supabase project.
          setAwaitingConfirmation(true);
          setNotice(
            'Account created. We sent a confirmation link to your email — open it, then come back and sign in.',
          );
        }
        // If a session was returned, confirmation is disabled and the root
        // layout will redirect straight to the chat list.
      }
    } catch (unexpected) {
      setError(unexpected instanceof Error ? unexpected.message : 'Something went wrong. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResendConfirmation() {
    if (resending) return;
    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(cleanEmail)) {
      setError('Enter your email address first, then tap resend.');
      return;
    }

    setError(null);
    setNotice(null);
    setResending(true);
    try {
      const { error: resendError } = await supabase.auth.resend({
        type: 'signup',
        email: cleanEmail,
      });
      if (resendError) {
        setError(resendError.message);
      } else {
        setNotice('Confirmation email sent. Check your spam folder if it does not arrive within a minute.');
      }
    } catch (unexpected) {
      setError(unexpected instanceof Error ? unexpected.message : 'Could not resend the email.');
    } finally {
      setResending(false);
    }
  }

  function backToSignIn() {
    setAwaitingConfirmation(false);
    setMode('login');
    setError(null);
    setNotice(null);
    setPassword('');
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
              <Ionicons name="chatbubbles" size={32} color={colors.textOnPrimary} />
            </View>
            <Text style={styles.title}>Varta</Text>
            <Text style={styles.subtitle}>वार्ता · Talk. Call. Share.</Text>
          </View>

          <View style={[styles.card, { maxWidth: isTablet ? 480 : 420 }]}>
            {awaitingConfirmation ? (
              <View style={styles.confirmPanel}>
                <View style={styles.confirmIcon}>
                  <Ionicons name="mail-unread-outline" size={30} color={colors.primary} />
                </View>
                <Text style={styles.confirmTitle}>Confirm your email</Text>
                <Text style={styles.confirmText}>
                  {notice ??
                    `We sent a confirmation link to ${email.trim() || 'your email'}. Open the link, then come back and sign in.`}
                </Text>

                {error ? (
                  <View style={styles.errorBox}>
                    <Ionicons name="alert-circle" size={18} color={colors.danger} />
                    <Text style={styles.errorText}>{error}</Text>
                  </View>
                ) : null}

                <Pressable
                  style={({ pressed }) => [styles.primaryButton, pressed && styles.buttonPressed]}
                  onPress={() => void handleResendConfirmation()}
                  disabled={resending}
                  accessibilityRole="button"
                >
                  {resending ? (
                    <ActivityIndicator color={colors.textOnPrimary} />
                  ) : (
                    <Text style={styles.primaryButtonText}>Resend confirmation email</Text>
                  )}
                </Pressable>

                <Pressable style={styles.secondaryButton} onPress={backToSignIn} accessibilityRole="button">
                  <Text style={styles.secondaryButtonText}>Back to sign in</Text>
                </Pressable>
              </View>
            ) : (
              <>
                <View style={styles.segment}>
                  <Pressable
                    style={[styles.segmentItem, mode === 'login' && styles.segmentItemActive]}
                    onPress={() => switchMode('login')}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: mode === 'login' }}
                  >
                    <Text style={[styles.segmentText, mode === 'login' && styles.segmentTextActive]}>
                      Sign in
                    </Text>
                  </Pressable>
                  <Pressable
                    style={[styles.segmentItem, mode === 'signup' && styles.segmentItemActive]}
                    onPress={() => switchMode('signup')}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: mode === 'signup' }}
                  >
                    <Text style={[styles.segmentText, mode === 'signup' && styles.segmentTextActive]}>
                      Create account
                    </Text>
                  </Pressable>
                </View>

                {mode === 'signup' ? (
                  <View style={styles.field}>
                    <Text style={styles.label}>Display name</Text>
                    <View style={styles.inputRow}>
                      <Ionicons name="person-outline" size={20} color={colors.textMuted} />
                      <TextInput
                        style={styles.input}
                        value={displayName}
                        onChangeText={setDisplayName}
                        placeholder="How should people see you?"
                        placeholderTextColor={colors.textMuted}
                        autoCapitalize="words"
                        autoCorrect={false}
                        autoComplete="name"
                        maxLength={40}
                        editable={!submitting}
                        returnKeyType="next"
                        keyboardAppearance="dark"
                        selectionColor={colors.primaryText}
                        cursorColor={colors.primaryText}
                      />
                    </View>
                  </View>
                ) : null}

                <View style={styles.field}>
                  <Text style={styles.label}>Email</Text>
                  <View style={styles.inputRow}>
                    <Ionicons name="mail-outline" size={20} color={colors.textMuted} />
                    <TextInput
                      style={styles.input}
                      value={email}
                      onChangeText={setEmail}
                      placeholder="you@example.com"
                      placeholderTextColor={colors.textMuted}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete="email"
                      textContentType="emailAddress"
                      editable={!submitting}
                      returnKeyType="next"
                      keyboardAppearance="dark"
                      selectionColor={colors.primaryText}
                      cursorColor={colors.primaryText}
                    />
                  </View>
                </View>

                <View style={styles.field}>
                  <Text style={styles.label}>Password</Text>
                  <View style={styles.inputRow}>
                    <Ionicons name="lock-closed-outline" size={20} color={colors.textMuted} />
                    <TextInput
                      style={styles.input}
                      value={password}
                      onChangeText={setPassword}
                      placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
                      placeholderTextColor={colors.textMuted}
                      secureTextEntry={!showPassword}
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                      textContentType={mode === 'signup' ? 'newPassword' : 'password'}
                      editable={!submitting}
                      returnKeyType="done"
                      onSubmitEditing={() => void handleSubmit()}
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
                  {mode === 'login' ? (
                    <Pressable
                      style={styles.forgotRow}
                      onPress={goToForgotPassword}
                      disabled={submitting}
                      hitSlop={8}
                      accessibilityRole="link"
                      accessibilityLabel="Forgot password"
                    >
                      <Text style={styles.forgotText}>Forgot password?</Text>
                    </Pressable>
                  ) : null}
                </View>

                {error ? (
                  <View style={styles.errorBox}>
                    <Ionicons name="alert-circle" size={18} color={colors.danger} />
                    <Text style={styles.errorText}>{error}</Text>
                  </View>
                ) : null}

                {notice ? (
                  <View style={styles.noticeBox}>
                    <Ionicons name="information-circle" size={18} color={colors.primaryText} />
                    <Text style={styles.noticeText}>{notice}</Text>
                  </View>
                ) : null}

                <Pressable
                  style={({ pressed }) => [
                    styles.primaryButton,
                    submitting && styles.buttonDisabled,
                    pressed && !submitting && styles.buttonPressed,
                  ]}
                  onPress={() => void handleSubmit()}
                  disabled={submitting}
                  accessibilityRole="button"
                >
                  {submitting ? (
                    <ActivityIndicator color={colors.textOnPrimary} />
                  ) : (
                    <Text style={styles.primaryButtonText}>
                      {mode === 'login' ? 'Sign in' : 'Create account'}
                    </Text>
                  )}
                </Pressable>

                <Text style={styles.hint}>
                  {mode === 'login'
                    ? 'New here? Switch to “Create account” to register with email and password.'
                    : 'If email confirmation is enabled, check your inbox for a confirmation link before signing in.'}
                </Text>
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
    fontSize: 28,
    fontWeight: '800',
    color: colors.text,
    letterSpacing: -0.5,
  },
  subtitle: {
    marginTop: 4,
    fontSize: 15,
    color: colors.textMuted,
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
  segment: {
    flexDirection: 'row',
    backgroundColor: colors.background,
    borderRadius: radius.md,
    padding: 4,
    marginBottom: 20,
    borderWidth: 1,
    borderColor: colors.border,
  },
  segmentItem: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: radius.sm + 1,
    alignItems: 'center',
  },
  segmentItemActive: {
    backgroundColor: colors.primarySoft,
    shadowColor: '#000000',
    shadowOpacity: 0.35,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 6,
    elevation: 2,
  },
  segmentText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.textMuted,
  },
  segmentTextActive: {
    color: colors.primaryText,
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
  forgotRow: {
    alignSelf: 'flex-end',
    marginTop: 8,
    paddingVertical: 2,
  },
  forgotText: {
    fontSize: 13,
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
    opacity: 0.85,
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
    minHeight: 46,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 10,
  },
  secondaryButtonText: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.primaryText,
  },
  hint: {
    marginTop: 14,
    fontSize: 12.5,
    lineHeight: 18,
    color: colors.textMuted,
    textAlign: 'center',
  },
  confirmPanel: {
    alignItems: 'center',
    paddingVertical: 6,
  },
  confirmIcon: {
    width: 64,
    height: 64,
    borderRadius: 20,
    backgroundColor: colors.primarySoft,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  confirmTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: colors.text,
    marginBottom: 8,
  },
  confirmText: {
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
    textAlign: 'center',
    marginBottom: 18,
  },
}));
