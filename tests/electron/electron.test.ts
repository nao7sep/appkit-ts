import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockDisplays,
  mockWindows,
  mockFocusedWindow,
  mockClearPersistedState,
  mockShowMessageBox,
  mockNativeThemeListeners,
  mockNativeTheme,
  mockPowerSaveBlocker,
  mockShell,
} = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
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
  powerSaveBlocker: mockPowerSaveBlocker,
  shell: mockShell,
}));

import {
  DARK_WINDOW_BACKGROUND,
  LIGHT_WINDOW_BACKGROUND,
  MINIMUM_VISIBLE_EDGE,
  WorkPowerBlocker,
  acquireSingleInstance,
  applyThemePreference,
  buildApplicationMenuTemplate,
  cancelOpenMessageDialogs,
  configureFrameworkStorage,
  createWindowWithUsablePersistedBounds,
  followOsThemeChanges,
  hasUsableWindowBounds,
  isAllowedExternalUrl,
  messageDialogOwner,
  normalizeThemePreference,
  openExternalUrl,
  openLogsFolder,
  revealWindow,
  showMessageDialog,
  syncWindowBackgrounds,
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
  it("validates usable bounds and recreates off-screen persisted windows", () => {
    expect(MINIMUM_VISIBLE_EDGE).toBe(128);
    const areas = [{ x: 0, y: 0, width: 1440, height: 900 }];
    expect(hasUsableWindowBounds({ x: 100, y: 100, width: 800, height: 600 }, areas)).toBe(true);
    expect(hasUsableWindowBounds({ x: 1400, y: 100, width: 800, height: 600 }, areas)).toBe(false);
    expect(hasUsableWindowBounds({ x: 0, y: 0, width: 0, height: 600 }, areas)).toBe(false);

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
});

describe("electron/theme", () => {
  it("normalizes preferences, syncs window backgrounds, and follows OS updates", () => {
    expect(normalizeThemePreference("dark")).toBe("dark");
    expect(normalizeThemePreference("bogus")).toBe("system");
    expect(windowBackground(false)).toBe(LIGHT_WINDOW_BACKGROUND);
    expect(windowBackground(true)).toBe(DARK_WINDOW_BACKGROUND);

    const win = { isDestroyed: () => false, setBackgroundColor: vi.fn() };
    mockWindows.value = [win];

    mockNativeTheme.shouldUseDarkColors = true;
    applyThemePreference("dark");
    expect(mockNativeTheme.themeSource).toBe("dark");
    expect(win.setBackgroundColor).toHaveBeenCalledWith(DARK_WINDOW_BACKGROUND);

    const onChanged = vi.fn();
    const unsub = followOsThemeChanges(onChanged);
    mockNativeTheme.shouldUseDarkColors = false;
    for (const cb of mockNativeThemeListeners) cb();
    expect(onChanged).toHaveBeenCalledWith(false);
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith(LIGHT_WINDOW_BACKGROUND);

    unsub();
    syncWindowBackgrounds(true);
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith(DARK_WINDOW_BACKGROUND);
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

    await openExternalUrl("https://inoguchi.com");
    expect(mockShell.openExternal).toHaveBeenCalledWith("https://inoguchi.com");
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
