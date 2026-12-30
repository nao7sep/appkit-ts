import { execFileSync } from "node:child_process";
import { BrowserWindow, nativeTheme, systemPreferences } from "electron";

export type Appearance = "light" | "dark";
export type ThemePreference = "system" | Appearance;

export const LIGHT_WINDOW_BACKGROUND = "#ffffff" as const;
export const DARK_WINDOW_BACKGROUND = "#161618" as const;

const WINDOWS_APPS_USE_LIGHT_THEME_RE =
  /AppsUseLightTheme\s+REG_DWORD\s+0x0+\b/i;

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
 * Return the OS app appearance (`"dark"` or `"light"`) on macOS and Windows
 * even while `nativeTheme.themeSource` is forced to `"light"` or `"dark"`,
 * falling back best-effort to `nativeTheme.shouldUseDarkColors` when an OS
 * query is unavailable. Never throws.
 */
export function systemAppearance(): Appearance {
  try {
    if (process.platform === "darwin") {
      // `NSUserDefaults` retains the real macOS appearance (including Auto)
      // when `themeSource` overrides `NSApplication.effectiveAppearance`.
      return systemPreferences.getUserDefault("AppleInterfaceStyle", "string") ===
        "Dark"
        ? "dark"
        : "light";
    }

    if (nativeTheme.themeSource === "system") {
      return nativeTheme.shouldUseDarkColors ? "dark" : "light";
    }

    if (process.platform === "win32") {
      const output = execFileSync(
        "reg",
        [
          "query",
          "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
          "/v",
          "AppsUseLightTheme",
        ],
        { encoding: "utf8", timeout: 2000, windowsHide: true },
      );
      return WINDOWS_APPS_USE_LIGHT_THEME_RE.test(output) ? "dark" : "light";
    }
  } catch {
    // Fall back to Electron's nativeTheme when the OS query is unavailable.
  }

  return nativeTheme.shouldUseDarkColors ? "dark" : "light";
}

/**
 * Synchronize every open non-destroyed `BrowserWindow` background color with
 * the current dark/light theme so window chrome and resizes never flash white
 * or black.
 */
function syncWindowBackgrounds(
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
 * Subscribe to theme updates via `nativeTheme.on("updated", ...)` and, on
 * macOS, `AppleInterfaceThemeChangedNotification` (so forced-theme callers are
 * still notified when the OS appearance changes). `onChanged` always receives
 * the app's effective `nativeTheme.shouldUseDarkColors`; callers that need the
 * underlying OS appearance should query `systemAppearance()`.
 */
export function followOsThemeChanges(
  onChanged?: (dark: boolean) => void,
): () => void {
  const nativeListener = (): void => {
    const dark = nativeTheme.shouldUseDarkColors;
    syncWindowBackgrounds(dark);
    onChanged?.(dark);
  };
  nativeTheme.on("updated", nativeListener);

  let macSubscriptionId: number | null = null;
  if (
    process.platform === "darwin" &&
    typeof systemPreferences?.subscribeNotification === "function"
  ) {
    macSubscriptionId = systemPreferences.subscribeNotification(
      "AppleInterfaceThemeChangedNotification",
      () => {
        if (nativeTheme.themeSource !== "system") {
          onChanged?.(nativeTheme.shouldUseDarkColors);
        }
      },
    );
  }

  return () => {
    nativeTheme.off("updated", nativeListener);
    if (
      macSubscriptionId !== null &&
      typeof systemPreferences?.unsubscribeNotification === "function"
    ) {
      systemPreferences.unsubscribeNotification(macSubscriptionId);
    }
  };
}
