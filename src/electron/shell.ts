import { lstat, mkdir } from "node:fs/promises";
import { shell } from "electron";

export const ALLOWED_EXTERNAL_PROTOCOLS: ReadonlySet<string> = new Set([
  "https:",
  "http:",
  "mailto:",
]);

/**
 * Check whether `rawUrl` parses as a valid URL with an allowed external
 * protocol (`https:`, `http:`, or `mailto:` by default).
 */
export function isAllowedExternalUrl(
  rawUrl: string,
  allowedProtocols: ReadonlySet<string> = ALLOWED_EXTERNAL_PROTOCOLS,
): boolean {
  try {
    return allowedProtocols.has(new URL(rawUrl).protocol);
  } catch {
    return false;
  }
}

/**
 * Open an external URL in the OS handler after validating its protocol.
 */
export async function openExternalUrl(
  rawUrl: string,
  allowedProtocols: ReadonlySet<string> = ALLOWED_EXTERNAL_PROTOCOLS,
): Promise<void> {
  if (!isAllowedExternalUrl(rawUrl, allowedProtocols)) {
    throw new Error(`External URL is not allowed: "${rawUrl}".`);
  }
  await shell.openExternal(rawUrl);
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await lstat(targetPath);
    return true;
  } catch {
    return false;
  }
}

export interface OpenLogsFolderOptions {
  /** Active session log file path if one has been created. */
  readonly logFilePath?: string | null;
  /** Directory containing session logs. */
  readonly logsDir: string;
}

/**
 * Reveal the current session's log file via `shell.showItemInFolder` when it
 * exists; otherwise ensure `logsDir` exists (`0o700`) and open it with
 * `shell.openPath`, throwing if the OS reports an error message.
 */
export async function openLogsFolder(
  options: OpenLogsFolderOptions,
): Promise<void> {
  const { logFilePath, logsDir } = options;
  if (!logsDir) {
    throw new Error("Logs folder is unavailable.");
  }

  if (logFilePath && (await pathExists(logFilePath))) {
    shell.showItemInFolder(logFilePath);
    return;
  }

  await mkdir(logsDir, { recursive: true, mode: 0o700 });
  const failure = await shell.openPath(logsDir);
  if (failure.length > 0) {
    throw new Error(failure);
  }
}
