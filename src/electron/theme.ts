import { execFileSync } from "node:child_process";
import { BrowserWindow, nativeTheme, systemPreferences } from "electron";

export type Appearance = "light" | "dark";
export type ThemePreference = "system" | Appearance;

export const LIGHT_WINDOW_BACKGROUND = "#ffffff" as const;
export const DARK_WINDOW_BACKGROUND = "#161618" as const;

const WINDOWS_APPS_USE_LIGHT_THEME_RE =
  /AppsUseLightTheme\s+REG_DWORD\s+0x0+\b/i;

// Last OS appearance seen while following `system`, used as a fallback on
// platforms where Electron shadows `shouldUseDarkColors` under a forced theme.
let lastSystemDark: boolean | null = null;

function noteSystemAppearance(): void {
  if (nativeTheme.themeSource === "system") {
    lastSystemDark = nativeTheme.shouldUseDarkColors;
  }
}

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
 * Return the OS app appearance (`"dark"` or `"light"`) even while
 * `nativeTheme.themeSource` is forced to `"light"` or `"dark"`. Never throws.
 */
export function systemAppearance(): Appearance {
  try {
    if (process.platform === "darwin") {
      if (typeof systemPreferences?.getUserDefault === "function") {
        // `NSUserDefaults` retains the real macOS appearance (including Auto)
        // when `themeSource` overrides `NSApplication.effectiveAppearance`.
        const dark =
          systemPreferences.getUserDefault("AppleInterfaceStyle", "string") ===
          "Dark";
        lastSystemDark = dark;
        return dark ? "dark" : "light";
      }
      return (lastSystemDark ?? nativeTheme.shouldUseDarkColors) ? "dark" : "light";
    }

    if (nativeTheme.themeSource === "system") {
      lastSystemDark = nativeTheme.shouldUseDarkColors;
      return lastSystemDark ? "dark" : "light";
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
      const dark = WINDOWS_APPS_USE_LIGHT_THEME_RE.test(output);
      lastSystemDark = dark;
      return dark ? "dark" : "light";
    }
  } catch {
    // Fall back to the last observed system appearance or nativeTheme.
  }

  return (lastSystemDark ?? nativeTheme.shouldUseDarkColors) ? "dark" : "light";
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
  noteSystemAppearance();
  nativeTheme.themeSource = normalizeThemePreference(preference);
  noteSystemAppearance();
  syncWindowBackgrounds(nativeTheme.shouldUseDarkColors);
}

/**
 * Subscribe to OS theme updates via `nativeTheme.on("updated", ...)` and, on
 * macOS, `systemPreferences.subscribeNotification("AppleInterfaceThemeChangedNotification", ...)`
 * so callers still observe OS appearance changes while `themeSource` is forced.
 * Returns an unsubscribe function.
 */
export function followOsThemeChanges(
  onChanged?: (dark: boolean) => void,
): () => void {
  noteSystemAppearance();
  let lastOsDark: boolean | null =
    nativeTheme.themeSource === "system"
      ? nativeTheme.shouldUseDarkColors
      : process.platform === "darwin"
        ? systemAppearance() === "dark"
        : null;

  const nativeListener = (): void => {
    const dark = nativeTheme.shouldUseDarkColors;
    const following = nativeTheme.themeSource === "system";
    if (following) {
      lastSystemDark = dark;
    }
    syncWindowBackgrounds(dark);
    if (following && dark === lastOsDark) return;
    if (following) lastOsDark = dark;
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
        const osDark = systemAppearance() === "dark";
        lastSystemDark = osDark;
        if (osDark === lastOsDark) return;
        lastOsDark = osDark;
        if (nativeTheme.themeSource === "system") {
          syncWindowBackgrounds(nativeTheme.shouldUseDarkColors);
        }
        onChanged?.(osDark);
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
