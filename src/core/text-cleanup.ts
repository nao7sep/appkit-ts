// Unicode White_Space property includes U+0085 (NEL) and excludes U+FEFF (BOM)
// and ASCII control separators U+001C-U+001F, unlike JS `\s` / `.trim()`.
const WHITESPACE = /\p{White_Space}/u;
const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export interface SingleLineOptions {
  /** Collapse every interior whitespace run to a single ASCII space. Default: false. */
  readonly minify?: boolean;
  /** Collapse interior whitespace runs containing line breaks to a single ASCII space. Default: true. */
  readonly flattenLineBreaks?: boolean;
}

export interface MultilineOptions {
  /** Trim trailing Unicode White_Space from each retained line. Default: true. */
  readonly trimLineEnds?: boolean;
}

export interface TruncateResult {
  readonly text: string;
  readonly truncated: boolean;
}

function isLineBreakCodeUnit(ch: string): boolean {
  return ch === "\r" || ch === "\n" || ch === "\u0085" || ch === "\u2028" || ch === "\u2029";
}

/**
 * Clean single-line text using Unicode `\p{White_Space}` in a single linear pass.
 * Trims leading and trailing whitespace; collapses interior runs according to
 * `minify` and `flattenLineBreaks`.
 */
export function singleLine(text: string, options: SingleLineOptions = {}): string {
  const { minify = false, flattenLineBreaks = true } = options;
  let out = "";
  let i = 0;
  const n = text.length;

  // Skip leading whitespace.
  while (i < n && WHITESPACE.test(text[i]!)) i += 1;

  let runStart = -1;
  let runHasBreak = false;

  while (i < n) {
    const ch = text[i]!;
    if (WHITESPACE.test(ch)) {
      if (runStart === -1) {
        runStart = i;
        runHasBreak = false;
      }
      if (isLineBreakCodeUnit(ch)) runHasBreak = true;
      i += 1;
      continue;
    }

    if (runStart !== -1) {
      if (minify || (flattenLineBreaks && runHasBreak)) {
        out += " ";
      } else {
        out += text.slice(runStart, i);
      }
      runStart = -1;
      runHasBreak = false;
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Normalize line endings to `\n`, optionally trim trailing Unicode whitespace on
 * each line, and drop leading and trailing blank lines.
 */
export function multiline(text: string, options: MultilineOptions = {}): string {
  const { trimLineEnds = true } = options;
  const rawLines = text.split(/\r\n|\r|\n/);
  const lines = rawLines.map((line) => {
    if (!trimLineEnds) return line;
    let end = line.length;
    while (end > 0 && WHITESPACE.test(line[end - 1]!)) end -= 1;
    return line.slice(0, end);
  });

  const isBlank = (line: string): boolean => {
    for (let i = 0; i < line.length; i += 1) {
      if (!WHITESPACE.test(line[i]!)) return false;
    }
    return true;
  };

  let first = 0;
  while (first < lines.length && isBlank(lines[first]!)) first += 1;
  let last = lines.length - 1;
  while (last >= first && isBlank(lines[last]!)) last -= 1;

  if (first > last) return "";
  return lines.slice(first, last + 1).join("\n");
}

/**
 * Clean text to minified single-line form and truncate to at most `maxGraphemes`
 * Unicode grapheme clusters without leaving a dangling trailing space.
 */
export function truncate(text: string, maxGraphemes: number): TruncateResult {
  if (maxGraphemes <= 0) {
    const cleaned = singleLine(text, { minify: true });
    return { text: "", truncated: cleaned.length > 0 };
  }

  const cleaned = singleLine(text, { minify: true });
  if (cleaned.length === 0) return { text: "", truncated: false };

  let out = "";
  let count = 0;
  let pendingSpace = "";
  let truncated = false;

  for (const { segment } of GRAPHEME_SEGMENTER.segment(cleaned)) {
    if (segment === " ") {
      if (out.length > 0) pendingSpace = " ";
      continue;
    }

    const needed = pendingSpace.length > 0 ? 2 : 1;
    if (count + needed > maxGraphemes) {
      truncated = true;
      break;
    }

    if (pendingSpace.length > 0) {
      out += pendingSpace;
      count += 1;
      pendingSpace = "";
    }

    // Some prepended combining marks can form a grapheme cluster ending with a
    // space; trim trailing space if this ends up as the final cluster.
    out += segment;
    count += 1;
  }

  if (truncated) {
    let end = out.length;
    while (end > 0 && WHITESPACE.test(out[end - 1]!)) end -= 1;
    out = out.slice(0, end);
  }

  return { text: out, truncated };
}
