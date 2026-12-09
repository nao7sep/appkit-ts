import twitter from "twitter-text";

export const X_LIMIT = 280;
export const BLUESKY_LIMIT = 300;
export const THREADS_LIMIT = 500;
export const UNSPACED_WORD_SHARE = 0.05;

export type WordCount = number | "unclear";

export interface PlatformCount {
  readonly count: number;
  readonly limit: number;
  readonly over: boolean;
}

export interface CountSwitches {
  readonly words?: boolean;
  readonly chars?: boolean;
  readonly x?: boolean;
  readonly bluesky?: boolean;
  readonly threads?: boolean;
}

export interface TextCounts {
  readonly words?: WordCount;
  readonly chars?: number;
  readonly x?: PlatformCount;
  readonly bluesky?: PlatformCount;
  readonly threads?: PlatformCount;
}

const LETTER = /\p{L}/u;
const WORD = /[\p{L}\p{N}]/u;
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const EXTENDED_PICTOGRAPHIC = /\p{Extended_Pictographic}/u;
const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Count Unicode code points.
 */
export function characterCount(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

/**
 * Count space-delimited runs containing a letter or digit, or `"unclear"` when
 * more than 5% of letters belong to scripts written without spaces.
 */
export function wordCount(text: string): WordCount {
  let letters = 0;
  let unspaced = 0;
  for (const ch of text) {
    if (!LETTER.test(ch)) continue;
    letters += 1;
    if (UNSPACED.test(ch)) unspaced += 1;
  }
  if (unspaced > letters * UNSPACED_WORD_SHARE) return "unclear";

  let words = 0;
  for (const run of text.split(/\s+/u)) {
    if (WORD.test(run)) words += 1;
  }
  return words;
}

/**
 * Weighted length for X (Twitter) using `twitter-text`.
 */
export function xWeightedCount(text: string): number {
  return twitter.parseTweet(text).weightedLength;
}

/**
 * Bluesky post length (`app.bsky.feed.post` `maxGraphemes`): Unicode grapheme clusters.
 */
export function blueskyLength(text: string): number {
  let count = 0;
  for (const _ of GRAPHEME_SEGMENTER.segment(text)) count += 1;
  return count;
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp <= 0x7f) bytes += 1;
    else if (cp <= 0x7ff) bytes += 2;
    else if (cp <= 0xffff) bytes += 3;
    else bytes += 4;
  }
  return bytes;
}

/**
 * Threads post length: Unicode code points, except grapheme clusters matching
 * `Extended_Pictographic` count their UTF-8 byte length.
 */
export function threadsLength(text: string): number {
  let length = 0;
  for (const { segment } of GRAPHEME_SEGMENTER.segment(text)) {
    length += EXTENDED_PICTOGRAPHIC.test(segment)
      ? utf8ByteLength(segment)
      : characterCount(segment);
  }
  return length;
}

export function hasEnabledCount(
  switches: CountSwitches | null | undefined,
): switches is CountSwitches {
  return Boolean(
    switches &&
      (switches.words ||
        switches.chars ||
        switches.x ||
        switches.bluesky ||
        switches.threads),
  );
}

const ALL_COUNTS: Required<CountSwitches> = {
  words: true,
  chars: true,
  x: true,
  bluesky: true,
  threads: true,
};

/**
 * Compute enabled text and social platform counts. When `switches` is omitted,
 * all counters are calculated; when provided, only truthy entries are computed.
 */
export function getTextCounts(
  text: string,
  switches: CountSwitches = ALL_COUNTS,
): TextCounts {
  const result: {
    words?: WordCount;
    chars?: number;
    x?: PlatformCount;
    bluesky?: PlatformCount;
    threads?: PlatformCount;
  } = {};

  if (switches.words) result.words = wordCount(text);
  if (switches.chars) result.chars = characterCount(text);
  if (switches.x) {
    const count = xWeightedCount(text);
    result.x = { count, limit: X_LIMIT, over: count > X_LIMIT };
  }
  if (switches.bluesky) {
    const count = blueskyLength(text);
    result.bluesky = { count, limit: BLUESKY_LIMIT, over: count > BLUESKY_LIMIT };
  }
  if (switches.threads) {
    const count = threadsLength(text);
    result.threads = { count, limit: THREADS_LIMIT, over: count > THREADS_LIMIT };
  }

  return result;
}
