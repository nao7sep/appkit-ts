import { describe, expect, it } from "vitest";
import {
  BLUESKY_LIMIT,
  THREADS_LIMIT,
  X_LIMIT,
  getTextCounts,
  hasEnabledCount,
} from "../../src/counts/index.js";

describe("counts", () => {
  it("counts words and returns unclear when >5% of letters are unspaced scripts", () => {
    expect(getTextCounts("", { words: true }).words).toBe(0);
    expect(getTextCounts("   ---  ", { words: true }).words).toBe(0);
    expect(getTextCounts("123", { words: true }).words).toBe(1);
    expect(getTextCounts("Hello, world! 42", { words: true }).words).toBe(3);
    expect(getTextCounts("日本語のテキストです", { words: true }).words).toBe("unclear");
    expect(getTextCounts("ภาษาไทย", { words: true }).words).toBe("unclear");
    // 1 Japanese character out of 25 English letters (4% <= 5%) remains countable
    expect(getTextCounts("a".repeat(25) + " 日", { words: true }).words).toBe(2);
  });

  it("counts Unicode code points, Bluesky graphemes, Threads UTF-8 emoji bytes, and X weights", () => {
    const family = "👨‍👩‍👧‍👦"; // 7 code points, 1 grapheme, 25 UTF-8 bytes
    const counts = getTextCounts(family);
    expect(counts.chars).toBe(7);
    expect(counts.bluesky?.count).toBe(1);
    expect(counts.threads?.count).toBe(25);
    expect(getTextCounts(`hi ${family}`, { threads: true }).threads?.count).toBe(3 + 25);

    // X counts URLs as 23 weighted chars and empty string as 0 (not over)
    expect(getTextCounts("", { x: true }).x?.count).toBe(0);
    expect(getTextCounts("https://example.com/a/very/long/path/here", { x: true }).x?.count).toBe(23);
    expect(getTextCounts("日本語", { x: true }).x?.count).toBe(6);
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
