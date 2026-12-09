import { BrowserWindow, screen, type Rectangle } from "electron";

export const MINIMUM_VISIBLE_EDGE = 128;

/**
 * Verify that `bounds` overlaps at least one display work area by at least
 * `MINIMUM_VISIBLE_EDGE` pixels (clamped to the window and display dimensions
 * so compact windows or screens remain admissible).
 */
export function hasUsableWindowBounds(
  bounds: Rectangle,
  workAreas: readonly Rectangle[],
): boolean {
  if (bounds.width <= 0 || bounds.height <= 0) return false;

  return workAreas.some((area) => {
    if (area.width <= 0 || area.height <= 0) return false;
    const visibleWidth = Math.max(
      0,
      Math.min(bounds.x + bounds.width, area.x + area.width) -
        Math.max(bounds.x, area.x),
    );
    const visibleHeight = Math.max(
      0,
      Math.min(bounds.y + bounds.height, area.y + area.height) -
        Math.max(bounds.y, area.y),
    );
    return (
      visibleWidth >= Math.min(MINIMUM_VISIBLE_EDGE, bounds.width, area.width) &&
      visibleHeight >= Math.min(MINIMUM_VISIBLE_EDGE, bounds.height, area.height)
    );
  });
}

/**
 * Create a persisted `BrowserWindow` and verify that its normal (unmaximized)
 * bounds intersect an active display. If the persisted position fell off-screen
 * (e.g. a disconnected external monitor), destroy the hidden window, clear
 * persisted state for `name`, and recreate cleanly.
 */
export function createWindowWithUsablePersistedBounds(
  name: string,
  create: () => BrowserWindow,
): BrowserWindow {
  const window = create();
  const workAreas = screen.getAllDisplays().map((display) => display.workArea);
  if (hasUsableWindowBounds(window.getNormalBounds(), workAreas)) {
    return window;
  }

  window.destroy();
  BrowserWindow.clearPersistedState(name);
  return create();
}
