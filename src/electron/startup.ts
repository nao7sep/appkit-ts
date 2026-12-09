import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { BrowserWindow } from "electron";
import { ensureStorageRootSync } from "../node/storage-root.js";

export interface ElectronPathHost {
  setPath(
    name: "userData" | "sessionData" | "crashDumps",
    directory: string,
  ): void;
  setAppLogsPath?(directory?: string): void;
}

export interface ConfigureFrameworkStorageOptions {
  /** Subdirectory inside `storageRoot` for Electron profile files. Default: `"electron"`. */
  readonly profileDirName?: string;
  /** Also configure `crashDumps` inside the Electron profile directory. Default: false. */
  readonly configureCrashDumps?: boolean;
  /** Also configure `app.setAppLogsPath` inside the Electron profile directory. Default: false. */
  readonly configureAppLogs?: boolean;
}

export interface FrameworkStorageResult {
  readonly userData: string;
  readonly sessionData: string;
  readonly crashDumps?: string;
  readonly logs?: string;
  readonly permissionWarning: string | null;
}

/**
 * Ensure `storageRoot` exists with `0o700` POSIX permissions, create
 * `<storageRoot>/electron/session` (and optional crash/log directories), and
 * point Electron's `userData` and `sessionData` paths there before `app.whenReady()`.
 */
export function configureFrameworkStorage(
  appHost: ElectronPathHost,
  storageRoot: string,
  options: ConfigureFrameworkStorageOptions = {},
): FrameworkStorageResult {
  const {
    profileDirName = "electron",
    configureCrashDumps = false,
    configureAppLogs = false,
  } = options;

  const { permissionWarning } = ensureStorageRootSync(storageRoot);
  const userData = join(storageRoot, profileDirName);
  const sessionData = join(userData, "session");
  mkdirSync(sessionData, { recursive: true, mode: 0o700 });

  appHost.setPath("userData", userData);
  appHost.setPath("sessionData", sessionData);

  let crashDumps: string | undefined;
  if (configureCrashDumps) {
    crashDumps = join(userData, "crashes");
    mkdirSync(crashDumps, { recursive: true, mode: 0o700 });
    appHost.setPath("crashDumps", crashDumps);
  }

  let logs: string | undefined;
  if (configureAppLogs && typeof appHost.setAppLogsPath === "function") {
    logs = join(userData, "logs");
    mkdirSync(logs, { recursive: true, mode: 0o700 });
    appHost.setAppLogsPath(logs);
  }

  return {
    userData,
    sessionData,
    ...(crashDumps !== undefined ? { crashDumps } : {}),
    ...(logs !== undefined ? { logs } : {}),
    permissionWarning,
  };
}

export type RevealableWindow = Pick<
  BrowserWindow,
  "isMinimized" | "restore" | "isVisible" | "show" | "focus"
>;

/**
 * Restore, unhide, and focus an existing window (e.g. from `second-instance` or
 * `activate`).
 */
export function revealWindow(window: RevealableWindow): void {
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  window.focus();
}

export interface SingleInstanceHost {
  requestSingleInstanceLock(): boolean;
  on(
    event: "second-instance",
    listener: (
      event: unknown,
      argv: string[],
      workingDirectory: string,
    ) => void,
  ): unknown;
}

/**
 * Acquire Electron's single-instance lock and wire `second-instance` when
 * acquired. Returns `true` if this process owns the lock, or `false` if another
 * instance is already running (caller should exit promptly via `app.exit(0)`).
 */
export function acquireSingleInstance(
  appHost: SingleInstanceHost,
  onSecondInstance: (argv: string[], workingDirectory: string) => void,
): boolean {
  const ownsLock = appHost.requestSingleInstanceLock();
  if (!ownsLock) return false;

  appHost.on("second-instance", (_event, argv, workingDirectory) => {
    onSecondInstance(argv, workingDirectory);
  });
  return true;
}
