import { appendFile, mkdir, open } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  maskCredentials,
  sanitizeSecrets,
  serializeError,
} from "../core/credentials.js";
import { utcStamp } from "../core/time.js";
import { tightenOpenFilePermissions } from "./api-keys.js";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface AppLogger {
  debug(event: string, message: string, data?: Record<string, unknown>, error?: unknown): Promise<void>;
  info(event: string, message: string, data?: Record<string, unknown>, error?: unknown): Promise<void>;
  warn(event: string, message: string, data?: Record<string, unknown>, error?: unknown): Promise<void>;
  error(
    event: string,
    message: string,
    error?: unknown,
    data?: Record<string, unknown>,
  ): Promise<void>;
  log?(
    level: LogLevel,
    event: string,
    message: string,
    data?: Record<string, unknown>,
    error?: unknown,
  ): Promise<void>;
}

export interface SessionLoggerCloseOptions {
  /** Wait for all queued writes to finish before resolving. Default: true. */
  readonly drain?: boolean;
}

export interface SessionLogger extends AppLogger {
  readonly session: string;
  readonly logsDir: string | null;
  logFilePath(): string | null;
  maskSecret(secret: string): void;
  getSecrets(): readonly string[];
  flush(): Promise<void>;
  close(options?: SessionLoggerCloseOptions): Promise<void>;
  abandon(): void;
}

export interface SessionLoggerOptions {
  /** Directory holding session JSONL logs, or `null` to write only to stderr (ignored when `logFile` is set). */
  readonly logsDir?: string | null;
  /** Fixed JSONL file path to append to lazily (alternative to `logsDir` + session file claiming). */
  readonly logFile?: string | null;
  /** Optional session stem (defaults to `utcStamp()`). */
  readonly session?: string;
  /** When `false`, `debug()` records are skipped. Default: `true`. */
  readonly debugEnabled?: boolean;
  /** Optional clock override for deterministic tests. */
  readonly now?: () => Date;
  /** Optional stderr writer (defaults to `process.stderr.write`). */
  readonly writeStderr?: (line: string) => void;
  /** Optional hook receiving each sanitized log record after serialization (return value and sync/async errors are ignored). */
  readonly onLog?: (entry: Record<string, unknown>) => unknown;
  /** Optional override for masking free-form message strings. */
  readonly maskMessage?: (message: string, secrets: readonly string[]) => string;
  /** Optional override for sanitizing structured `data` objects before serialization. */
  readonly sanitizeData?: (
    data: Record<string, unknown>,
    secrets: readonly string[],
  ) => unknown;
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
      if (
        typeof error === "object" &&
        error !== null &&
        (error as NodeJS.ErrnoException).code === "EEXIST"
      ) {
        continue;
      }
      throw error;
    }
  }
}

function defaultWriteStderr(line: string): void {
  process.stderr.write(`${line}\n`);
}

/**
 * Create a lazy JSONL session logger that creates `<logsDir>/<session>.jsonl`
 * on first write with same-second suffix disambiguation, pre-serialization
 * `[REDACTED]` masking, `log.serialization_failed` fallback, stderr fallback,
 * and full drain on `close()`.
 */
export function createSessionLogger(
  options: SessionLoggerOptions,
): SessionLogger {
  const now = options.now ?? (() => new Date());
  const session = options.session ?? utcStamp(now());
  const trimmedLogFile = options.logFile?.trim() ?? "";
  const fixedLogFile = trimmedLogFile.length > 0 ? trimmedLogFile : null;
  const logsDir = fixedLogFile !== null ? dirname(fixedLogFile) : (options.logsDir ?? null);
  const hasFileSink = fixedLogFile !== null || logsDir !== null;
  const debugEnabled = options.debugEnabled ?? true;
  const writeStderr = options.writeStderr ?? defaultWriteStderr;
  const onLog = options.onLog;
  const maskMessage = options.maskMessage ?? maskCredentials;
  const sanitizeData = options.sanitizeData ?? sanitizeSecrets;

  const secrets = new Set<string>();
  let resolvedFilePath: string | null = fixedLogFile;
  let warnedWriteFailure = false;
  let warnedPermissionFailure = false;
  let closed = false;
  let abandoned = false;
  let writeTail: Promise<void> = Promise.resolve();

  function activeSecrets(): string[] {
    return [...secrets];
  }

  function safeMaskMessage(text: string, extraSecrets: readonly string[]): string {
    try {
      return maskMessage(text, extraSecrets);
    } catch {
      return maskCredentials(text, extraSecrets);
    }
  }

  function notifyHook(entry: Record<string, unknown>): void {
    if (abandoned || !onLog) return;
    try {
      Promise.resolve(onLog(entry)).catch(() => {});
    } catch {
      // Never let an observer hook drop or break diagnostic log delivery.
    }
  }

  function serializeRecord(
    level: LogLevel,
    event: string,
    message: string,
    error?: unknown,
    data?: Record<string, unknown>,
  ): string {
    const extraSecrets = activeSecrets();
    const time = now().toISOString();

    let line: string;
    let record: Record<string, unknown>;
    try {
      const safeMessage = maskMessage(message, extraSecrets);
      const envelope: Record<string, unknown> = {
        time,
        level,
        event,
        message: safeMessage,
      };
      if (error !== undefined) {
        envelope.error = sanitizeSecrets(serializeError(error), extraSecrets);
      }
      if (data !== undefined) {
        envelope.data = sanitizeData(data, extraSecrets);
      }
      line = JSON.stringify(envelope);
      record = envelope;
    } catch (serializationError: unknown) {
      let rawReason: string;
      try {
        rawReason =
          serializationError instanceof Error
            ? String(serializationError.message)
            : String(serializationError);
      } catch {
        rawReason = "Unknown serialization error";
      }
      const reason = safeMaskMessage(rawReason, extraSecrets);
      const fallback: Record<string, unknown> = {
        time,
        level: "warn",
        event: "log.serialization_failed",
        message: "Log event data could not be serialized.",
        originalEvent: event,
        reason,
      };
      line = JSON.stringify(fallback);
      record = fallback;
    }

    notifyHook(record);
    return line;
  }

  function enqueue(line: string): Promise<void> {
    if (abandoned) return Promise.resolve();

    if (closed || !hasFileSink) {
      writeStderr(line);
      return Promise.resolve();
    }

    const next = writeTail.then(async () => {
      if (abandoned) return;

      try {
        if (fixedLogFile !== null) {
          await mkdir(dirname(fixedLogFile), { recursive: true, mode: 0o700 });
          const handle = await open(fixedLogFile, "a", 0o600);
          let permissionWarning: string | null = null;
          try {
            permissionWarning = await tightenOpenFilePermissions(handle, "log file");
            if (permissionWarning === null) {
              await handle.writeFile(`${line}\n`, "utf8");
            }
          } finally {
            await handle.close().catch(() => {});
          }
          if (permissionWarning !== null) {
            if (!warnedPermissionFailure) {
              warnedPermissionFailure = true;
              writeStderr(
                JSON.stringify({
                  time: now().toISOString(),
                  level: "warn",
                  event: "log.write_failed",
                  message:
                    "Failed to restrict log file permissions; falling back to stderr for failed entries.",
                  reason: safeMaskMessage(permissionWarning, activeSecrets()),
                }),
              );
            }
            writeStderr(line);
          }
          return;
        }
        if (resolvedFilePath === null && logsDir !== null) {
          resolvedFilePath = await claimUniqueSessionFile(logsDir, session);
        }
        await appendFile(resolvedFilePath!, `${line}\n`, {
          encoding: "utf8",
          mode: 0o600,
        });
      } catch (writeError: unknown) {
        if (!warnedWriteFailure) {
          warnedWriteFailure = true;
          const rawReason =
            writeError instanceof Error
              ? writeError.message
              : String(writeError);
          const reason = safeMaskMessage(rawReason, activeSecrets());
          writeStderr(
            JSON.stringify({
              time: now().toISOString(),
              level: "warn",
              event: "log.write_failed",
              message: "Failed to write log entry to disk; falling back to stderr for failed entries.",
              reason,
            }),
          );
        }
        writeStderr(line);
      }
    });

    writeTail = next.catch(() => {});
    return next;
  }

  function write(
    level: LogLevel,
    event: string,
    message: string,
    error?: unknown,
    data?: Record<string, unknown>,
  ): Promise<void> {
    if (abandoned || (level === "debug" && !debugEnabled)) {
      return Promise.resolve();
    }
    const line = serializeRecord(level, event, message, error, data);
    return enqueue(line);
  }

  return {
    session,
    logsDir,
    logFilePath() {
      return resolvedFilePath;
    },
    maskSecret(secret: string) {
      const trimmed = secret.trim();
      if (trimmed.length > 0) secrets.add(trimmed);
    },
    getSecrets() {
      return [...secrets];
    },
    flush() {
      return writeTail;
    },
    debug(event, message, data, error) {
      return write("debug", event, message, error, data);
    },
    info(event, message, data, error) {
      return write("info", event, message, error, data);
    },
    warn(event, message, data, error) {
      return write("warn", event, message, error, data);
    },
    error(event, message, error, data) {
      return write("error", event, message, error, data);
    },
    log(level, event, message, data, error) {
      return write(level, event, message, error, data);
    },
    async close(closeOptions: SessionLoggerCloseOptions = {}) {
      const { drain = true } = closeOptions;
      closed = true;
      if (drain) {
        await writeTail;
      }
    },
    abandon() {
      closed = true;
      abandoned = true;
    },
  };
}
