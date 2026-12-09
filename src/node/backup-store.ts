import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  access,
  appendFile,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  type FileHandle,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { sanitizeSecrets } from "../core/credentials.js";
import { utcStamp } from "../core/time.js";
import { claimUniqueSessionFile } from "./logger.js";

const IGNORED_FSYNC_CODES = new Set([
  "EINVAL",
  "ENOTSUP",
  "EOPNOTSUPP",
  "ENOSYS",
]);

export class ChangedFileError extends Error {
  override readonly name = "ChangedFileError";

  constructor(
    readonly filePath: string,
    readonly expectedSha256: string,
    readonly actualSha256: string,
  ) {
    super(
      `File "${filePath}" changed during backup (expected ${expectedSha256}, got ${actualSha256}).`,
    );
  }
}

/**
 * Compute the content-addressed sharded blob path `<blobsDir>/<aa>/<sha256>`.
 */
export function shardedBlobPath(blobsDir: string, sha256: string): string {
  return join(blobsDir, sha256.slice(0, 2), sha256);
}

async function blobExists(blobsDir: string, sha256: string): Promise<boolean> {
  try {
    await access(shardedBlobPath(blobsDir, sha256));
    return true;
  } catch {
    return false;
  }
}

async function flushHandle(handle: FileHandle): Promise<void> {
  try {
    await handle.sync();
  } catch (error: unknown) {
    const code =
      typeof error === "object" && error !== null
        ? (error as NodeJS.ErrnoException).code
        : undefined;
    if (!code || !IGNORED_FSYNC_CODES.has(code)) throw error;
  }
}

async function storeBlobBytes(blobsDir: string, bytes: Buffer): Promise<string> {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const destination = shardedBlobPath(blobsDir, sha256);
  if (await blobExists(blobsDir, sha256)) return sha256;

  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  const tempPath = join(dirname(destination), `${sha256}-${randomUUID()}.tmp`);
  let handle: FileHandle | null = null;
  let created = false;
  try {
    handle = await open(tempPath, "wx", 0o600);
    created = true;
    await handle.writeFile(bytes);
    await flushHandle(handle);
    await handle.close();
    handle = null;
    await rename(tempPath, destination);
  } finally {
    if (handle !== null) {
      await handle.close().catch(() => {});
    }
    if (created) {
      await rm(tempPath, { force: true }).catch(() => {});
    }
  }
  return sha256;
}

async function storeBlobFromFile(
  blobsDir: string,
  sourcePath: string,
  expectedSha256?: string,
): Promise<{ readonly sha256: string; readonly bytes: number }> {
  await mkdir(blobsDir, { recursive: true, mode: 0o700 });
  const stagingPath = join(blobsDir, `staging-${randomUUID()}.tmp`);
  let handle: FileHandle | null = null;
  let created = false;

  try {
    handle = await open(stagingPath, "wx", 0o600);
    created = true;
    const hash = createHash("sha256");
    let totalBytes = 0;

    for await (const chunk of createReadStream(sourcePath)) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      hash.update(buf);
      totalBytes += buf.length;
      await handle.write(buf);
    }

    const sha256 = hash.digest("hex");
    if (expectedSha256 !== undefined && sha256 !== expectedSha256) {
      throw new ChangedFileError(sourcePath, expectedSha256, sha256);
    }

    await flushHandle(handle);
    await handle.close();
    handle = null;

    const destination = shardedBlobPath(blobsDir, sha256);
    if (!(await blobExists(blobsDir, sha256))) {
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      await rename(stagingPath, destination);
      created = false;
    }

    return { sha256, bytes: totalBytes };
  } finally {
    if (handle !== null) {
      await handle.close().catch(() => {});
    }
    if (created) {
      await rm(stagingPath, { force: true }).catch(() => {});
    }
  }
}

export interface BackupFileBytesInput {
  readonly logicalPath: string;
  readonly bytes: string | Uint8Array;
  readonly reason?: string;
}

export interface BackupFilePathInput {
  readonly logicalPath: string;
  readonly filePath: string;
  readonly expectedSha256?: string;
  readonly reason?: string;
}

export type BackupFileInput = BackupFileBytesInput | BackupFilePathInput;

export interface BackupAiExchangeInput {
  readonly provider: string;
  readonly model: string;
  readonly operation?: string;
  readonly request: unknown;
  readonly response: unknown;
  readonly usage?: unknown;
  readonly secrets?: readonly string[];
}

export interface BackupCloseOptions {
  /** Wait for all queued entries to finish. When `false`, drops unstarted entries. Default: true. */
  readonly drain?: boolean;
}

export interface BackupStoreOptions {
  readonly backupsDir: string;
  readonly session?: string;
  readonly now?: () => Date;
  readonly onError?: (error: unknown, context: { readonly kind: "file" | "ai_exchange" }) => void;
}

export interface BackupStore {
  readonly session: string;
  readonly backupsDir: string;
  readonly blobsDir: string;
  manifestPath(): string | null;
  recordFile(input: BackupFileInput): Promise<void>;
  recordAiExchange(input: BackupAiExchangeInput): Promise<void>;
  close(options?: BackupCloseOptions): Promise<void>;
}

interface QueuedJob {
  readonly kind: "file" | "ai_exchange";
  readonly run: () => Promise<void>;
  readonly resolve: () => void;
}

/**
 * Create a lazy, content-addressed backup store (`backups/<session>.jsonl` +
 * `backups/blobs/<aa>/<sha256>`). Seeds prior manifests read-only for
 * deduplication (re-verifying blob existence on cache hits), masks secrets
 * before serializing AI exchanges, isolates per-entry errors without
 * permanently disabling future writes, and supports `close({ drain })`.
 */
export function createBackupStore(options: BackupStoreOptions): BackupStore {
  const now = options.now ?? (() => new Date());
  const session = options.session ?? utcStamp(now());
  const backupsDir = options.backupsDir;
  const blobsDir = join(backupsDir, "blobs");

  let manifestFilePath: string | null = null;
  let seededPriorManifests = false;
  const latestShaByPath = new Map<string, string>();

  const queue: QueuedJob[] = [];
  let running = false;
  let closed = false;
  let dropQueued = false;
  let drainWaiters: Array<() => void> = [];

  async function ensureManifest(): Promise<string> {
    if (manifestFilePath === null) {
      manifestFilePath = await claimUniqueSessionFile(backupsDir, session);
    }
    return manifestFilePath;
  }

  async function seedPriorManifests(): Promise<void> {
    if (seededPriorManifests) return;
    seededPriorManifests = true;

    let entries: string[];
    try {
      entries = await readdir(backupsDir);
    } catch {
      return;
    }

    const manifests = entries
      .filter((name) => name.endsWith(".jsonl"))
      .sort();

    for (const filename of manifests) {
      const fullPath = join(backupsDir, filename);
      if (fullPath === manifestFilePath) continue;
      let content: string;
      try {
        content = await readFile(fullPath, "utf8");
      } catch {
        continue;
      }
      for (const line of content.split(/\r?\n/)) {
        if (line.trim().length === 0) continue;
        try {
          const parsed = JSON.parse(line) as {
            kind?: unknown;
            path?: unknown;
            sha256?: unknown;
          };
          if (
            parsed.kind === "file" &&
            typeof parsed.path === "string" &&
            typeof parsed.sha256 === "string" &&
            parsed.sha256.length >= 2
          ) {
            latestShaByPath.set(parsed.path, parsed.sha256);
          }
        } catch {
          // Ignore truncated or corrupted historical manifest lines.
        }
      }
    }
  }

  async function appendManifestEntry(entry: Record<string, unknown>): Promise<void> {
    const target = await ensureManifest();
    await appendFile(target, `${JSON.stringify(entry)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  }

  function flushDrainWaiters(): void {
    if (running || queue.length > 0) return;
    const waiters = drainWaiters;
    drainWaiters = [];
    for (const wake of waiters) wake();
  }

  async function pumpQueue(): Promise<void> {
    if (running) return;
    running = true;
    try {
      while (queue.length > 0) {
        if (dropQueued) {
          while (queue.length > 0) {
            queue.shift()!.resolve();
          }
          break;
        }
        const job = queue.shift()!;
        try {
          await job.run();
        } catch (error: unknown) {
          try {
            options.onError?.(error, { kind: job.kind });
          } catch {
            // Never let error reporting break the queue.
          }
        } finally {
          job.resolve();
        }
      }
    } finally {
      running = false;
      flushDrainWaiters();
    }
  }

  function enqueue(kind: "file" | "ai_exchange", run: () => Promise<void>): Promise<void> {
    if (closed) return Promise.resolve();
    return new Promise<void>((resolve) => {
      queue.push({ kind, run, resolve });
      void pumpQueue();
    });
  }

  async function handleFileBackup(input: BackupFileInput): Promise<void> {
    await seedPriorManifests();

    let sha256: string;
    let byteSize: number;

    if ("bytes" in input) {
      const buf =
        typeof input.bytes === "string"
          ? Buffer.from(input.bytes, "utf8")
          : Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength);
      sha256 = createHash("sha256").update(buf).digest("hex");
      byteSize = buf.length;

      if (
        latestShaByPath.get(input.logicalPath) === sha256 &&
        (await blobExists(blobsDir, sha256))
      ) {
        return;
      }

      await storeBlobBytes(blobsDir, buf);
    } else {
      const stored = await storeBlobFromFile(
        blobsDir,
        input.filePath,
        input.expectedSha256,
      );
      sha256 = stored.sha256;
      byteSize = stored.bytes;

      if (
        latestShaByPath.get(input.logicalPath) === sha256 &&
        (await blobExists(blobsDir, sha256))
      ) {
        return;
      }
    }

    await appendManifestEntry({
      ts: now().toISOString(),
      kind: "file",
      path: input.logicalPath,
      sha256,
      bytes: byteSize,
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
    });
    latestShaByPath.set(input.logicalPath, sha256);
  }

  async function handleAiExchangeBackup(input: BackupAiExchangeInput): Promise<void> {
    const sanitized = sanitizeSecrets(
      {
        request: input.request,
        response: input.response,
        ...(input.usage !== undefined ? { usage: input.usage } : {}),
      },
      input.secrets ?? [],
    );
    const bytes = Buffer.from(`${JSON.stringify(sanitized, null, 2)}\n`, "utf8");
    const sha256 = await storeBlobBytes(blobsDir, bytes);

    await appendManifestEntry({
      ts: now().toISOString(),
      kind: "ai_exchange",
      provider: input.provider,
      model: input.model,
      ...(input.operation !== undefined ? { operation: input.operation } : {}),
      sha256,
      bytes: bytes.length,
    });
  }

  return {
    session,
    backupsDir,
    blobsDir,
    manifestPath() {
      return manifestFilePath;
    },
    recordFile(input) {
      return enqueue("file", () => handleFileBackup(input));
    },
    recordAiExchange(input) {
      return enqueue("ai_exchange", () => handleAiExchangeBackup(input));
    },
    async close(closeOptions: BackupCloseOptions = {}) {
      const { drain = true } = closeOptions;
      closed = true;
      if (!drain) {
        dropQueued = true;
        while (queue.length > 0) {
          queue.shift()!.resolve();
        }
        return;
      }
      if (!running && queue.length === 0) return;
      await new Promise<void>((resolve) => {
        drainWaiters.push(resolve);
      });
    },
  };
}
