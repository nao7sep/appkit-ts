import { appendFile, mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import {
  maskCredentials,
  sanitizeSecrets,
  serializeError,
} from "../core/credentials.js";
import { utcStamp } from "../core/time.js";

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
  close(options?: SessionLoggerCloseOptions): Promise<void>;
  abandon(): void;
}

export interface SessionLoggerOptions {
  /** Directory holding session JSONL logs, or `null` to write only to stderr. */
  readonly logsDir: string | null;
  /** Optional session stem (defaults to `utcStamp()`). */
  readonly session?: string;
  /** Optional clock override for deterministic tests. */
  readonly now?: () => Date;
  /** Optional stderr writer (defaults to `process.stderr.write`). */
  readonly writeStderr?: (line: string) => void;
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
  const logsDir = options.logsDir;
  const writeStderr = options.writeStderr ?? defaultWriteStderr;

  const secrets = new Set<string>();
  let resolvedFilePath: string | null = null;
  let warnedWriteFailure = false;
  let closed = false;
  let abandoned = false;
  let writeTail: Promise<void> = Promise.resolve();

  function activeSecrets(): string[] {
    return [...secrets];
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
    const safeMessage = maskCredentials(message, extraSecrets);

    try {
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
        envelope.data = sanitizeSecrets(data, extraSecrets);
      }
      return JSON.stringify(envelope);
    } catch (serializationError: unknown) {
      const reason =
        serializationError instanceof Error
          ? maskCredentials(serializationError.message, extraSecrets)
          : maskCredentials(String(serializationError), extraSecrets);
      return JSON.stringify({
        time,
        level: "warn",
        event: "log.serialization_failed",
        message: "Log event data could not be serialized.",
        originalEvent: event,
        reason,
      });
    }
  }

  function enqueue(line: string): Promise<void> {
    if (abandoned) return Promise.resolve();

    if (closed || logsDir === null) {
      writeStderr(line);
      return Promise.resolve();
    }

    const next = writeTail.then(async () => {
      if (abandoned) return;
      if (logsDir === null) {
        writeStderr(line);
        return;
      }

      try {
        if (resolvedFilePath === null) {
          resolvedFilePath = await claimUniqueSessionFile(logsDir, session);
        }
        await appendFile(resolvedFilePath, `${line}\n`, {
          encoding: "utf8",
          mode: 0o600,
        });
      } catch (writeError: unknown) {
        if (!warnedWriteFailure) {
          warnedWriteFailure = true;
          const reason =
            writeError instanceof Error
              ? maskCredentials(writeError.message, activeSecrets())
              : maskCredentials(String(writeError), activeSecrets());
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
