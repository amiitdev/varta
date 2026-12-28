export type MediaType = 'image' | 'video';

export type MessageStatus = 'sent' | 'delivered' | 'read';

/** emoji -> array of user ids who reacted with it, e.g. { "👍": ["uuid"] } */
export type ReactionMap = Record<string, string[]>;

export type AvatarVisibility = 'everyone' | 'nobody';

export interface Profile {
  id: string;
  email: string;
  display_name: string | null;
  avatar_url: string | null;
  /** Who can see this user's profile photo (subject to avatar_exceptions). */
  avatar_visibility?: AvatarVisibility;
  /** User ids exempt from avatar_visibility (hidden when 'everyone', allowed when 'nobody'). */
  avatar_exceptions?: string[];
  /** When true, other users cannot see this user's email. */
  hide_email?: boolean;
  /** Whether this user receives message push notifications. */
  notifications_enabled?: boolean;
  /** Whether read receipts (blue ticks) are shared with / shown to this user. */
  blue_ticks?: boolean;
  /** Last time this user was active (redacted by profile_directory when hidden). */
  last_seen_at?: string | null;
  /** When true, other users cannot see this user's last seen timestamp. */
  hide_last_seen?: boolean;
  /** Personal shareable invite code (only populated for the signed-in user). */
  invite_code?: string | null;
  created_at: string;
  updated_at: string;
}

export interface Message {
  id: string;
  sender_id: string;
  receiver_id: string;
  content: string | null;
  media_url: string | null;
  media_type: MediaType | null;
  /** ID of the message this message replies to, if any. */
  reply_to_id?: string | null;
  reactions: ReactionMap;
  status: MessageStatus;
  read_at: string | null;
  is_edited: boolean;
  edited_at: string | null;
  created_at: string;
}

/** A message as rendered in the chat list (adds optimistic-send state). */
export interface UIMessage extends Message {
  /** Client-only send state; never persisted. */
  localState?: 'sending' | 'pending' | 'failed';
}

export interface CloudinaryUploadResult {
  url: string;
  type: MediaType;
}

/** Locally picked media that has not been uploaded yet. */
export interface PickedAttachment {
  uri: string;
  type: MediaType;
  width: number;
  height: number;
  fileName: string | null;
  fileSize: number | null;
  /** Video duration in milliseconds, if the picker reported it. */
  durationMs: number | null;
  mimeType: string | null;
}

/** Receives upload progress as a fraction between 0 and 1. */
export type UploadProgressCallback = (progress: number) => void;
