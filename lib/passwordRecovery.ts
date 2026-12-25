import { useSyncExternalStore } from 'react';

/**
 * Tracks an in-progress password recovery (OTP verified, new password not yet
 * saved). While active, the root auth guard must NOT bounce the temporary
 * recovery session to the main tabs — `app/(auth)/reset-password.tsx` owns the
 * navigation until the password is updated and the session is signed out.
 */
let recoveryInProgress = false;
const listeners = new Set<() => void>();

export function setPasswordRecoveryInProgress(active: boolean): void {
  if (recoveryInProgress === active) return;
  recoveryInProgress = active;
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Listener failures must never break the auth state machine.
    }
  }
}

export function isPasswordRecoveryInProgress(): boolean {
  return recoveryInProgress;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePasswordRecoveryInProgress(): boolean {
  return useSyncExternalStore(subscribe, isPasswordRecoveryInProgress, isPasswordRecoveryInProgress);
}
