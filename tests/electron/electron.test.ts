import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockExecFileSync,
  mockDisplays,
  mockWindows,
  mockFocusedWindow,
  mockClearPersistedState,
  mockShowMessageBox,
  mockNativeThemeListeners,
  mockNativeTheme,
  mockSystemPreferencesListeners,
  mockSystemPreferences,
  mockPowerSaveBlocker,
  mockShell,
} = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const macListeners = new Map<number, () => void>();
  let nextMacId = 1;
  return {
    mockExecFileSync: vi.fn(),
    mockDisplays: { value: [{ workArea: { x: 0, y: 0, width: 1440, height: 900 } }] },
    mockWindows: { value: [] as Array<Record<string, unknown>> },
    mockFocusedWindow: { value: null as Record<string, unknown> | null },
    mockClearPersistedState: vi.fn(),
    mockShowMessageBox: vi.fn(),
    mockNativeThemeListeners: listeners,
    mockNativeTheme: {
      themeSource: "system" as "system" | "light" | "dark",
      shouldUseDarkColors: false,
      on: vi.fn((event: string, cb: () => void) => {
        if (event === "updated") listeners.add(cb);
      }),
      off: vi.fn((event: string, cb: () => void) => {
        if (event === "updated") listeners.delete(cb);
      }),
    },
    mockSystemPreferencesListeners: macListeners,
    mockSystemPreferences: {
      getUserDefault: vi.fn(() => ""),
      subscribeNotification: vi.fn((_event: string, cb: () => void) => {
        const id = nextMacId++;
        macListeners.set(id, cb);
        return id;
      }),
      unsubscribeNotification: vi.fn((id: number) => {
        macListeners.delete(id);
      }),
    },
    mockPowerSaveBlocker: {
      start: vi.fn(() => 7),
      stop: vi.fn(),
    },
    mockShell: {
      openExternal: vi.fn(async () => {}),
      showItemInFolder: vi.fn(),
      openPath: vi.fn(async () => ""),
    },
  };
});

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    execFileSync: mockExecFileSync,
  };
});

vi.mock("electron", () => ({
  BrowserWindow: {
    getAllWindows: () => mockWindows.value,
    getFocusedWindow: () => mockFocusedWindow.value,
    clearPersistedState: mockClearPersistedState,
  },
  screen: {
    getAllDisplays: () => mockDisplays.value,
  },
  dialog: {
    showMessageBox: mockShowMessageBox,
  },
  nativeTheme: mockNativeTheme,
  systemPreferences: mockSystemPreferences,
  powerSaveBlocker: mockPowerSaveBlocker,
  shell: mockShell,
}));

import {
  DARK_WINDOW_BACKGROUND,
  LIGHT_WINDOW_BACKGROUND,
  WorkPowerBlocker,
  acquireSingleInstance,
  applyThemePreference,
  buildApplicationMenuTemplate,
  buildTextContextMenuTemplate,
  cancelOpenMessageDialogs,
  configureFrameworkStorage,
  createWindowWithUsablePersistedBounds,
  followOsThemeChanges,
  isAllowedExternalUrl,
  messageDialogOwner,
  openExternalUrl,
  openLogsFolder,
  revealWindow,
  showMessageDialog,
  systemAppearance,
  windowBackground,
} from "../../src/electron/index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "appkit-electron-"));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  mockDisplays.value = [{ workArea: { x: 0, y: 0, width: 1440, height: 900 } }];
  mockWindows.value = [];
  mockFocusedWindow.value = null;
  mockClearPersistedState.mockReset();
  mockShowMessageBox.mockReset();
  mockNativeThemeListeners.clear();
  mockNativeTheme.themeSource = "system";
  mockNativeTheme.shouldUseDarkColors = false;
  mockSystemPreferencesListeners.clear();
  mockSystemPreferences.getUserDefault.mockReset();
  mockSystemPreferences.getUserDefault.mockReturnValue("");
  mockSystemPreferences.subscribeNotification.mockClear();
  mockSystemPreferences.unsubscribeNotification.mockClear();
  mockExecFileSync.mockReset();
  mockPowerSaveBlocker.start.mockClear();
  mockPowerSaveBlocker.stop.mockClear();
  mockShell.openExternal.mockReset();
  mockShell.showItemInFolder.mockReset();
  mockShell.openPath.mockReset();
  mockShell.openPath.mockResolvedValue("");
});

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("electron/window-state-recovery", () => {
  it("recreates off-screen persisted windows and keeps visible ones", () => {
    const offscreenWin = {
      getNormalBounds: () => ({ x: 5000, y: 5000, width: 800, height: 600 }),
      destroy: vi.fn(),
    };
    const freshWin = {
      getNormalBounds: () => ({ x: 100, y: 100, width: 800, height: 600 }),
      destroy: vi.fn(),
    };
    const create = vi
      .fn()
      .mockReturnValueOnce(offscreenWin)
      .mockReturnValueOnce(freshWin);

    const result = createWindowWithUsablePersistedBounds("main", create as never);
    expect(result).toBe(freshWin);
    expect(offscreenWin.destroy).toHaveBeenCalledTimes(1);
    expect(mockClearPersistedState).toHaveBeenCalledWith("main");
  });
});

describe("electron/message-dialog", () => {
  it("selects visible unminimized owners and aborts open dialogs via cancelOpenMessageDialogs", async () => {
    const hiddenWin = {
      isDestroyed: () => false,
      isVisible: () => false,
      isMinimized: () => false,
    };
    const visibleWin = {
      isDestroyed: () => false,
      isVisible: () => true,
      isMinimized: () => false,
    };
    expect(
      messageDialogOwner(hiddenWin as never, null, [hiddenWin as never, visibleWin as never]),
    ).toBe(visibleWin);

    mockFocusedWindow.value = visibleWin;
    let capturedSignal: AbortSignal | undefined;
    mockShowMessageBox.mockImplementationOnce(
      (_owner: unknown, opts: { signal?: AbortSignal; noLink?: boolean }) => {
        expect(opts.noLink).toBe(true);
        capturedSignal = opts.signal;
        return new Promise(() => {});
      },
    );

    const pending = showMessageDialog({
      title: "Confirm",
      message: "Proceed?",
      buttons: ["Yes", "Cancel"],
      defaultId: 0,
      cancelId: 1,
    });

    cancelOpenMessageDialogs();
    expect(capturedSignal?.aborted).toBe(true);
    expect(await pending).toBe(1);

    // When cancelId is omitted, do not pass cancelId to Electron and resolve to -1 on abort (never defaultId 0!).
    mockShowMessageBox.mockImplementationOnce(
      (_owner: unknown, opts: { cancelId?: number }) => {
        expect("cancelId" in opts).toBe(false);
        return new Promise(() => {});
      },
    );
    const pendingNoCancel = showMessageDialog({
      title: "Delete?",
      message: "Delete item?",
      buttons: ["Delete", "Cancel"],
      defaultId: 0,
    });
    cancelOpenMessageDialogs();
    expect(await pendingNoCancel).toBe(-1);

    // Caller-supplied AbortSignal aborts dialog cleanly (both live and pre-aborted)
    const callerAbort = new AbortController();
    mockShowMessageBox.mockImplementationOnce(() => new Promise(() => {}));
    const pendingWithSignal = showMessageDialog({
      title: "Wait",
      message: "Still open",
      buttons: ["OK", "Cancel"],
      cancelId: 1,
      signal: callerAbort.signal,
    });
    callerAbort.abort();
    expect(await pendingWithSignal).toBe(1);

    const preAborted = new AbortController();
    preAborted.abort();
    const callsBefore = mockShowMessageBox.mock.calls.length;
    expect(
      await showMessageDialog({
        title: "Skipped",
        message: "Already aborted",
        signal: preAborted.signal,
      }),
    ).toBe(-1);
    expect(mockShowMessageBox.mock.calls.length).toBe(callsBefore);
  });
});

describe("electron/menu", () => {
  it("builds localized macOS and non-macOS templates keeping About/Settings macOS-only and restoring Window Zoom", () => {
    const onAbout = vi.fn();
    const onSettings = vi.fn();

    const mac = buildApplicationMenuTemplate({
      platform: "darwin",
      labels: { appName: "Demo", about: "About Demo", settings: "Settings…" },
      onAbout,
      onSettings,
      modalOpen: true,
      includeDevViewItems: true,
    });
    expect(mac[0]?.role).toBe("appMenu");
    const appSub = mac[0]?.submenu as Array<{ id?: string; enabled?: boolean; accelerator?: string }>;
    expect(appSub.find((i) => i.id === "app-about")?.enabled).toBe(false);
    expect(appSub.find((i) => i.id === "app-settings")?.enabled).toBe(false);
    expect(appSub.find((i) => i.id === "app-settings")?.accelerator).toBe("Command+,");

    const macDefault = buildApplicationMenuTemplate({
      platform: "darwin",
      labels: { appName: "Demo" },
      onSettings,
    });
    const defaultAppSub = macDefault[0]?.submenu as Array<{ id?: string; label?: string }>;
    expect(defaultAppSub.find((i) => i.id === "app-settings")?.label).toBe("Settings");

    const win = buildApplicationMenuTemplate({
      platform: "win32",
      labels: { appName: "Demo", about: "About Demo", settings: "Settings…" },
      onAbout,
      onSettings,
    });
    expect(win.some((m) => m.role === "appMenu")).toBe(false);
    // Non-macOS must NOT inject File > Settings (Ctrl+,) or Help > About.
    const winFile = win.find((m) => m.role === "fileMenu");
    const winFileSub = winFile?.submenu as Array<{ id?: string; role?: string; accelerator?: string }>;
    expect(winFileSub.some((i) => i.id === "app-settings" || i.accelerator === "Ctrl+,")).toBe(
      false,
    );
    expect(winFileSub.map((i) => i.role)).toEqual(["quit"]);
    expect(win.some((m) => m.role === "help")).toBe(false);

    // Non-macOS Window menu restores standard minimize, zoom, close roles.
    const winWindow = win.find((m) => m.role === "windowMenu");
    const winWindowSub = winWindow?.submenu as Array<{ role?: string }>;
    expect(winWindowSub.map((i) => i.role)).toEqual(["minimize", "zoom", "close"]);

    // Explicit includeHelpMenu produces an empty Help menu without injecting About.
    const linuxWithHelp = buildApplicationMenuTemplate({
      platform: "linux",
      labels: { appName: "Demo", about: "About Demo", help: "Help" },
      onAbout,
      includeHelpMenu: true,
    });
    const linuxHelp = linuxWithHelp.find((m) => m.role === "help");
    expect(linuxHelp?.submenu).toEqual([]);
  });

  it("builds localized text context menus for editable fields, selections, and spellcheck", () => {
    const labels = {
      undo: "元に戻す",
      redo: "やり直す",
      cut: "切り取り",
      copy: "コピー",
      paste: "貼り付け",
      selectAll: "すべて選択",
      noSuggestions: "候補なし",
    };
    const editFlags = {
      canUndo: false,
      canRedo: false,
      canCut: true,
      canCopy: true,
      canPaste: true,
      canSelectAll: true,
    };
    const replaceMisspelling = vi.fn();

    // Non-editable without non-whitespace selection returns empty template.
    expect(
      buildTextContextMenuTemplate({
        params: {
          isEditable: false,
          selectionText: "",
          misspelledWord: "",
          dictionarySuggestions: [],
          editFlags,
        },
        labels,
        replaceMisspelling,
      }),
    ).toEqual([]);
    expect(
      buildTextContextMenuTemplate({
        params: {
          isEditable: false,
          selectionText: "   \n\t ",
          misspelledWord: "",
          dictionarySuggestions: [],
          editFlags,
        },
        labels,
        replaceMisspelling,
      }),
    ).toEqual([]);

    // Non-editable with selection returns Copy honoring canCopy.
    expect(
      buildTextContextMenuTemplate({
        params: {
          isEditable: false,
          selectionText: "hello",
          misspelledWord: "",
          dictionarySuggestions: [],
          editFlags: { ...editFlags, canCopy: true },
        },
        labels,
        replaceMisspelling,
      }),
    ).toEqual([{ role: "copy", label: "コピー", enabled: true }]);

    // Editable with disabled undo/redo keeps them by default.
    const defaultEditable = buildTextContextMenuTemplate({
      params: {
        isEditable: true,
        selectionText: "",
        misspelledWord: "",
        dictionarySuggestions: [],
        editFlags,
      },
      labels,
      replaceMisspelling,
    });
    expect(defaultEditable).toEqual([
      { role: "undo", label: "元に戻す", enabled: false },
      { role: "redo", label: "やり直す", enabled: false },
      { type: "separator" },
      { role: "cut", label: "切り取り", enabled: true },
      { role: "copy", label: "コピー", enabled: true },
      { role: "paste", label: "貼り付け", enabled: true },
      { type: "separator" },
      { role: "selectAll", label: "すべて選択", enabled: true },
    ]);

    // hideDisabledUndoRedo omits undo, redo, and their separator only when both are disabled.
    const hiddenUndoRedo = buildTextContextMenuTemplate({
      params: {
        isEditable: true,
        selectionText: "",
        misspelledWord: "",
        dictionarySuggestions: [],
        editFlags,
      },
      labels,
      replaceMisspelling,
      hideDisabledUndoRedo: true,
    });
    expect(hiddenUndoRedo.map((item) => item.role ?? item.type)).toEqual([
      "cut",
      "copy",
      "paste",
      "separator",
      "selectAll",
    ]);

    const partialUndo = buildTextContextMenuTemplate({
      params: {
        isEditable: true,
        selectionText: "",
        misspelledWord: "",
        dictionarySuggestions: [],
        editFlags: { ...editFlags, canUndo: true },
      },
      labels,
      replaceMisspelling,
      hideDisabledUndoRedo: true,
    });
    expect(partialUndo.map((item) => item.role ?? item.type)).toEqual([
      "undo",
      "redo",
      "separator",
      "cut",
      "copy",
      "paste",
      "separator",
      "selectAll",
    ]);
    expect(partialUndo[0]?.enabled).toBe(true);
    expect(partialUndo[1]?.enabled).toBe(false);

    // Spellcheck suggestions invoke replaceMisspelling; empty suggestions show disabled fallback.
    const withSuggestions = buildTextContextMenuTemplate({
      params: {
        isEditable: true,
        selectionText: "teh",
        misspelledWord: "teh",
        dictionarySuggestions: ["the", "ten"],
        editFlags,
      },
      labels,
      replaceMisspelling,
      hideDisabledUndoRedo: true,
    });
    expect(withSuggestions[0]?.label).toBe("the");
    expect(withSuggestions[1]?.label).toBe("ten");
    expect(withSuggestions[2]).toEqual({ type: "separator" });
    withSuggestions[1]?.click?.(undefined as never, undefined as never, undefined as never);
    expect(replaceMisspelling).toHaveBeenCalledWith("ten");

    const withoutSuggestions = buildTextContextMenuTemplate({
      params: {
        isEditable: true,
        selectionText: "xyzzy",
        misspelledWord: "xyzzy",
        dictionarySuggestions: [],
        editFlags,
      },
      labels: {},
      replaceMisspelling,
      hideDisabledUndoRedo: true,
    });
    expect(withoutSuggestions[0]).toEqual({ label: "No suggestions", enabled: false });
    expect(withoutSuggestions[1]).toEqual({ type: "separator" });
    expect("label" in withoutSuggestions[2]!).toBe(false);
    expect(withoutSuggestions[2]?.role).toBe("cut");
  });
});

describe("electron/theme", () => {
  it("normalizes preferences, syncs window backgrounds, and follows OS updates", () => {
    expect(windowBackground(false)).toBe(LIGHT_WINDOW_BACKGROUND);
    expect(windowBackground(true)).toBe(DARK_WINDOW_BACKGROUND);

    const win = { isDestroyed: () => false, setBackgroundColor: vi.fn() };
    mockWindows.value = [win];

    mockNativeTheme.shouldUseDarkColors = true;
    applyThemePreference("dark");
    expect(mockNativeTheme.themeSource).toBe("dark");
    expect(win.setBackgroundColor).toHaveBeenCalledWith(DARK_WINDOW_BACKGROUND);

    applyThemePreference("bogus" as never);
    expect(mockNativeTheme.themeSource).toBe("system");

    const onChanged = vi.fn();
    const unsub = followOsThemeChanges(onChanged);
    mockNativeTheme.shouldUseDarkColors = false;
    for (const cb of mockNativeThemeListeners) cb();
    expect(onChanged).toHaveBeenCalledWith(false);
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith(LIGHT_WINDOW_BACKGROUND);

    unsub();
  });

  it("reports real OS appearance under forced theme and preserves effective-theme callbacks", () => {
    const originalPlatform = process.platform;
    const setPlatform = (platform: NodeJS.Platform): void => {
      Object.defineProperty(process, "platform", { value: platform, configurable: true });
    };

    try {
      // macOS reads AppleInterfaceStyle even when themeSource is forced to light
      setPlatform("darwin");
      mockNativeTheme.themeSource = "light";
      mockNativeTheme.shouldUseDarkColors = false;
      mockSystemPreferences.getUserDefault.mockReturnValue("Dark");
      expect(systemAppearance()).toBe("dark");

      mockSystemPreferences.getUserDefault.mockReturnValue("");
      expect(systemAppearance()).toBe("light");

      // Forced theme + macOS AppleInterfaceThemeChangedNotification notifies with effective theme
      const win = { isDestroyed: () => false, setBackgroundColor: vi.fn() };
      mockWindows.value = [win];
      const onChanged = vi.fn();
      const unsubForced = followOsThemeChanges(onChanged);
      expect(mockSystemPreferences.subscribeNotification).toHaveBeenCalledWith(
        "AppleInterfaceThemeChangedNotification",
        expect.any(Function),
      );
      mockSystemPreferences.getUserDefault.mockReturnValue("Dark");
      for (const cb of mockSystemPreferencesListeners.values()) cb();
      expect(onChanged).toHaveBeenCalledTimes(1);
      // Effective app theme is still light; callers wanting OS appearance call systemAppearance().
      expect(onChanged).toHaveBeenCalledWith(false);
      expect(systemAppearance()).toBe("dark");
      expect(win.setBackgroundColor).not.toHaveBeenCalled();
      unsubForced();
      expect(mockSystemPreferences.unsubscribeNotification).toHaveBeenCalledTimes(1);
      expect(mockSystemPreferencesListeners.size).toBe(0);

      // system -> forced -> system round-trip never suppresses returning to system
      mockNativeTheme.themeSource = "system";
      mockNativeTheme.shouldUseDarkColors = true;
      mockSystemPreferences.getUserDefault.mockReturnValue("Dark");
      const onRoundTrip = vi.fn();
      const unsubRoundTrip = followOsThemeChanges(onRoundTrip);

      // Forced light
      mockNativeTheme.themeSource = "light";
      mockNativeTheme.shouldUseDarkColors = false;
      for (const cb of mockNativeThemeListeners) cb();
      expect(onRoundTrip).toHaveBeenLastCalledWith(false);

      // Back to system (dark)
      mockNativeTheme.themeSource = "system";
      mockNativeTheme.shouldUseDarkColors = true;
      for (const cb of mockNativeThemeListeners) cb();
      expect(onRoundTrip).toHaveBeenLastCalledWith(true);
      expect(onRoundTrip).toHaveBeenCalledTimes(2);

      // While following system, macOS notification does not duplicate nativeTheme.on("updated")
      for (const cb of mockSystemPreferencesListeners.values()) cb();
      expect(onRoundTrip).toHaveBeenCalledTimes(2);
      unsubRoundTrip();

      // Windows queries AppsUseLightTheme under forced theme and falls back on error
      setPlatform("win32");
      mockNativeTheme.themeSource = "light";
      mockNativeTheme.shouldUseDarkColors = false;
      mockExecFileSync.mockReturnValueOnce("    AppsUseLightTheme    REG_DWORD    0x0\r\n");
      expect(systemAppearance()).toBe("dark");
      expect(mockExecFileSync).toHaveBeenCalledWith(
        "reg",
        [
          "query",
          "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
          "/v",
          "AppsUseLightTheme",
        ],
        { encoding: "utf8", timeout: 2000, windowsHide: true },
      );

      mockExecFileSync.mockReturnValueOnce("    AppsUseLightTheme    REG_DWORD    0x00000000\r\n");
      expect(systemAppearance()).toBe("dark");

      mockExecFileSync.mockReturnValueOnce("    AppsUseLightTheme    REG_DWORD    0x1\r\n");
      expect(systemAppearance()).toBe("light");

      // reg query error falls back safely without throwing
      mockExecFileSync.mockImplementationOnce(() => {
        throw new Error("reg missing");
      });
      expect(systemAppearance()).toBe("light");
    } finally {
      setPlatform(originalPlatform);
    }
  });
});

describe("electron/startup", () => {
  it("configures framework storage, reveals windows, and handles single-instance locks", async () => {
    const root = await makeTempDir();
    const setPath = vi.fn();
    const setAppLogsPath = vi.fn();

    const result = configureFrameworkStorage({ setPath, setAppLogsPath }, root, {
      configureCrashDumps: true,
      configureAppLogs: true,
    });
    expect(setPath).toHaveBeenCalledWith("userData", join(root, "electron"));
    expect(setPath).toHaveBeenCalledWith("sessionData", join(root, "electron", "session"));
    expect(setPath).toHaveBeenCalledWith("crashDumps", join(root, "electron", "crashes"));
    expect(setAppLogsPath).toHaveBeenCalledWith(join(root, "electron", "logs"));
    expect((await stat(result.sessionData)).isDirectory()).toBe(true);

    const win = {
      isMinimized: () => true,
      restore: vi.fn(),
      isVisible: () => false,
      show: vi.fn(),
      focus: vi.fn(),
    };
    revealWindow(win);
    expect(win.restore).toHaveBeenCalledTimes(1);
    expect(win.show).toHaveBeenCalledTimes(1);
    expect(win.focus).toHaveBeenCalledTimes(1);

    let secondListener: ((e: unknown, argv: string[], cwd: string) => void) | undefined;
    const onSecond = vi.fn();
    const acquired = acquireSingleInstance(
      {
        requestSingleInstanceLock: () => true,
        on: (_event, cb) => {
          secondListener = cb;
        },
      },
      onSecond,
    );
    expect(acquired).toBe(true);
    secondListener?.({}, ["--open"], "/tmp");
    expect(onSecond).toHaveBeenCalledWith(["--open"], "/tmp");

    expect(
      acquireSingleInstance(
        { requestSingleInstanceLock: () => false, on: vi.fn() },
        vi.fn(),
      ),
    ).toBe(false);
  });
});

describe("electron/power-blocker", () => {
  it("refcounts leases, respects AbortSignal, setEnabled, stop, and resume", () => {
    const backend = { start: vi.fn(() => 42), stop: vi.fn() };
    const blocker = new WorkPowerBlocker(backend);

    const abort = new AbortController();
    const release1 = blocker.acquire();
    const release2 = blocker.acquire(abort.signal);
    expect(blocker.leaseCount).toBe(2);
    expect(blocker.isActive).toBe(true);
    expect(backend.start).toHaveBeenCalledTimes(1);

    abort.abort();
    expect(blocker.leaseCount).toBe(1);
    expect(blocker.isActive).toBe(true);

    blocker.stop();
    expect(blocker.isActive).toBe(false);
    expect(backend.stop).toHaveBeenCalledWith(42);

    blocker.resume();
    expect(blocker.isActive).toBe(true);
    expect(backend.start).toHaveBeenCalledTimes(2);

    blocker.setEnabled(false);
    expect(blocker.isActive).toBe(false);

    release1();
    release2(); // idempotent
    expect(blocker.leaseCount).toBe(0);

    // Leases acquired while stopped still activate when resumed.
    blocker.setEnabled(true);
    blocker.stop();
    const releaseWhileStopped = blocker.acquire();
    expect(blocker.leaseCount).toBe(1);
    expect(blocker.isActive).toBe(false);
    blocker.resume();
    expect(blocker.isActive).toBe(true);
    releaseWhileStopped();
    expect(blocker.isActive).toBe(false);
  });
});

describe("electron/shell", () => {
  it("validates external URLs and opens log file or falls back to logs folder", async () => {
    expect(isAllowedExternalUrl("https://github.com/nao7sep")).toBe(true);
    expect(isAllowedExternalUrl("mailto:yoshinao@inoguchi.com")).toBe(true);
    expect(isAllowedExternalUrl("file:///etc/passwd")).toBe(false);
    expect(isAllowedExternalUrl("javascript:alert(1)")).toBe(false);

    await openExternalUrl("https://example.com");
    expect(mockShell.openExternal).toHaveBeenCalledWith("https://example.com");
    await expect(openExternalUrl("file:///etc/passwd")).rejects.toThrow(/not allowed/i);

    const dir = await makeTempDir();
    const logsDir = join(dir, "logs");
    await openLogsFolder({ logFilePath: null, logsDir });
    expect(mockShell.openPath).toHaveBeenCalledWith(logsDir);

    const logFile = join(logsDir, "session.jsonl");
    await writeFile(logFile, "{}\n", "utf8");
    await openLogsFolder({ logFilePath: logFile, logsDir });
    expect(mockShell.showItemInFolder).toHaveBeenCalledWith(logFile);

    mockShell.openPath.mockResolvedValueOnce("No file manager");
    await expect(openLogsFolder({ logFilePath: null, logsDir })).rejects.toThrow(
      "No file manager",
    );
  });
});
