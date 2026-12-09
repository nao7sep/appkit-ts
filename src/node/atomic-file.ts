import { randomBytes } from "node:crypto";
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
  readFile,
  rename,
  rm,
  stat,
  type FileHandle,
} from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";

const IGNORED_FSYNC_CODES = new Set([
  "EINVAL",
  "ENOTSUP",
  "EOPNOTSUPP",
  "ENOSYS",
]);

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

function makeTempPath(filePath: string): string {
  const dir = dirname(filePath);
  const ext = extname(filePath);
  const stem = basename(filePath, ext);
  const token = randomBytes(12).toString("base64url");
  return join(dir, `${stem}-${token}.tmp`);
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

function defaultNewFileMode(): number {
  const currentUmask = process.umask();
  // Read current umask safely without permanently changing it.
  process.umask(currentUmask);
  return 0o666 & ~currentUmask;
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

  const tempPath = makeTempPath(filePath);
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
    await rename(tempPath, filePath);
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

  const tempPath = makeTempPath(filePath);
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
    renameSync(tempPath, filePath);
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
