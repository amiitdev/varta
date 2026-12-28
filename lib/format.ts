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

/** Full timestamp shown in the message info sheet. */
export function formatMessageInfoTime(iso: string): string {
  const date = parseDate(iso);
  if (!date) return '';
  return date.toLocaleString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Local calendar day key used to group messages into date separators. */
export function dayKey(iso: string): string {
  const date = parseDate(iso);
  if (!date) return '';
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** WhatsApp-style date pill: TODAY, YESTERDAY, or "28 DECEMBER 2026". */
export function formatDateSeparator(iso: string): string {
  const date = parseDate(iso);
  if (!date) return '';
  const today = new Date();
  if (dayKey(iso) === dayKey(today.toISOString())) return 'TODAY';
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (dayKey(iso) === dayKey(yesterday.toISOString())) return 'YESTERDAY';
  return date
    .toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })
    .toUpperCase();
}

/** Short day + month shown next to the time on messages from earlier days. */
export function formatShortDate(iso: string): string | null {
  const date = parseDate(iso);
  if (!date || dayKey(iso) === dayKey(new Date().toISOString())) return null;
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** WhatsApp-style "last seen" line for the chat header and chat list. */
export function formatLastSeen(
  iso: string | null | undefined,
  hidden = false,
): string {
  if (hidden) return 'Last seen hidden';
  const date = typeof iso === 'string' ? parseDate(iso) : null;
  if (!date) return 'Last seen recently';

  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  if (diffMs < 60 * 1000) return 'Last seen just now';
  if (diffMs < 5 * 60 * 1000) return 'Last seen recently';

  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return `Last seen today at ${time}`;

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  if (isYesterday) return `Last seen yesterday at ${time}`;

  if (diffMs > 7 * 24 * 60 * 60 * 1000) {
    return `Last seen on ${date.toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    })}`;
  }
  return `Last seen ${date.toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  })} at ${time}`;
}
