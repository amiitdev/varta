import { supabase } from './supabase';
import { stopNativeNotifications } from './nativeNotifications';

/**
 * Supabase Auth validates the JWT on `getUser()` (unlike local `getSession()`).
 * When an admin deletes or bans a user, their existing JWT stays signed until it
 * expires, so only a server round-trip reveals that the account is gone.
 */

const ACCOUNT_REMOVED_PATTERN =
  /user from sub claim in jwt does not exist|user is banned|invalid jwt|bad_jwt|user_banned|user_not_found|jwt expired|jwt inactive|invalid refresh token|refresh token not found|refresh token revoked|session not found|session_not_found|account.*(deleted|removed|disabled)|banned/i;

const AUTH_ERROR_CODES = new Set([
  'bad_jwt',
  'user_banned',
  'user_not_found',
  'session_not_found',
  'refresh_token_not_found',
  'invalid_token',
  'jwt_expired',
]);

export function isAccountRemovedError(error: unknown): boolean {
  if (!error) return false;
  const value = error as {
    status?: unknown;
    code?: unknown;
    message?: unknown;
    error?: unknown;
    msg?: unknown;
    error_code?: unknown;
  };
  const status =
    typeof value.status === 'number'
      ? value.status
      : typeof value.code === 'string' && /^\d{3}$/.test(value.code)
        ? Number(value.code)
        : null;
  const errorCode = typeof value.error_code === 'string' ? value.error_code : '';
  if (status === 401 || value.code === 'PGRST301' || AUTH_ERROR_CODES.has(errorCode)) return true;

  const text = [value.message, value.error, value.msg, value.code, errorCode]
    .filter((part): part is string => typeof part === 'string')
    .join(' ');
  return ACCOUNT_REMOVED_PATTERN.test(text);
}

const REMOVAL_NOTICE =
  'Your account was deleted or disabled by an administrator. You have been signed out.';

let pendingNotice: string | null = null;

/** Consumes the one-time reason shown on the login screen after a forced sign-out. */
export function consumeAccountRemovedNotice(): string | null {
  const notice = pendingNotice;
  pendingNotice = null;
  return notice;
}

/**
 * Clears the local session (and stops the native Android notification service)
 * even when the refresh token or auth user no longer exists on the server.
 */
export async function forceLocalSignOut(notice = REMOVAL_NOTICE): Promise<void> {
  pendingNotice = notice;
  try {
    await supabase.auth.signOut({ scope: 'local' });
  } catch {
    // Local session clearing must succeed even when the server rejects the token.
  }
  await stopNativeNotifications();
}

let inFlight: Promise<boolean> | null = null;

/**
 * Verifies the active session against Supabase Auth. Returns false and forces a
 * local sign-out when the account was deleted or banned; transient network errors
 * leave the session untouched.
 */
export async function verifyAccountActive(): Promise<boolean> {
  const { data, error } = await supabase.auth.getUser();
  if (error) {
    if (isAccountRemovedError(error)) {
      await forceLocalSignOut();
      return false;
    }
    // Offline / transient failure: do not sign the user out.
    return true;
  }
  if (!data.user) {
    await forceLocalSignOut();
    return false;
  }
  return true;
}

/** Single-flight wrapper so concurrent checks never race on sign-out. */
export function verifyAccountActiveOnce(): Promise<boolean> {
  if (!inFlight) {
    inFlight = verifyAccountActive().finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}
