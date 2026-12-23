import { createHash } from "node:crypto";
import {
  access,
  appendFile,
  mkdir,
  open,
  readdir,
  readFile,
  rm,
  type FileHandle,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { sanitizeSecrets } from "../core/credentials.js";
import { utcStamp } from "../core/time.js";
import { renameWithRetry, tempPathFor, writeFileAtomic } from "./atomic-file.js";
import { claimUniqueSessionFile, flushHandle } from "./internal.js";

const STREAM_CHUNK_BYTES = 64 * 1024;

function shardedBlobPath(blobsDir: string, sha256: string): string {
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

async function writeAll(handle: FileHandle, buffer: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset);
    if (bytesWritten <= 0) {
      throw new Error("Short write while staging backup blob.");
    }
    offset += bytesWritten;
  }
}

async function storeBlobBytes(blobsDir: string, bytes: Buffer): Promise<string> {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const destination = shardedBlobPath(blobsDir, sha256);
  if (await blobExists(blobsDir, sha256)) return sha256;

  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  await writeFileAtomic(destination, bytes, { mode: 0o600, knownChanged: true, mkdir: false });
  return sha256;
}

async function storeBlobFromFile(
  blobsDir: string,
  sourcePath: string,
  expectedSha256?: string,
): Promise<{ readonly sha256: string; readonly bytes: number; readonly blobExisted: boolean }> {
  await mkdir(blobsDir, { recursive: true, mode: 0o700 });
  const stagingPath = tempPathFor(join(blobsDir, "staging"));
  let sourceHandle: FileHandle | null = null;
  let stagingHandle: FileHandle | null = null;
  let created = false;

  try {
    sourceHandle = await open(sourcePath, "r");
    stagingHandle = await open(stagingPath, "wx", 0o600);
    created = true;
    const hash = createHash("sha256");
    const chunk = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
    let totalBytes = 0;
    let position = 0;

    for (;;) {
      const { bytesRead } = await sourceHandle.read(chunk, 0, chunk.length, position);
      if (bytesRead === 0) break;
      const slice = bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead);
      hash.update(slice);
      totalBytes += bytesRead;
      await writeAll(stagingHandle, slice);
      position += bytesRead;
    }

    const sha256 = hash.digest("hex");
    if (expectedSha256 !== undefined && sha256 !== expectedSha256) {
      throw new Error(
        `Backup file digest mismatch for "${sourcePath}": expected ${expectedSha256}, got ${sha256}.`,
      );
    }
    await flushHandle(stagingHandle);
    await stagingHandle.close();
    stagingHandle = null;

    const destination = shardedBlobPath(blobsDir, sha256);
    const blobExisted = await blobExists(blobsDir, sha256);
    if (!blobExisted) {
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      await renameWithRetry(stagingPath, destination);
      created = false;
    }

    return { sha256, bytes: totalBytes, blobExisted };
  } finally {
    if (sourceHandle !== null) {
      await sourceHandle.close().catch(() => {});
    }
    if (stagingHandle !== null) {
      await stagingHandle.close().catch(() => {});
    }
    if (created) {
      await rm(stagingPath, { force: true }).catch(() => {});
    }
  }
}

function normalizeInputTime(time: string | Date | undefined): string | undefined {
  if (time === undefined) return undefined;
  const parsed = typeof time === "string" ? new Date(time) : time;
  if (Number.isNaN(parsed.getTime())) {
    throw new RangeError(`Invalid backup timestamp: ${String(time)}`);
  }
  return parsed.toISOString();
}

export interface BackupFileBytesInput {
  readonly logicalPath: string;
  readonly bytes: string | Uint8Array;
  readonly reason?: string;
  readonly time?: string | Date;
}

export interface BackupFilePathInput {
  readonly logicalPath: string;
  readonly filePath: string;
  readonly expectedSha256?: string;
  readonly reason?: string;
  readonly time?: string | Date;
}

export type BackupFileInput = BackupFileBytesInput | BackupFilePathInput;

export interface BackupAiExchangeInput {
  readonly provider: string;
  readonly model: string;
  readonly operation?: string;
  /** Optional exchange timestamp preserved in the manifest `time` field. */
  readonly time?: string | Date;
  /** Optional endpoint URL recorded alongside request/response when `payload` is omitted. */
  readonly endpoint?: string;
  readonly request?: unknown;
  readonly response?: unknown;
  readonly usage?: unknown;
  /** Optional error recorded alongside request/endpoint on failed calls when `payload` is omitted. */
  readonly error?: unknown;
  /** Optional extra manifest `data` fields (e.g. `cardId`, `callId`, `attempt`, `durationMs`). */
  readonly data?: Record<string, unknown>;
  /**
   * Optional full exchange payload. When provided, sanitized and stored directly
   * as the blob JSON instead of wrapping `{ request, response }`.
   */
  readonly payload?: unknown;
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

  let closed = false;
  let abandoned = false;
  let tail: Promise<void> = Promise.resolve();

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

    const manifests = entries.filter((name) => name.endsWith(".jsonl")).sort();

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

  function enqueue(kind: "file" | "ai_exchange", run: () => Promise<void>): Promise<void> {
    if (closed) return Promise.resolve();
    const next = tail.then(async () => {
      if (abandoned) return;
      try {
        await run();
      } catch (error: unknown) {
        try {
          options.onError?.(error, { kind });
        } catch {
          // Never let error reporting break the queue.
        }
      }
    });
    tail = next;
    return next;
  }

  async function handleFileBackup(
    input: BackupFileInput,
    snapshotBytes: Buffer | null,
    capturedTime: string | undefined,
  ): Promise<void> {
    await seedPriorManifests();

    let sha256: string;
    let byteSize: number;

    if (snapshotBytes !== null) {
      sha256 = createHash("sha256").update(snapshotBytes).digest("hex");
      byteSize = snapshotBytes.length;

      if (
        latestShaByPath.get(input.logicalPath) === sha256 &&
        (await blobExists(blobsDir, sha256))
      ) {
        return;
      }

      await storeBlobBytes(blobsDir, snapshotBytes);
    } else {
      const pathInput = input as BackupFilePathInput;
      if (
        pathInput.expectedSha256 !== undefined &&
        latestShaByPath.get(pathInput.logicalPath) === pathInput.expectedSha256 &&
        (await blobExists(blobsDir, pathInput.expectedSha256))
      ) {
        return;
      }

      const stored = await storeBlobFromFile(
        blobsDir,
        pathInput.filePath,
        pathInput.expectedSha256,
      );
      sha256 = stored.sha256;
      byteSize = stored.bytes;

      if (latestShaByPath.get(pathInput.logicalPath) === sha256 && stored.blobExisted) {
        return;
      }
    }

    await appendManifestEntry({
      time: capturedTime ?? now().toISOString(),
      kind: "file",
      path: input.logicalPath,
      sha256,
      bytes: byteSize,
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
    });
    latestShaByPath.set(input.logicalPath, sha256);
  }

  async function handleAiExchangeBackup(
    meta: {
      readonly provider: string;
      readonly model: string;
      readonly operation?: string;
      readonly time?: string;
      readonly data?: Record<string, unknown>;
    },
    bytes: Buffer,
  ): Promise<void> {
    const sha256 = await storeBlobBytes(blobsDir, bytes);

    const manifestData: Record<string, unknown> = {
      provider: meta.provider,
      model: meta.model,
      ...(meta.operation !== undefined ? { operation: meta.operation } : {}),
    };
    if (meta.data !== undefined) {
      for (const [k, v] of Object.entries(meta.data)) {
        if (
          k === "provider" ||
          k === "model" ||
          (k === "operation" && meta.operation !== undefined)
        ) {
          continue;
        }
        manifestData[k] = v;
      }
    }

    await appendManifestEntry({
      time: meta.time ?? now().toISOString(),
      kind: "ai_exchange",
      sha256,
      bytes: bytes.length,
      data: manifestData,
    });
  }

  return {
    session,
    backupsDir,
    blobsDir,
    manifestPath() {
      return manifestFilePath;
    },
    async recordFile(input) {
      if (closed) return;
      const snapshotBytes =
        "bytes" in input
          ? typeof input.bytes === "string"
            ? Buffer.from(input.bytes, "utf8")
            : Buffer.from(input.bytes)
          : null;
      const capturedTime = normalizeInputTime(input.time);
      return enqueue("file", () => handleFileBackup(input, snapshotBytes, capturedTime));
    },
    async recordAiExchange(input) {
      if (closed) return;
      const capturedTime = normalizeInputTime(input.time);
      let snapshotBytes: Buffer | null = null;
      let sanitizedExtraData: Record<string, unknown> | undefined;
      let snapshotError: unknown = null;
      let hasSnapshotError = false;
      const extraSecrets = input.secrets ?? [];
      try {
        const payloadSource =
          input.payload !== undefined
            ? input.payload
            : {
                ...(input.endpoint !== undefined ? { endpoint: input.endpoint } : {}),
                request: input.request,
                response: input.response,
                ...(input.usage !== undefined ? { usage: input.usage } : {}),
                ...(input.error !== undefined ? { error: input.error } : {}),
              };
        const sanitized = sanitizeSecrets(payloadSource, extraSecrets);
        snapshotBytes = Buffer.from(`${JSON.stringify(sanitized, null, 2)}\n`, "utf8");

        if (input.data !== undefined) {
          const cleanData = sanitizeSecrets(input.data, extraSecrets);
          if (cleanData && typeof cleanData === "object" && !Array.isArray(cleanData)) {
            sanitizedExtraData = cleanData as Record<string, unknown>;
          }
        }
      } catch (error: unknown) {
        snapshotError = error;
        hasSnapshotError = true;
      }
      const meta = {
        provider: input.provider,
        model: input.model,
        ...(input.operation !== undefined ? { operation: input.operation } : {}),
        ...(capturedTime !== undefined ? { time: capturedTime } : {}),
        ...(sanitizedExtraData !== undefined ? { data: sanitizedExtraData } : {}),
      };
      return enqueue("ai_exchange", async () => {
        if (hasSnapshotError) throw snapshotError;
        await handleAiExchangeBackup(meta, snapshotBytes!);
      });
    },
    async close(closeOptions: BackupCloseOptions = {}) {
      const { drain = true } = closeOptions;
      closed = true;
      if (!drain) {
        abandoned = true;
        return;
      }
      await tail;
    },
  };
}
