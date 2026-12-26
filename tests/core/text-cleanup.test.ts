import { describe, expect, it } from "vitest";
import { multiline, singleLine, truncate } from "../../src/core/index.js";

describe("core/text-cleanup", () => {
  it("cleans single-line text using Unicode White_Space (excluding BOM) and only CR/LF line breaks", () => {
    expect(singleLine("  hello   world \u0085")).toBe("hello   world");
    expect(singleLine("  hello   world ", { minify: true })).toBe("hello world");
    expect(singleLine("a\r\n  b\nc")).toBe("a b c");
    expect(singleLine("a\nb", { flattenLineBreaks: false })).toBe("a\nb");
    // Only CR LF, CR, and LF are line breaks; VT, FF, NEL, LS, and PS are whitespace only.
    const nonBreakWs = "a\u0085b\u2028c\u2029d\ve\ff";
    expect(singleLine(nonBreakWs)).toBe(nonBreakWs);
    expect(singleLine(nonBreakWs, { minify: true })).toBe("a b c d e f");
    // U+FEFF is NOT Unicode White_Space, so it is preserved.
    expect(singleLine("\uFEFFabc")).toBe("\uFEFFabc");
    expect(singleLine("\u3000日本語\u2003テキスト\u3000", { minify: true })).toBe(
      "日本語 テキスト",
    );
  });

  it("cleans multiline text, normalizing line endings and edge blank lines", () => {
    expect(multiline("\r\n  \r\nhello  \r\n\tworld\u3000\n\n  ")).toBe(
      "hello\n\tworld",
    );
    expect(multiline("\nline1  \nline2  \n", { trimLineEnds: false })).toBe(
      "line1  \nline2  ",
    );
    expect(multiline("   \n\t\r\n  ")).toBe("");
    // LF+CR and CR+CRLF are two breaks; U+2028/U+2029/U+0085 do not split lines.
    expect(multiline("a\n\rb")).toBe("a\n\nb");
    expect(multiline("a\r\r\nb")).toBe("a\n\nb");
    expect(multiline("a\u2028b\u2029c\u0085d")).toBe("a\u2028b\u2029c\u0085d");
  });

  it("truncates by grapheme cluster with minimum length n (n + 1 on joining space) and honest cut", () => {
    expect(truncate("hello world", 5)).toEqual({ text: "hello", truncated: true });
    // Minimum length 6: joining space + next grapheme are written together (7 = n + 1).
    expect(truncate("hello world", 6)).toEqual({ text: "hello w", truncated: true });
    expect(truncate("hello w   ", 6)).toEqual({ text: "hello w", truncated: false });
    expect(truncate("hello     ", 5)).toEqual({ text: "hello", truncated: false });
    expect(truncate("hello world", 7)).toEqual({ text: "hello w", truncated: true });
    expect(truncate("hello world", 20)).toEqual({ text: "hello world", truncated: false });
    expect(truncate("a b c", 2)).toEqual({ text: "a b", truncated: true });

    // Family ZWJ emoji is 1 grapheme cluster.
    const family = "👨‍👩‍👧‍👦";
    expect(truncate(`${family}abc`, 2)).toEqual({ text: `${family}a`, truncated: true });

    // Leading and interior whitespace before combining marks never leak extra spaces.
    expect(truncate(" \u0301note", 10)).toEqual({ text: "\u0301note", truncated: false });
    expect(truncate("a  \u0301b", 10)).toEqual({ text: "a \u0301b", truncated: false });

    // Zero or negative budget always returns empty and uncut.
    expect(truncate("abc", 0)).toEqual({ text: "", truncated: false });
    expect(truncate("abc", -5)).toEqual({ text: "", truncated: false });
    expect(truncate("   ", 0)).toEqual({ text: "", truncated: false });

    // Long input stops early without allocating a cleaned copy of the whole string.
    const huge = "word ".repeat(200_000);
    expect(truncate(huge, 10)).toEqual({ text: "word word w", truncated: true });
  });
});
