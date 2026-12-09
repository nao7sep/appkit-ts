import { BrowserWindow, nativeTheme } from "electron";

export type ThemePreference = "system" | "light" | "dark";

export const LIGHT_WINDOW_BACKGROUND = "#ffffff" as const;
export const DARK_WINDOW_BACKGROUND = "#242424" as const;

export function normalizeThemePreference(value: unknown): ThemePreference {
  if (value === "light" || value === "dark" || value === "system") {
    return value;
  }
  return "system";
}

export function windowBackground(
  dark: boolean = nativeTheme.shouldUseDarkColors,
): string {
  return dark ? DARK_WINDOW_BACKGROUND : LIGHT_WINDOW_BACKGROUND;
}

/**
 * Synchronize every open non-destroyed `BrowserWindow` background color with
 * the current dark/light theme so window chrome and resizes never flash white
 * or black.
 */
export function syncWindowBackgrounds(
  dark: boolean = nativeTheme.shouldUseDarkColors,
): void {
  const color = windowBackground(dark);
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.setBackgroundColor(color);
    }
  }
}

/**
 * Apply a `ThemePreference` to Electron's `nativeTheme` and synchronize all
 * open window backgrounds immediately.
 */
export function applyThemePreference(preference: ThemePreference): void {
  nativeTheme.themeSource = normalizeThemePreference(preference);
  syncWindowBackgrounds(nativeTheme.shouldUseDarkColors);
}

/**
 * Subscribe to OS theme updates via `nativeTheme.on("updated", ...)`, syncing
 * open window backgrounds and invoking `onChanged` when provided. Returns an
 * unsubscribe function.
 */
export function followOsThemeChanges(
  onChanged?: (dark: boolean) => void,
): () => void {
  const listener = (): void => {
    const dark = nativeTheme.shouldUseDarkColors;
    syncWindowBackgrounds(dark);
    onChanged?.(dark);
  };
  nativeTheme.on("updated", listener);
  return () => {
    nativeTheme.off("updated", listener);
  };
}
