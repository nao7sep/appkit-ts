import { describe, expect, it } from "vitest";
import {
  ZOOM_DEFAULT,
  ZOOM_LEVELS,
  ZOOM_MAX,
  ZOOM_MIN,
  currentCompositeIndex,
  formatShortcutKey,
  isZoomInKey,
  isZoomOutKey,
  isZoomResetKey,
  modifierWord,
  nextIndex,
  removalFocusTargetId,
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
    expect(isZoomInKey({ ...base, key: "+", code: "Equal" }, true)).toBe(true);
    // Plain Cmd+= (without Shift) is also zoom-in, but JIS `^` / QWERTZ `´` on Equal without Shift are not
    expect(isZoomInKey({ ...base, key: "=", code: "Equal" }, true)).toBe(true);
    expect(isZoomInKey({ ...base, key: "^", code: "Equal" }, true)).toBe(false);
    expect(isZoomInKey({ ...base, key: "´", code: "Equal" }, true)).toBe(false);
    // WebKit JIS Shift+Semicolon & US Shift+Equal with unshifted key
    expect(
      isZoomInKey({ ...base, shiftKey: true, key: ";", code: "Semicolon" }, true),
    ).toBe(true);
    expect(
      isZoomInKey({ ...base, shiftKey: true, key: "=", code: "Equal" }, true),
    ).toBe(true);
    expect(isZoomOutKey({ ...base, key: "-", code: "Minus" }, true)).toBe(true);
    // AZERTY Digit0 with non-"0" key
    expect(isZoomResetKey({ ...base, key: "à", code: "Digit0" }, true)).toBe(true);
    // Non-Apple rejects Meta
    expect(isZoomInKey({ ...base, key: "+", code: "Equal" }, false)).toBe(false);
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
});
