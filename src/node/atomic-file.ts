import { randomInt } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  chmodSync,
  closeSync,
  fchmodSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  chmod,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const TEMP_TOKEN_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

export const ATOMIC_TEMP_TOKEN_LENGTH = 16;

const IGNORED_FSYNC_CODES = new Set([
  "EINVAL",
  "ENOTSUP",
  "EOPNOTSUPP",
  "ENOSYS",
]);

const WINDOWS_TRANSIENT_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const WINDOWS_RENAME_MAX_ATTEMPTS = 5;
const WINDOWS_RENAME_BASE_DELAY_MS = 20;

export interface AtomicWriteOptions {
  /** Explicit POSIX file mode (e.g. `0o600`). Preserves existing mode when omitted. */
  readonly mode?: number;
  /** Skip reading existing bytes when caller already knows content changed. Default: false. */
  readonly knownChanged?: boolean;
  /** Ensure parent directories exist before writing. Default: true. */
  readonly mkdir?: boolean;
}

function toBuffer(data: string | Uint8Array): Buffer {
  return typeof data === "string"
    ? Buffer.from(data, "utf8")
    : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

function randomTempToken(): string {
  let token = "";
  for (let i = 0; i < ATOMIC_TEMP_TOKEN_LENGTH; i += 1) {
    token += TEMP_TOKEN_ALPHABET[randomInt(TEMP_TOKEN_ALPHABET.length)];
  }
  return token;
}

function isLowerAlnumToken(value: string): boolean {
  if (value.length !== ATOMIC_TEMP_TOKEN_LENGTH) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    const isDigit = code >= 48 && code <= 57;
    const isLower = code >= 97 && code <= 122;
    if (!isDigit && !isLower) return false;
  }
  return true;
}

/**
 * Build a sibling temporary path preserving the target's full filename and ending
 * in `.tmp`: `<fileName>.<16-char lowercase [a-z0-9]>.tmp`.
 */
export function tempPathFor(filePath: string): string {
  const dir = dirname(filePath);
  const name = basename(filePath);
  return join(dir, `${name}.${randomTempToken()}.tmp`);
}

/**
 * Return `true` when `fileName` matches the sibling temp naming shape
 * (`<targetFileName>.<16-char lowercase [a-z0-9]>.tmp`), optionally restricted
 * to a specific `targetFileName` (compared case-insensitively).
 */
export function isTempFileFor(fileName: string, targetFileName?: string): boolean {
  if (!fileName || !fileName.toLowerCase().endsWith(".tmp")) return false;
  const body = fileName.slice(0, -4);
  const suffixLen = ATOMIC_TEMP_TOKEN_LENGTH + 1;
  if (body.length <= suffixLen) return false;

  const dotIndex = body.length - suffixLen;
  if (body[dotIndex] !== ".") return false;

  const token = body.slice(dotIndex + 1);
  if (!isLowerAlnumToken(token)) return false;

  const prefix = body.slice(0, dotIndex);
  if (targetFileName !== undefined) {
    return prefix.toLowerCase() === targetFileName.toLowerCase();
  }
  return prefix.length > 0;
}

export interface TempSweepFailure {
  readonly file: string;
  readonly error: unknown;
}

export interface TempSweepResult {
  readonly removed: readonly string[];
  readonly failed: readonly TempSweepFailure[];
}

/**
 * Best-effort startup sweep removing stranded sibling `.tmp` files in `directory`
 * created by `writeFileAtomic` / `tempPathFor`. When `targetFileNames` is provided,
 * only temp files belonging to those target filenames are removed.
 */
export async function sweepTempFiles(
  directory: string,
  targetFileNames?: readonly string[],
): Promise<TempSweepResult> {
  const removed: string[] = [];
  const failed: TempSweepFailure[] = [];

  if (targetFileNames !== undefined && targetFileNames.length === 0) {
    return { removed, failed };
  }

  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error: unknown) {
    if (isErrnoWithCode(error, "ENOENT")) return { removed, failed };
    failed.push({ file: directory, error });
    return { removed, failed };
  }

  for (const name of names) {
    const matches =
      targetFileNames === undefined
        ? isTempFileFor(name)
        : targetFileNames.some((target) => isTempFileFor(name, target));
    if (!matches) continue;

    const fullPath = join(directory, name);
    try {
      await unlink(fullPath);
      removed.push(fullPath);
    } catch (error: unknown) {
      if (!isErrnoWithCode(error, "ENOENT")) {
        failed.push({ file: fullPath, error });
      }
    }
  }

  return { removed, failed };
}

function isErrnoWithCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as NodeJS.ErrnoException).code === code
  );
}

function isIgnoredFsyncError(error: unknown): boolean {
  const code =
    typeof error === "object" && error !== null
      ? (error as NodeJS.ErrnoException).code
      : undefined;
  return code !== undefined && IGNORED_FSYNC_CODES.has(code);
}

async function flushHandle(handle: FileHandle): Promise<void> {
  try {
    await handle.sync();
  } catch (error: unknown) {
    if (!isIgnoredFsyncError(error)) throw error;
  }
}

function flushFdSync(fd: number): void {
  try {
    fsyncSync(fd);
  } catch (error: unknown) {
    if (!isIgnoredFsyncError(error)) throw error;
  }
}

function isTransientWindowsRenameError(error: unknown, platform = process.platform): boolean {
  if (platform !== "win32") return false;
  const code =
    typeof error === "object" && error !== null
      ? (error as NodeJS.ErrnoException).code
      : undefined;
  return code !== undefined && WINDOWS_TRANSIENT_RENAME_CODES.has(code);
}

/**
 * Rename `fromPath` to `toPath`, retrying transient Windows NTFS lock errors
 * (`EPERM`, `EBUSY`, `EACCES`) caused by antivirus/indexer scans. On POSIX,
 * performs a single `rename()` call.
 */
export async function renameWithRetry(
  fromPath: string,
  toPath: string,
  options?: {
    readonly platform?: NodeJS.Platform;
    readonly renameImpl?: typeof rename;
    readonly signal?: AbortSignal;
  },
): Promise<void> {
  const platform = options?.platform ?? process.platform;
  const doRename = options?.renameImpl ?? rename;
  const signal = options?.signal;
  for (let attempt = 0; ; attempt += 1) {
    signal?.throwIfAborted();
    try {
      await doRename(fromPath, toPath);
      return;
    } catch (error: unknown) {
      if (attempt + 1 >= WINDOWS_RENAME_MAX_ATTEMPTS || !isTransientWindowsRenameError(error, platform)) {
        throw error;
      }
      await delay(WINDOWS_RENAME_BASE_DELAY_MS * 2 ** attempt, undefined, { signal });
    }
  }
}

/**
 * Synchronous counterpart to `renameWithRetry`.
 */
export function renameWithRetrySync(
  fromPath: string,
  toPath: string,
  options?: { readonly platform?: NodeJS.Platform; readonly renameImpl?: typeof renameSync },
): void {
  const platform = options?.platform ?? process.platform;
  const doRename = options?.renameImpl ?? renameSync;
  for (let attempt = 0; ; attempt += 1) {
    try {
      doRename(fromPath, toPath);
      return;
    } catch (error: unknown) {
      if (attempt + 1 >= WINDOWS_RENAME_MAX_ATTEMPTS || !isTransientWindowsRenameError(error, platform)) {
        throw error;
      }
      const waitMs = WINDOWS_RENAME_BASE_DELAY_MS * 2 ** attempt;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
    }
  }
}

function defaultNewFileMode(): number {
  // Zero-argument process.umask() reads without mutating and works in worker_threads.
  return 0o666 & ~process.umask();
}

/**
 * Atomically write `data` to `filePath` via a sibling `wx` `0o600` `.tmp` file,
 * mode preservation, `fsync`, close-before-rename, and temp cleanup on failure.
 * Skips rewriting when the destination already holds identical bytes (still
 * tightening `options.mode` on POSIX if requested).
 *
 * Returns `true` if the file was written, or `false` if skipped unchanged.
 */
export async function writeFileAtomic(
  filePath: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions = {},
): Promise<boolean> {
  const bytes = toBuffer(data);
  const { mode, knownChanged = false, mkdir: createParent = true } = options;

  let existingStat: Awaited<ReturnType<typeof stat>> | null = null;
  try {
    existingStat = await stat(filePath);
  } catch (error: unknown) {
    if (!isErrnoWithCode(error, "ENOENT")) throw error;
  }

  if (
    !knownChanged &&
    existingStat !== null &&
    existingStat.isFile() &&
    existingStat.size === bytes.length
  ) {
    let identical = false;
    try {
      const current = await readFile(filePath);
      identical = current.equals(bytes);
    } catch {
      identical = false;
    }
    if (identical) {
      if (mode !== undefined && process.platform !== "win32" && (existingStat.mode & 0o7777) !== mode) {
        await chmod(filePath, mode);
      }
      return false;
    }
  }

  if (createParent) {
    await mkdir(dirname(filePath), { recursive: true });
  }

  const keptMode =
    mode === undefined && existingStat !== null
      ? existingStat.mode & 0o7777
      : undefined;
  const targetMode = mode ?? keptMode ?? defaultNewFileMode();

  const tempPath = tempPathFor(filePath);
  let handle: FileHandle | null = null;
  let created = false;
  let primaryError: unknown = null;

  try {
    handle = await open(tempPath, "wx", 0o600);
    created = true;
    await handle.writeFile(bytes);
    if (process.platform !== "win32") {
      await handle.chmod(targetMode);
    }
    await flushHandle(handle);
    await handle.close();
    handle = null;
    await renameWithRetry(tempPath, filePath);
    return true;
  } catch (error: unknown) {
    primaryError = error;
    throw error;
  } finally {
    if (handle !== null) {
      try {
        await handle.close();
      } catch (closeError: unknown) {
        if (primaryError === null) throw closeError;
      }
    }
    if (created && primaryError !== null) {
      await rm(tempPath, { force: true }).catch(() => {});
    }
  }
}

/**
 * Synchronous counterpart to `writeFileAtomic`.
 * Returns `true` if written, or `false` if skipped unchanged.
 */
export function writeFileAtomicSync(
  filePath: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions = {},
): boolean {
  const bytes = toBuffer(data);
  const { mode, knownChanged = false, mkdir: createParent = true } = options;

  const existingStat = statSync(filePath, { throwIfNoEntry: false }) ?? null;

  if (
    !knownChanged &&
    existingStat !== null &&
    existingStat.isFile() &&
    existingStat.size === bytes.length
  ) {
    let identical = false;
    try {
      identical = readFileSync(filePath).equals(bytes);
    } catch {
      identical = false;
    }
    if (identical) {
      if (mode !== undefined && process.platform !== "win32" && (existingStat.mode & 0o7777) !== mode) {
        chmodSync(filePath, mode);
      }
      return false;
    }
  }

  if (createParent) {
    mkdirSync(dirname(filePath), { recursive: true });
  }

  const keptMode =
    mode === undefined && existingStat !== null
      ? existingStat.mode & 0o7777
      : undefined;
  const targetMode = mode ?? keptMode ?? defaultNewFileMode();

  const tempPath = tempPathFor(filePath);
  let fd: number | undefined;
  let created = false;
  let primaryError: unknown = null;

  try {
    fd = openSync(tempPath, "wx", 0o600);
    created = true;
    writeFileSync(fd, bytes);
    if (process.platform !== "win32") {
      fchmodSync(fd, targetMode);
    }
    flushFdSync(fd);
    closeSync(fd);
    fd = undefined;
    renameWithRetrySync(tempPath, filePath);
    return true;
  } catch (error: unknown) {
    primaryError = error;
    throw error;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch (closeError: unknown) {
        if (primaryError === null) throw closeError;
      }
    }
    if (created && primaryError !== null) {
      try {
        rmSync(tempPath, { force: true });
      } catch {
        // Ignore temp cleanup failure after write failure.
      }
    }
  }
}
