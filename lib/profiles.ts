import type { Profile } from './types';

type QueryError = { code?: string; message?: string } | null | undefined;

/** True when the server does not yet have the `profile_directory` view. */
export function isMissingProfileDirectory(error: QueryError): boolean {
  if (!error) return false;
  return (
    error.code === 'PGRST205' ||
    /profile_directory|Could not find the table|schema cache/i.test(error.message ?? '')
  );
}

/** True when a privacy/notification column has not been added yet. */
export function isMissingColumnError(error: QueryError): boolean {
  if (!error) return false;
  return (
    error.code === 'PGRST204' ||
    /Could not find the '.*' column|column .* does not exist/i.test(error.message ?? '')
  );
}

// Shown to end users, so no raw schema/SQL details. The developer hint lives
// in the console warning inside Settings' updateProfile().
export const MISSING_MIGRATION_HINT =
  ' This setting is temporarily unavailable. Please try again later.';

type ProfileSource = 'profile_directory' | 'profiles';
type QueryResult<T> = PromiseLike<{ data: T | null; error: QueryError }>;

/**
 * Runs a profile read against the privacy-aware `profile_directory` view and
 * transparently falls back to the base `profiles` table when the migration
 * that creates the view has not been applied yet. This keeps the app usable
 * before the SQL migration is run.
 */
export async function withProfileSource<T>(
  run: (table: ProfileSource) => QueryResult<T>,
): Promise<{ data: T | null; error: QueryError }> {
  const first = await run('profile_directory');
  if (!first.error || !isMissingProfileDirectory(first.error)) return first;
  return run('profiles');
}

export type { Profile };
