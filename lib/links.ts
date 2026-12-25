import { Linking, Platform } from 'react-native';

export interface TextSegment {
  type: 'text' | 'link';
  text: string;
  href?: string;
}

// Matches http(s) URLs, www. URLs, and bare domains with common TLDs.
const URL_REGEX =
  /(?:https?:\/\/|www\.)[^\s<>"']+|(?:[a-zA-Z0-9-]+\.)+(?:com|org|net|io|co|app|dev|me|tv|gg|ai|be|ly|to|in|info|xyz|site|online|store|link|edu|gov)(?:\/[^\s<>"']*)?/gi;

const TRAILING_PUNCTUATION = /[.,!?;:)\]}>'"]+$/;

function trimTrailingPunctuation(token: string): string {
  const match = token.match(TRAILING_PUNCTUATION);
  return match ? token.slice(0, token.length - match[0].length) : token;
}

/** Splits message text into plain-text and clickable-link segments. */
export function splitLinks(input: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  URL_REGEX.lastIndex = 0;

  while ((match = URL_REGEX.exec(input)) !== null) {
    const raw = match[0];
    const start = match.index;
    const previousChar = start > 0 ? input[start - 1] : '';
    const hasSchemeOrWww = /^(?:https?:\/\/|www\.)/i.test(raw);

    // Do not turn the domain part of an email address or a sub-token into a link.
    if (!hasSchemeOrWww && /[A-Za-z0-9@._-]/.test(previousChar)) {
      continue;
    }

    const token = trimTrailingPunctuation(raw);
    if (!token) continue;

    if (start > lastIndex) {
      segments.push({ type: 'text', text: input.slice(lastIndex, start) });
    }

    const href = /^https?:\/\//i.test(token) ? token : `https://${token.replace(/^\/+/, '')}`;
    segments.push({ type: 'link', text: token, href });

    const end = start + token.length;
    lastIndex = end;
    if (end < match.index + raw.length) {
      // Let the regex continue at the stripped punctuation so it lands in text.
      URL_REGEX.lastIndex = end;
    }
  }

  if (lastIndex < input.length) {
    segments.push({ type: 'text', text: input.slice(lastIndex) });
  }
  if (segments.length === 0) {
    return [{ type: 'text', text: input }];
  }
  return segments;
}

/** Opens a link in the system browser / YouTube app on native, or a new tab on web. */
export async function openExternalUrl(url: string): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      const webWindow = globalThis as unknown as {
        open?: (url: string, target?: string, features?: string) => unknown;
      };
      if (typeof webWindow.open === 'function') {
        webWindow.open(url, '_blank', 'noopener,noreferrer');
        return;
      }
    }
    await Linking.openURL(url);
  } catch (error) {
    console.warn('[links] Could not open URL:', error);
  }
}
