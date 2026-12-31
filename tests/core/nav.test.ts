import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ZOOM_DEFAULT,
  ZOOM_LEVELS,
  ZOOM_MAX,
  ZOOM_MIN,
  currentCompositeIndex,
  formatShortcutKey,
  isApplePlatform,
  isZoomOutKey,
  isZoomResetKey,
  modifierWord,
  nextIndex,
  removalFocusTargetId,
  shortcutLetter,
  stepZoomIn,
  stepZoomOut,
} from "../../src/core/index.js";

describe("core/nav", () => {
  it("computes clamped roving-focus nextIndex and composite indices", () => {
    expect(nextIndex("next", 0, 0)).toBe(-1);
    expect(nextIndex("next", -1, 4)).toBe(0);
    expect(nextIndex("prev", -1, 4)).toBe(3);
    expect(nextIndex("next", 3, 4)).toBe(3);
    expect(nextIndex("prev", 0, 4)).toBe(0);
    // Out-of-bounds current >= length clamps cleanly within [0, length - 1]
    expect(nextIndex("prev", 10, 4)).toBe(3);
    expect(nextIndex("page-prev", 10, 4, 2)).toBe(3);
    expect(nextIndex("page-next", 1, 10, 5)).toBe(6);
    expect(nextIndex("page-prev", 2, 10, 5)).toBe(0);
    expect(nextIndex("first", 5, 10)).toBe(0);
    expect(nextIndex("last", 2, 10)).toBe(9);

    expect(
      currentCompositeIndex({
        ids: ["a", "b", "c"],
        focusedId: null,
        activeId: "c",
        selectedId: "a",
      }),
    ).toBe(2);
    expect(
      currentCompositeIndex({
        ids: ["a", "b"],
        focusedId: "missing",
        activeId: "b",
      }),
    ).toBe(1);

    expect(removalFocusTargetId(["a", "c"], 1)).toBe("c");
    expect(removalFocusTargetId(["a", "b"], 2)).toBe("b");
    expect(removalFocusTargetId([], 0)).toBeNull();
  });

  it("steps zoom levels and matches WebKit US/JIS/AZERTY zoom shortcuts", () => {
    expect(ZOOM_DEFAULT).toBe(1.0);
    expect(ZOOM_MIN).toBe(ZOOM_LEVELS[0]);
    expect(ZOOM_MAX).toBe(ZOOM_LEVELS[ZOOM_LEVELS.length - 1]);
    expect(stepZoomIn(1.0)).toBe(1.2);
    expect(stepZoomOut(1.0)).toBe(0.9);
    expect(stepZoomIn(10)).toBe(ZOOM_MAX);
    expect(stepZoomOut(0.1)).toBe(ZOOM_MIN);

    const base = { metaKey: true, ctrlKey: false, altKey: false, shiftKey: false };
    expect(isZoomOutKey({ ...base, key: "-", code: "Minus" }, true)).toBe(true);
    expect(isZoomOutKey({ ...base, key: "-", code: "Minus" }, false)).toBe(false);
    // AZERTY Digit0 with non-"0" key
    expect(isZoomResetKey({ ...base, key: "à", code: "Digit0" }, true)).toBe(true);
  });

  it("formats shortcut keys and modifier words", () => {
    expect(modifierWord(true)).toBe("Cmd");
    expect(modifierWord(false)).toBe("Ctrl");
    expect(formatShortcutKey("ArrowUp")).toBe("Up");
    expect(formatShortcutKey(" ")).toBe("Space");
    expect(formatShortcutKey(",")).toBe("Comma");
    expect(formatShortcutKey("k")).toBe("K");
    expect(formatShortcutKey("Enter")).toBe("Enter");
  });

  it("resolves shortcutLetter with Latin-first matching and non-Latin fallback", () => {
    // ASCII letters with and without code
    expect(shortcutLetter({ key: "n" })).toBe("n");
    expect(shortcutLetter({ key: "N" })).toBe("n");
    expect(shortcutLetter({ key: "n", code: "KeyN" })).toBe("n");
    expect(shortcutLetter({ key: "N", code: "KeyN" })).toBe("n");

    // Rearranged Latin layouts (AZERTY/Dvorak/Colemak) follow event.key
    expect(shortcutLetter({ key: "a", code: "KeyQ" })).toBe("a");
    expect(shortcutLetter({ key: "F", code: "KeyU" })).toBe("f");

    // ASCII punctuation and named keys never fall back to physical Key*
    expect(shortcutLetter({ key: ",", code: "KeyM" })).toBeNull();
    expect(shortcutLetter({ key: "/", code: "KeyS" })).toBeNull();
    expect(shortcutLetter({ key: ".", code: "KeyM" })).toBeNull();
    expect(shortcutLetter({ key: "1", code: "KeyA" })).toBeNull();
    expect(shortcutLetter({ key: " ", code: "KeyA" })).toBeNull();
    expect(shortcutLetter({ key: "Enter", code: "KeyM" })).toBeNull();

    // Accented Latin letters and dead keys stay on their Latin layout (no fallback)
    expect(shortcutLetter({ key: "é", code: "KeyW" })).toBeNull();
    expect(shortcutLetter({ key: "ü", code: "KeyU" })).toBeNull();
    expect(shortcutLetter({ key: "Dead", code: "KeyY" })).toBeNull();

    // Non-Latin layouts fall back to physical KeyA–KeyZ
    expect(shortcutLetter({ key: "т", code: "KeyN" })).toBe("n");
    expect(shortcutLetter({ key: "ㄴ", code: "KeyS" })).toBe("s");
    expect(shortcutLetter({ key: "ら", code: "KeyO" })).toBe("o");

    // Unmapped/empty keys fall back only for KeyA–KeyZ
    expect(shortcutLetter({ key: "Unidentified", code: "KeyG" })).toBe("g");
    expect(shortcutLetter({ key: "Process", code: "KeyG" })).toBe("g");
    expect(shortcutLetter({ key: "", code: "KeyG" })).toBe("g");
    expect(shortcutLetter({ code: "KeyG" })).toBe("g");
    expect(shortcutLetter({ key: "Unidentified", code: "Digit1" })).toBeNull();
    expect(shortcutLetter({ key: "Process", code: "Enter" })).toBeNull();
    expect(shortcutLetter({ key: "т", code: "Semicolon" })).toBeNull();
    expect(shortcutLetter({ key: "т" })).toBeNull();
    expect(shortcutLetter({})).toBeNull();
  });

  describe("isApplePlatform", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("detects Apple platforms from explicit strings and navigator hints", () => {
      expect(isApplePlatform("darwin")).toBe(true);
      expect(isApplePlatform("MacIntel")).toBe(true);
      expect(isApplePlatform("macOS")).toBe(true);
      expect(isApplePlatform("iPhone")).toBe(true);
      expect(isApplePlatform("iPad")).toBe(true);
      expect(isApplePlatform("iPod")).toBe(true);
      expect(isApplePlatform("win32")).toBe(false);
      expect(isApplePlatform("Win32")).toBe(false);
      expect(isApplePlatform("linux")).toBe(false);
      expect(isApplePlatform(null)).toBe(false);

      expect(isApplePlatform({ platform: "MacIntel" })).toBe(true);
      expect(
        isApplePlatform({
          platform: "",
          userAgentData: { platform: "macOS" },
          userAgent: "Linux",
        }),
      ).toBe(true);
      expect(
        isApplePlatform({
          platform: "",
          userAgentData: { platform: "" },
          userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        }),
      ).toBe(true);
      expect(
        isApplePlatform({
          platform: "Win32",
          userAgentData: { platform: "Windows" },
          userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        }),
      ).toBe(false);
      expect(
        isApplePlatform({
          platform: "",
          userAgentData: { platform: "" },
          userAgent: "Mozilla/5.0 (darwin) AppleWebKit/537.36 (KHTML, like Gecko) jsdom/26.0.0",
        }),
      ).toBe(false);
      expect(isApplePlatform({})).toBe(false);
    });

    it("reads globalThis.navigator on each call and returns false when undefined", () => {
      vi.stubGlobal("navigator", undefined);
      expect(isApplePlatform()).toBe(false);

      vi.stubGlobal("navigator", { platform: "MacIntel" });
      expect(isApplePlatform()).toBe(true);

      vi.stubGlobal("navigator", { platform: "Win32" });
      expect(isApplePlatform()).toBe(false);
    });
  });
});
