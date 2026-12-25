export type MediaType = 'image' | 'video';

export type MessageStatus = 'sent' | 'delivered' | 'read';

/** emoji -> array of user ids who reacted with it, e.g. { "👍": ["uuid"] } */
export type ReactionMap = Record<string, string[]>;

export interface Profile {
  id: string;
  email: string;
  display_name: string | null;
  avatar_url: string | null;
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
  localState?: 'sending' | 'failed';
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
