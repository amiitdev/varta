import { supabase } from './supabase';

export type CallKind = 'voice' | 'video';

export type CallStatus =
  | 'ringing'
  | 'accepted'
  | 'declined'
  | 'declined_busy'
  | 'cancelled'
  | 'ended'
  | 'missed';

export interface CallRow {
  id: string;
  caller_id: string;
  callee_id: string;
  room_name: string;
  kind: CallKind;
  status: CallStatus;
  created_at: string;
  answered_at: string | null;
  ended_at: string | null;
}

export interface CallTokenResponse {
  token: string;
  url: string;
  roomName: string;
  identity: string;
  call: CallRow;
}

/** How long an unanswered call rings before it becomes missed. */
export const CALL_RING_TIMEOUT_MS = 45_000;

/** Anonymous room name for a 1-on-1 call, e.g. call-lq3k9a-8f2c... */
export function generateCallRoomName(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const random = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `call-${Date.now().toString(36)}-${random}`;
}

export function normalizeCall(row: unknown): CallRow {
  return row as CallRow;
}

/** Create a ringing call addressed to `calleeId`. */
export async function createCall(calleeId: string, kind: CallKind): Promise<CallRow> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const callerId = session?.user.id;
  if (!callerId) throw new Error('You are not signed in.');
  if (callerId === calleeId) throw new Error('You cannot call yourself.');

  const { data, error } = await supabase
    .from('calls')
    .insert({
      caller_id: callerId,
      callee_id: calleeId,
      room_name: generateCallRoomName(),
      kind,
      status: 'ringing',
    })
    .select('*')
    .single();

  if (error) {
    const hint = /relation .*calls|does not exist|schema cache/i.test(error.message)
      ? ' Run supabase_calls_migration.sql in the Supabase SQL Editor, then try again.'
      : '';
    throw new Error(`${error.message}${hint}`);
  }
  return data as CallRow;
}

/** Atomically transition a call (accept/decline/cancel/end/missed). */
export async function transitionCall(callId: string, status: CallStatus): Promise<CallRow> {
  const { data, error } = await supabase.rpc('transition_call', {
    p_call_id: callId,
    p_status: status,
  });
  if (error) throw error;
  if (!data) throw new Error('Call could not be updated.');
  return data as CallRow;
}

export async function fetchCall(callId: string): Promise<CallRow | null> {
  const { data, error } = await supabase.from('calls').select('*').eq('id', callId).maybeSingle();
  if (error) throw error;
  return (data as CallRow | null) ?? null;
}

/** Ask the Edge Function for a room-scoped LiveKit token. */
export async function fetchCallToken(callId: string): Promise<CallTokenResponse> {
  const { data, error } = await supabase.functions.invoke('livekit-token', {
    body: { callId },
  });

  if (error) {
    let message = error.message || 'Could not get a call token.';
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
      ? ' Make sure the livekit-token Edge Function is deployed.'
      : '';
    throw new Error(`${message}${hint}`);
  }

  const response = data as Partial<CallTokenResponse> | null;
  if (!response?.token || !response?.url) {
    throw new Error('The token service returned an incomplete response.');
  }
  return response as CallTokenResponse;
}

/** Formats seconds as m:ss (or h:mm:ss after an hour). */
export function formatCallDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  return `${minutes}:${pad(seconds)}`;
}

export function callKindLabel(kind: CallKind): string {
  return kind === 'video' ? 'Video call' : 'Voice call';
}

export function callStatusMessage(status: CallStatus, isCaller: boolean): string {
  switch (status) {
    case 'declined':
      return isCaller ? 'Call declined' : 'Call declined';
    case 'declined_busy':
      return isCaller ? 'Person is on another call' : 'Declined';
    case 'cancelled':
      return isCaller ? 'Call cancelled' : 'Missed call';
    case 'missed':
      return isCaller ? 'No answer' : 'Missed call';
    case 'ended':
      return 'Call ended';
    default:
      return 'Call ended';
  }
}
