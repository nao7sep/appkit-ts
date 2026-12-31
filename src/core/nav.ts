export type NavDirection =
  | "next"
  | "prev"
  | "first"
  | "last"
  | "page-next"
  | "page-prev";

/**
 * Compute the next clamped roving-focus index in a composite widget (listbox,
 * tablist, toolbar, segmented group). Never wraps around boundaries.
 */
export function nextIndex(
  direction: NavDirection,
  current: number,
  length: number,
  pageStep = 1,
): number {
  if (length <= 0) return -1;
  const last = length - 1;
  const step = Math.max(1, Math.trunc(pageStep));

  switch (direction) {
    case "first":
      return 0;
    case "last":
      return last;
    case "next":
      return current < 0 ? 0 : Math.min(last, current + 1);
    case "prev":
      return current < 0 ? last : Math.max(0, Math.min(last, current - 1));
    case "page-next":
      return current < 0 ? 0 : Math.min(last, current + step);
    case "page-prev":
      return current < 0 ? last : Math.max(0, Math.min(last, current - step));
  }
}

export interface CompositeIndexInput {
  readonly ids: readonly string[];
  readonly focusedId?: string | null;
  readonly activeId?: string | null;
  readonly selectedId?: string | null;
}

/**
 * Locate the current composite index by checking focused, then active, then
 * selected item IDs against `ids`.
 */
export function currentCompositeIndex({
  ids,
  focusedId,
  activeId,
  selectedId,
}: CompositeIndexInput): number {
  for (const candidate of [focusedId, activeId, selectedId]) {
    if (candidate == null) continue;
    const index = ids.indexOf(candidate);
    if (index >= 0) return index;
  }
  return -1;
}

/**
 * Pick the focus target ID after removing the item previously at `removedIndex`:
 * prefer the item that shifted into `removedIndex`, else the previous item, else `null`.
 */
export function removalFocusTargetId(
  remainingIds: readonly string[],
  removedIndex: number,
): string | null {
  if (remainingIds.length === 0) return null;
  const clamped = Math.max(0, Math.min(removedIndex, remainingIds.length - 1));
  return remainingIds[clamped] ?? null;
}

export const ZOOM_LEVELS = [
  0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.2, 1.4, 1.7, 2.0, 2.4, 2.9, 3.5, 4.2, 5.0,
] as const;

export const ZOOM_DEFAULT = 1.0;
export const ZOOM_MIN = ZOOM_LEVELS[0];
export const ZOOM_MAX = ZOOM_LEVELS[ZOOM_LEVELS.length - 1];

function nearestZoomIndex(current: number): number {
  let bestIndex = 0;
  let bestDistance = Math.abs(ZOOM_LEVELS[0] - current);
  for (let i = 1; i < ZOOM_LEVELS.length; i += 1) {
    const distance = Math.abs(ZOOM_LEVELS[i]! - current);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = i;
    }
  }
  return bestIndex;
}

export function stepZoomIn(current: number): number {
  const index = nearestZoomIndex(current);
  return ZOOM_LEVELS[Math.min(ZOOM_LEVELS.length - 1, index + 1)]!;
}

export function stepZoomOut(current: number): number {
  const index = nearestZoomIndex(current);
  return ZOOM_LEVELS[Math.max(0, index - 1)]!;
}

export interface ZoomKeyEventLike {
  readonly key: string;
  readonly code: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

export function hasPrimaryModifier(
  event: Pick<ZoomKeyEventLike, "metaKey" | "ctrlKey" | "altKey">,
  isApple: boolean,
): boolean {
  if (event.altKey) return false;
  return isApple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

export function isZoomOutKey(event: ZoomKeyEventLike, isApple: boolean): boolean {
  return hasPrimaryModifier(event, isApple) && event.key === "-";
}

/**
 * Match zoom-reset shortcuts (`0` or `Digit0` for AZERTY keyboards where `0`
 * sits on the shifted layer).
 */
export function isZoomResetKey(event: ZoomKeyEventLike, isApple: boolean): boolean {
  if (!hasPrimaryModifier(event, isApple)) return false;
  return event.key === "0" || event.code === "Digit0";
}

export interface PlatformHint {
  readonly platform?: string;
  readonly userAgentData?: { readonly platform?: string };
  readonly userAgent?: string;
}

const APPLE_PLATFORM_STRING_RE = /Mac|iPhone|iPad|iPod|darwin/i;
const APPLE_NAVIGATOR_RE = /Mac|iPhone|iPad|iPod/i;

/**
 * Detect Apple platforms (macOS, iOS, iPadOS) from an explicit platform string,
 * a Navigator-like hint, or `globalThis.navigator`. Evaluated on each call and
 * returns `false` when no platform information is available. Server-side callers
 * on Node 21+ (which exposes `globalThis.navigator`) should pass an explicit hint.
 */
export function isApplePlatform(hint?: string | PlatformHint | null): boolean {
  if (typeof hint === "string") {
    return APPLE_PLATFORM_STRING_RE.test(hint);
  }
  const source: PlatformHint | undefined =
    hint === undefined
      ? (globalThis as { navigator?: PlatformHint }).navigator
      : (hint ?? undefined);
  if (!source) return false;
  const label =
    source.platform || source.userAgentData?.platform || source.userAgent || "";
  return APPLE_NAVIGATOR_RE.test(label);
}

export function modifierWord(isApple: boolean): "Cmd" | "Ctrl" {
  return isApple ? "Cmd" : "Ctrl";
}

const KEY_DISPLAY: Readonly<Record<string, string>> = {
  ArrowLeft: "Left",
  ArrowRight: "Right",
  ArrowUp: "Up",
  ArrowDown: "Down",
  " ": "Space",
  ",": "Comma",
  "/": "Slash",
};

export function formatShortcutKey(key: string): string {
  const mapped = KEY_DISPLAY[key];
  if (mapped !== undefined) return mapped;
  return key.length === 1 ? key.toUpperCase() : key;
}

const ASCII_LETTER_RE = /^[a-z]$/i;
const NON_ASCII_RE = /[^\x00-\x7f]/;
const LATIN_SCRIPT_RE = /\p{Script=Latin}/u;
const PHYSICAL_KEY_LETTER_RE = /^Key([A-Z])$/;

/**
 * Resolve the lowercase ASCII shortcut letter (`a`–`z`) for a raw key event.
 * Uses `event.key` when it is an ASCII letter so rearranged Latin layouts
 * (AZERTY, Dvorak, Colemak) follow the printed key. Falls back to physical
 * `KeyA`–`KeyZ` only when `event.key` is non-Latin or unmapped, so ASCII
 * punctuation (e.g. AZERTY `,` on `KeyM`), accented Latin letters (e.g. BÉPO
 * `é` on `KeyW`), and dead keys never misfire an unrelated letter shortcut.
 */
export function shortcutLetter(event: {
  readonly key?: string;
  readonly code?: string;
}): string | null {
  const key = event.key ?? "";
  if (ASCII_LETTER_RE.test(key)) {
    return key.toLowerCase();
  }
  const isNonLatinOrUnmapped =
    key === "" ||
    key === "Unidentified" ||
    key === "Process" ||
    (NON_ASCII_RE.test(key) && !LATIN_SCRIPT_RE.test(key));
  if (!isNonLatinOrUnmapped) return null;
  const match = event.code ? PHYSICAL_KEY_LETTER_RE.exec(event.code) : null;
  return match?.[1] ? match[1].toLowerCase() : null;
}
