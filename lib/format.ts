import { parseMessageContent, visibleMessageText } from './messageContent';
import type { Message, Profile } from './types';

export function profileDisplayName(profile: Pick<Profile, 'display_name' | 'email'> | null | undefined): string {
  if (!profile) return 'Unknown user';
  const name = profile.display_name?.trim();
  if (name) return name;
  if (profile.email) return profile.email.split('@')[0];
  return 'Unknown user';
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function parseDate(value: string): Date | null {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** e.g. "09:45" — used under chat bubbles. */
export function formatMessageTime(iso: string): string {
  const date = parseDate(iso);
  if (!date) return '';
  return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/** e.g. "09:45", "Yesterday", or "12/24" — used in the chat list. */
export function formatListTime(iso: string): string {
  const date = parseDate(iso);
  if (!date) return '';

  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  if (isYesterday) return 'Yesterday';

  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** One-line preview of the last message in a conversation. */
export function messagePreview(message: Message | null | undefined): string {
  if (!message) return 'Say hello 👋';
  if (parseMessageContent(message.content).isDeleted) return '🚫 This message was deleted';
  const text = visibleMessageText(message.content);
  if (text) return text;
  if (message.media_type === 'video') return '🎬 Video';
  if (message.media_type === 'image') return '🖼️ Photo';
  return '';
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
