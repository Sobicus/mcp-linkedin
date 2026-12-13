/**
 * LinkedIn "little text" format used by the Posts API `commentary` field.
 * Reserved characters must be backslash-escaped, otherwise the API rejects the post
 * or silently drops text (e.g. everything inside parentheses).
 * https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format
 */
const RESERVED = /[|{}@[\]()<>#\\*_~]/g;

/** Hashtag: # followed by letters/digits/underscore, not preceded by a word character. */
const HASHTAG = /(?<![\p{L}\p{N}_])#([\p{L}\p{N}_]+)/gu;

export function escapeLittleText(text: string): string {
  return text.replace(RESERVED, (char) => `\\${char}`);
}

/**
 * Converts plain text into commentary: escapes reserved characters and,
 * unless disabled, turns #words into real LinkedIn hashtags.
 */
export function toCommentary(text: string, options: { hashtags?: boolean } = {}): string {
  const hashtags = options.hashtags ?? true;
  if (!hashtags) return escapeLittleText(text);

  let result = "";
  let last = 0;
  for (const match of text.matchAll(HASHTAG)) {
    const index = match.index;
    result += escapeLittleText(text.slice(last, index));
    result += `{hashtag|\\#|${escapeLittleText(match[1]!)}}`;
    last = index + match[0].length;
  }
  return result + escapeLittleText(text.slice(last));
}

/** LinkedIn's documented limit for post commentary. */
export const MAX_COMMENTARY_LENGTH = 3000;
