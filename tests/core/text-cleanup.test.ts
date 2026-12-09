import { describe, expect, it } from "vitest";
import { multiline, singleLine, truncate } from "../../src/core/index.js";

describe("core/text-cleanup", () => {
  it("cleans single-line text using Unicode White_Space (excluding BOM)", () => {
    expect(singleLine("  hello   world \u0085")).toBe("hello   world");
    expect(singleLine("  hello   world ", { minify: true })).toBe("hello world");
    expect(singleLine("a\r\n  b\nc")).toBe("a b c");
    expect(singleLine("a\nb", { flattenLineBreaks: false })).toBe("a\nb");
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
  });

  it("truncates by grapheme cluster without leaving dangling spaces", () => {
    expect(truncate("hello world", 5)).toEqual({ text: "hello", truncated: true });
    expect(truncate("hello world", 6)).toEqual({ text: "hello", truncated: true });
    expect(truncate("hello world", 7)).toEqual({ text: "hello w", truncated: true });
    expect(truncate("hello world", 20)).toEqual({ text: "hello world", truncated: false });

    // Family ZWJ emoji is 1 grapheme cluster.
    const family = "👨‍👩‍👧‍👦";
    expect(truncate(`${family}abc`, 2)).toEqual({ text: `${family}a`, truncated: true });
    expect(truncate("abc", 0)).toEqual({ text: "", truncated: true });
    expect(truncate("   ", 0)).toEqual({ text: "", truncated: false });
  });
});
