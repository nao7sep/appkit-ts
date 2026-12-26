// Unicode White_Space property includes U+0085 (NEL) and excludes U+FEFF (BOM)
// and ASCII control separators U+001C-U+001F, unlike JS `\s` / `.trim()`.
// All 25 Unicode White_Space code points lie in the BMP (U+0009..U+3000), so
// testing individual UTF-16 code units never splits surrogate pairs.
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
  // Only CR LF, lone CR, and lone LF are line breaks (text-cleanup-conventions).
  // Vertical tab, form feed, U+0085, U+2028, and U+2029 are whitespace only.
  return ch === "\r" || ch === "\n";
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
 * Produce a one-line preview cut to at least `maxGraphemes` extended grapheme
 * clusters (joining spaces included), collapsing every whitespace run to one
 * ASCII space without leading or trailing space.
 *
 * A joining space is written only together with the following visible grapheme,
 * so the result may hold `maxGraphemes + 1` graphemes. Stops as soon as a
 * visible grapheme is seen past the budget without pre-allocating a cleaned
 * copy of the whole input. Returns `{ text: "", truncated: false }` when
 * `maxGraphemes <= 0`.
 */
export function truncate(text: string, maxGraphemes: number): TruncateResult {
  if (!(maxGraphemes > 0) || text.length === 0) {
    return { text: "", truncated: false };
  }

  let out = "";
  let count = 0;
  let pendingSpace = false;
  let i = 0;
  const n = text.length;

  while (i < n) {
    let sawWhitespace = false;
    while (i < n && WHITESPACE.test(text[i]!)) {
      sawWhitespace = true;
      i += 1;
    }
    if (i >= n) break;

    if (sawWhitespace && count > 0) {
      pendingSpace = true;
    }

    // Found at least one visible character past the stopping point.
    if (count >= maxGraphemes) {
      return { text: out, truncated: true };
    }

    const chunkStart = i;
    while (i < n && !WHITESPACE.test(text[i]!)) {
      i += 1;
    }

    // Segmenting each non-whitespace chunk separately ensures a leading or
    // interior space followed by a combining mark (e.g. " \u0301note") never
    // glues the space onto the combining mark.
    for (const { segment } of GRAPHEME_SEGMENTER.segment(text.slice(chunkStart, i))) {
      if (count >= maxGraphemes) {
        return { text: out, truncated: true };
      }
      if (pendingSpace) {
        out += " ";
        count += 1;
        pendingSpace = false;
      }
      out += segment;
      count += 1;
    }
  }

  return { text: out, truncated: false };
}
