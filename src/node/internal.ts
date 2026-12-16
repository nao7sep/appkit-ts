import { chmodSync, fsyncSync, statSync } from "node:fs";
import { chmod, mkdir, open, stat, type FileHandle } from "node:fs/promises";
import { join } from "node:path";

const IGNORED_FSYNC_CODES = new Set([
  "EINVAL",
  "ENOTSUP",
  "EOPNOTSUPP",
  "ENOSYS",
]);

export function isErrnoWithCode(error: unknown, code: string): boolean {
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

export async function flushHandle(handle: FileHandle): Promise<void> {
  try {
    await handle.sync();
  } catch (error: unknown) {
    if (!isIgnoredFsyncError(error)) throw error;
  }
}

export function flushFdSync(fd: number): void {
  try {
    fsyncSync(fd);
  } catch (error: unknown) {
    if (!isIgnoredFsyncError(error)) throw error;
  }
}

function formatOctalMode(mode: number): string {
  return `0o${mode.toString(8)}`;
}

export async function tightenHandlePermissions(
  handle: FileHandle,
  mode: number,
  label: string,
): Promise<string | null> {
  if (process.platform === "win32") return null;
  try {
    const info = await handle.stat();
    if ((info.mode & 0o077) === 0) return null;
    await handle.chmod(mode);
    const verified = await handle.stat();
    if ((verified.mode & 0o077) !== 0) {
      return `The file system did not restrict the ${label} to owner-only (${formatOctalMode(mode)}).`;
    }
    return null;
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    return `Could not restrict ${label} permissions: ${reason}`;
  }
}

export async function tightenPathPermissions(
  targetPath: string,
  mode: number,
  label: string,
): Promise<string | null> {
  if (process.platform === "win32") return null;
  try {
    const info = await stat(targetPath);
    if ((info.mode & 0o077) === 0) return null;
    await chmod(targetPath, mode);
    const verified = await stat(targetPath);
    if ((verified.mode & 0o077) !== 0) {
      return `The file system did not restrict the ${label} to owner-only (${formatOctalMode(mode)}).`;
    }
    return null;
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    return `Could not restrict ${label} permissions: ${reason}`;
  }
}

export function tightenPathPermissionsSync(
  targetPath: string,
  mode: number,
  label: string,
): string | null {
  if (process.platform === "win32") return null;
  try {
    const info = statSync(targetPath);
    if ((info.mode & 0o077) === 0) return null;
    chmodSync(targetPath, mode);
    const verified = statSync(targetPath);
    if ((verified.mode & 0o077) !== 0) {
      return `The file system did not restrict the ${label} to owner-only (${formatOctalMode(mode)}).`;
    }
    return null;
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    return `Could not restrict ${label} permissions: ${reason}`;
  }
}

/**
 * Claim a unique `<stem>.jsonl` (or `<stem>-2.jsonl`, `<stem>-3.jsonl`, ...)
 * file inside `directory` using exclusive `wx` creation (`0o600`) and `0o700`
 * directory mode.
 */
export async function claimUniqueSessionFile(
  directory: string,
  stem: string,
): Promise<string> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (let suffix = 1; ; suffix += 1) {
    const filename = suffix === 1 ? `${stem}.jsonl` : `${stem}-${suffix}.jsonl`;
    const candidate = join(directory, filename);
    try {
      const handle = await open(candidate, "wx", 0o600);
      await handle.close();
      return candidate;
    } catch (error: unknown) {
      if (isErrnoWithCode(error, "EEXIST")) continue;
      throw error;
    }
  }
}
