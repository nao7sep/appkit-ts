import { describe, expect, it } from "vitest";
import {
  BLUESKY_LIMIT,
  THREADS_LIMIT,
  X_LIMIT,
  blueskyLength,
  characterCount,
  getTextCounts,
  hasEnabledCount,
  threadsLength,
  wordCount,
  xWeightedCount,
} from "../../src/counts/index.js";

describe("counts", () => {
  it("counts words and returns unclear when >5% of letters are unspaced scripts", () => {
    expect(wordCount("")).toBe(0);
    expect(wordCount("   ---  ")).toBe(0);
    expect(wordCount("123")).toBe(1);
    expect(wordCount("Hello, world! 42")).toBe(3);
    expect(wordCount("日本語のテキストです")).toBe("unclear");
    expect(wordCount("ภาษาไทย")).toBe("unclear");
    // 1 Japanese character out of 25 English letters (4% <= 5%) remains countable
    expect(wordCount("a".repeat(25) + " 日")).toBe(2);
  });

  it("counts Unicode code points, Bluesky graphemes, Threads UTF-8 emoji bytes, and X weights", () => {
    const family = "👨‍👩‍👧‍👦"; // 7 code points, 1 grapheme, 25 UTF-8 bytes
    expect(characterCount(family)).toBe(7);
    expect(blueskyLength(family)).toBe(1);
    expect(threadsLength(family)).toBe(25);
    expect(threadsLength(`hi ${family}`)).toBe(3 + 25);

    // X counts URLs as 23 weighted chars and empty string as 0 (not over!)
    expect(xWeightedCount("")).toBe(0);
    expect(xWeightedCount("https://example.com/a/very/long/path/here")).toBe(23);
    expect(xWeightedCount("日本語")).toBe(6);
  });

  it("respects switches in getTextCounts and hasEnabledCount", () => {
    expect(hasEnabledCount(null)).toBe(false);
    expect(hasEnabledCount({})).toBe(false);
    expect(hasEnabledCount({ x: true })).toBe(true);

    const partial = getTextCounts("hello", { words: true, x: true });
    expect(partial.words).toBe(1);
    expect(partial.chars).toBeUndefined();
    expect(partial.x).toEqual({ count: 5, limit: X_LIMIT, over: false });
    expect(partial.bluesky).toBeUndefined();
    expect(partial.threads).toBeUndefined();

    const full = getTextCounts("a".repeat(301));
    expect(full.chars).toBe(301);
    expect(full.x).toEqual({ count: 301, limit: X_LIMIT, over: true });
    expect(full.bluesky).toEqual({ count: 301, limit: BLUESKY_LIMIT, over: true });
    expect(full.threads).toEqual({ count: 301, limit: THREADS_LIMIT, over: false });
  });
});
