export interface ReplyPreview { messageId: string; senderName: string; textSnippet: string; }
export interface MessageEnvelope {
  text: string;
  replyToMessageId?: string | null;
  replyPreview?: ReplyPreview | null;
  isDeleted?: boolean;
  isForwarded?: boolean;
}
export interface ParsedMessage {
  text: string;
  replyToMessageId: string | null;
  replyPreview: ReplyPreview | null;
  isDeleted: boolean;
  isForwarded: boolean;
}

const ENVELOPE_RE = /^\[\[msg:([^\]]+)\]\]/;
const LEGACY_REPLY_RE = /^\[\[reply:([A-Za-z0-9-]+)\]\]\s?/;

export function encodeEnvelope(envelope: MessageEnvelope): string {
  return `[[msg:${encodeURIComponent(JSON.stringify(envelope))}]]`;
}

export function parseMessageContent(content: string | null | undefined): ParsedMessage {
  if (!content) return { text: '', replyToMessageId: null, replyPreview: null, isDeleted: false, isForwarded: false };
  const envMatch = content.match(ENVELOPE_RE);
  if (envMatch) {
    try {
      const parsed = JSON.parse(decodeURIComponent(envMatch[1])) as MessageEnvelope;
      const rp = parsed.replyPreview;
      return {
        text: typeof parsed.text === 'string' ? parsed.text : '',
        replyToMessageId: typeof parsed.replyToMessageId === 'string' ? parsed.replyToMessageId : null,
        replyPreview: rp && typeof rp.messageId === 'string' ? { messageId: rp.messageId, senderName: String(rp.senderName ?? ''), textSnippet: String(rp.textSnippet ?? '') } : null,
        isDeleted: parsed.isDeleted === true,
        isForwarded: parsed.isForwarded === true,
      };
    } catch { /* fall through to plain text */ }
  }
  const legacy = content.match(LEGACY_REPLY_RE);
  if (legacy) return { text: content.slice(legacy[0].length), replyToMessageId: legacy[1], replyPreview: null, isDeleted: false, isForwarded: false };
  return { text: content, replyToMessageId: null, replyPreview: null, isDeleted: false, isForwarded: false };
}

export function encodeReplyContent(text: string, replyToId: string, replyPreview?: ReplyPreview): string {
  return encodeEnvelope({ text: text.trim(), replyToMessageId: replyToId, replyPreview: replyPreview ?? null });
}

/** Wraps a copied message's text in the forwarded envelope (no reply quote). */
export function encodeForwardedContent(text: string): string {
  return encodeEnvelope({ text, isForwarded: true });
}

export function visibleMessageText(content: string | null | undefined): string {
  return parseMessageContent(content).text.trim();
}

export function deletedContent(): string {
  return encodeEnvelope({ text: '', isDeleted: true });
}
