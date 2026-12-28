import { supabase } from './supabase';
import { fetchMyBlockedIds, isBlockedBetween } from './blocks';
import { profileDisplayName } from './format';
import { withProfileSource } from './profiles';
import type { Profile } from './types';

/** Maximum length of the optional one-time text-only intro message. */
export const MAX_INTRO_LENGTH = 300;

/** How long a declined pair must wait before sending a fresh request. */
export const DECLINED_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/** Links, bare domains, and message envelopes are rejected in intro messages. */
const INTRO_LINK_PATTERN =
  /(https?:\/\/|www\.|\[\[msg:|\[\[reply:|[a-z0-9-]+\.(com|org|net|io|co|in|app|dev|me|tv|gg|ly|link|info|xyz))/i;

export type ChatRequestStatus =
  | 'none'
  | 'pending_outgoing'
  | 'pending_incoming'
  | 'accepted'
  | 'declined'
  /** Migration #9 not applied yet: legacy open chat behavior. */
  | 'legacy';

export type ChatRequestDecision = 'accepted' | 'declined';

export interface ChatRequestRow {
  id: string;
  requester_id: string;
  recipient_id: string;
  status: 'pending' | 'accepted' | 'declined';
  intro_message: string | null;
  via_invite: boolean;
  created_at: string;
  responded_at: string | null;
}

export interface ChatRequestState {
  status: ChatRequestStatus;
  request: ChatRequestRow | null;
  canChat: boolean;
  serverEnforced: boolean;
  /** When a declined request can be re-sent, if applicable. */
  cooldownUntil: string | null;
}

export interface IncomingChatRequest extends ChatRequestRow {
  requester: Profile;
}

export interface InviteLookupResult {
  id: string;
  display_name: string | null;
  username: string;
  avatar_url: string | null;
}

type QueryError = { code?: string; message?: string } | null | undefined;

/** True when migration #9 (chat_requests / invite_code RPCs) is not applied. */
export function isMissingChatRequestSupport(error: QueryError): boolean {
  if (!error) return false;
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    error.code === 'PGRST202' ||
    error.code === '42703' ||
    /Could not find the table|Could not find the function|schema cache|relation "public\.(chat_requests|profiles)" does not exist|column .*invite_code|function public\.(lookup_user_by_invite_code|regenerate_invite_code|can_chat_between)/i.test(
      error.message ?? '',
    )
  );
}

/** True when a declined request's 24h cooldown has elapsed. */
export function canRetryDeclinedRequest(request: ChatRequestRow | null): boolean {
  if (!request || request.status !== 'declined' || !request.responded_at) return false;
  const responded = Date.parse(request.responded_at);
  return !Number.isNaN(responded) && Date.now() - responded >= DECLINED_COOLDOWN_MS;
}

/** Validates text-only intro messages on the client (the DB enforces this too). */
export function validateIntroMessage(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_INTRO_LENGTH) {
    throw new Error(`Intro message must be ${MAX_INTRO_LENGTH} characters or fewer.`);
  }
  if (INTRO_LINK_PATTERN.test(trimmed)) {
    throw new Error('Intro messages cannot contain links or attachments.');
  }
  return trimmed;
}

/** Builds the shareable invite deep link for a code. */
export function inviteLinkFromCode(code: string): string {
  return `varta://invite/${encodeURIComponent(code.trim())}`;
}

/** Accepts a bare code, `varta://invite/<code>`, or an https invite URL. */
export function extractInviteCode(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/(?:^|[/:?#=\s])([a-z0-9]{4,32})(?=$|[/?#&\s])/i);
  if (!match) return null;
  const code = match[1].toUpperCase();
  return /^[A-Z0-9]{4,32}$/.test(code) ? code : null;
}

async function currentUserId(): Promise<string> {
  const { data } = await supabase.auth.getSession();
  const id = data.session?.user.id;
  if (!id) throw new Error('You are not signed in.');
  return id;
}

function mapRequestError(error: { code?: string; message?: string }, action: string): Error {
  const message = error.message ?? '';
  if (error.code === '23505' || /duplicate key|already exists|unique constraint/i.test(message)) {
    return new Error('A chat request already exists between you and this user.');
  }
  if (/recently declined|wait before requesting/i.test(message)) {
    return new Error('This request was recently declined. You can try again after 24 hours.');
  }
  if (error.code === '42501' || /row-level security|blocked|permission/i.test(message)) {
    return new Error(`You are not allowed to ${action} this user right now.`);
  }
  if (isMissingChatRequestSupport(error)) {
    return new Error(
      `Chat requests are not set up yet. Run supabase_chat_requests_migration.sql in the Supabase SQL Editor.`,
    );
  }
  return new Error(message || `Could not ${action}.`);
}

/** Resolves the full permission state between the signed-in user and `otherUserId`. */
export async function getRequestStatus(otherUserId: string): Promise<ChatRequestState> {
  const me = await currentUserId();
  const { data, error } = await supabase
    .from('chat_requests')
    .select('*')
    .or(`and(requester_id.eq.${me},recipient_id.eq.${otherUserId}),and(requester_id.eq.${otherUserId},recipient_id.eq.${me})`)
    .maybeSingle();

  if (error) {
    if (isMissingChatRequestSupport(error)) {
      return { status: 'legacy', request: null, canChat: true, serverEnforced: false, cooldownUntil: null };
    }
    throw mapRequestError(error, 'load chat permission for');
  }

  const request = (data as ChatRequestRow | null) ?? null;
  if (!request) {
    return { status: 'none', request: null, canChat: false, serverEnforced: true, cooldownUntil: null };
  }
  if (request.status === 'accepted') {
    return { status: 'accepted', request, canChat: true, serverEnforced: true, cooldownUntil: null };
  }
  if (request.status === 'pending') {
    return {
      status: request.requester_id === me ? 'pending_outgoing' : 'pending_incoming',
      request,
      canChat: false,
      serverEnforced: true,
      cooldownUntil: null,
    };
  }
  const responded = request.responded_at ? Date.parse(request.responded_at) : Number.NaN;
  const cooldownUntil =
    !Number.isNaN(responded) ? new Date(responded + DECLINED_COOLDOWN_MS).toISOString() : null;
  return { status: 'declined', request, canChat: false, serverEnforced: true, cooldownUntil };
}

/** Sends a chat request with an optional single text-only intro message. */
export async function sendChatRequest(
  recipientId: string,
  introMessage?: string | null,
  viaInvite = false,
): Promise<ChatRequestRow> {
  const requesterId = await currentUserId();
  if (requesterId === recipientId) throw new Error('You cannot send a chat request to yourself.');
  const intro = validateIntroMessage(introMessage);

  const { data, error } = await supabase
    .from('chat_requests')
    .insert({
      requester_id: requesterId,
      recipient_id: recipientId,
      intro_message: intro,
      via_invite: viaInvite,
      status: 'pending',
    })
    .select('*')
    .single();

  if (error) throw mapRequestError(error, 'send a chat request to');
  return data as ChatRequestRow;
}

/** Accepts or declines an incoming request (recipient only, enforced by RLS). */
export async function respondToChatRequest(
  requestId: string,
  decision: ChatRequestDecision,
): Promise<ChatRequestRow> {
  const { data, error } = await supabase
    .from('chat_requests')
    .update({ status: decision })
    .eq('id', requestId)
    .select('*')
    .single();

  if (error) throw mapRequestError(error, decision === 'accepted' ? 'accept' : 'decline');
  return data as ChatRequestRow;
}

/** Cancels an outgoing pending request (or removes a declined row after cooldown). */
export async function cancelChatRequest(requestId: string): Promise<void> {
  const { error } = await supabase.from('chat_requests').delete().eq('id', requestId);
  if (error) throw mapRequestError(error, 'cancel this chat request');
}

/** Loads incoming pending requests together with each requester's profile. */
export async function listPendingRequests(): Promise<IncomingChatRequest[]> {
  const me = await currentUserId();
  const { data, error } = await supabase
    .from('chat_requests')
    .select('*')
    .eq('recipient_id', me)
    .eq('status', 'pending')
    .order('created_at', { ascending: false });

  if (error) {
    if (isMissingChatRequestSupport(error)) return [];
    throw mapRequestError(error, 'load chat requests');
  }
  const rows = (data ?? []) as ChatRequestRow[];
  if (rows.length === 0) return [];

  const ids = Array.from(new Set(rows.map((row) => row.requester_id)));
  const profilesResult = await withProfileSource((table) =>
    supabase.from(table).select('*').in('id', ids),
  );
  const byId = new Map<string, Profile>();
  for (const profile of (profilesResult.data ?? []) as Profile[]) {
    byId.set(profile.id, profile);
  }

  return rows.map((row) => ({
    ...row,
    requester: byId.get(row.requester_id) ?? ({
      id: row.requester_id,
      email: '',
      display_name: null,
      avatar_url: null,
      created_at: row.created_at,
      updated_at: row.created_at,
    } as Profile),
  }));
}

/** Peer IDs with an accepted request (active chats). Returns null before migration #9. */
export async function getAcceptedPartnerIds(me: string): Promise<Set<string> | null> {
  const { data, error } = await supabase
    .from('chat_requests')
    .select('requester_id, recipient_id')
    .eq('status', 'accepted')
    .or(`requester_id.eq.${me},recipient_id.eq.${me}`);

  if (error) {
    if (isMissingChatRequestSupport(error)) return null;
    console.warn('[chatRequests] Could not load accepted partners:', error.message);
    return null;
  }
  const ids = new Set<string>();
  for (const row of (data ?? []) as Array<{ requester_id: string; recipient_id: string }>) {
    ids.add(row.requester_id === me ? row.recipient_id : row.requester_id);
  }
  return ids;
}

/** The signed-in user's personal invite code (regenerates once if missing). */
export async function getMyInviteCode(): Promise<string | null> {
  const me = await currentUserId();
  const result = await withProfileSource((table) =>
    supabase.from(table).select('invite_code').eq('id', me).maybeSingle(),
  );
  if (result.error && isMissingChatRequestSupport(result.error)) return null;
  const code = (result.data as { invite_code?: string | null } | null)?.invite_code;
  if (code) return code;
  try {
    return await regenerateInviteCode();
  } catch {
    return null;
  }
}

/** Rotates the signed-in user's invite code on the server. */
export async function regenerateInviteCode(): Promise<string> {
  const { data, error } = await supabase.rpc('regenerate_invite_code');
  if (error) throw mapRequestError(error, 'regenerate your invite code');
  if (typeof data !== 'string' || !data) throw new Error('Could not regenerate your invite code.');
  return data;
}

/** Looks up a user by a bare invite code, `varta://invite/<code>`, or URL. */
export async function lookupInviteCode(codeOrUrl: string): Promise<InviteLookupResult | null> {
  const code = extractInviteCode(codeOrUrl);
  if (!code) return null;
  const { data, error } = await supabase.rpc('lookup_user_by_invite_code', { p_code: code });
  if (error) throw mapRequestError(error, 'look up this invite code');
  const rows = (data ?? []) as InviteLookupResult[];
  return rows[0] ?? null;
}

/**
 * Exact username/email discovery against `profile_directory`, which blanks
 * hidden emails and respects `hide_my_email`. Blocked users are excluded.
 */
export async function searchUsersByExactIdentity(query: string): Promise<Profile[]> {
  const me = await currentUserId();
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const [emailResult, nameResult, blocked] = await Promise.all([
    withProfileSource((table) =>
      supabase.from(table).select('*').neq('id', me).ilike('email', q).limit(25),
    ),
    withProfileSource((table) =>
      supabase.from(table).select('*').neq('id', me).ilike('display_name', q).limit(25),
    ),
    fetchMyBlockedIds(me),
  ]);

  const blockedSet = new Set(blocked);
  const byId = new Map<string, Profile>();
  for (const row of [...(emailResult.data ?? []), ...(nameResult.data ?? [])] as Profile[]) {
    if (blockedSet.has(row.id)) continue;
    const email = (row.email ?? '').trim().toLowerCase();
    const name = (row.display_name ?? '').trim().toLowerCase();
    const username = email ? email.split('@')[0] : '';
    const hideEmail = row.hide_email !== false;

    // Exact match only; hidden emails and their local-parts are not searchable.
    const exactEmail = !hideEmail && email === q;
    const exactUsername = !hideEmail && username === q;
    const exactName = name === q;
    if (exactEmail || exactUsername || exactName) byId.set(row.id, row);
  }
  const candidates = Array.from(byId.values());
  // Also exclude users who blocked the signed-in user (mutual block check).
  const flags = await Promise.all(
    candidates.map(async (profile) => ({
      id: profile.id,
      blocked: await isBlockedBetween(me, profile.id),
    })),
  );
  const blockedEitherWay = new Set(flags.filter((f) => f.blocked).map((f) => f.id));
  return candidates
    .filter((profile) => !blockedEitherWay.has(profile.id))
    .sort((a, b) => profileDisplayName(a).localeCompare(profileDisplayName(b)));
}
