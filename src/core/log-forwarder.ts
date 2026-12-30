import { isRecord } from "./store-format.js";
import {
  maskCredentials,
  sanitizeSecrets,
  serializeError,
} from "./credentials.js";

export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogFields = Record<string, unknown>;

export interface ForwardedLogEntry {
  readonly time: string;
  readonly level: LogLevel;
  readonly event?: string;
  readonly message: string;
  readonly data?: LogFields;
  readonly error?: LogFields;
}

export interface LogConsoleLike {
  debug?(...args: unknown[]): void;
  log(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

export interface ForwardedLoggerOptions {
  /** Deliver a sanitized entry to the host backend (for example IPC invoke). */
  readonly send: (entry: ForwardedLogEntry) => void | Promise<void>;
  /** Optional prefix used in console fallback messages when forwarding fails. */
  readonly label?: string;
  /** Optional debug gate; defaults to `true`. */
  readonly debugEnabled?: () => boolean;
  /** Optional supplier of known secrets to redact alongside pattern masking. */
  readonly secrets?: () => readonly string[];
  /** Optional clock override for deterministic tests. */
  readonly now?: () => Date;
  /** Optional console sink used when forwarding fails (defaults to `globalThis.console`). */
  readonly fallbackConsole?: LogConsoleLike;
}

export interface ForwardedLogger {
  emit(level: LogLevel, message: string, fields?: LogFields): void;
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  flush(timeoutMs?: number): Promise<boolean>;
}

type TimerGlobals = {
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

function defaultConsole(): LogConsoleLike | undefined {
  return (globalThis as { console?: LogConsoleLike }).console;
}

function readExtraSecrets(
  supplier: (() => readonly string[]) | undefined,
): readonly string[] {
  if (!supplier) return [];
  try {
    return supplier();
  } catch {
    return [];
  }
}

function safeErrorMessage(error: unknown): string {
  try {
    return error instanceof Error ? error.message : String(error);
  } catch {
    return "[unprintable error]";
  }
}

function buildEntry(
  level: LogLevel,
  message: string,
  fields: LogFields | undefined,
  time: string,
  extraSecrets: readonly string[],
): ForwardedLogEntry {
  let safeEvent: string | undefined;
  try {
    const safeMessage = maskCredentials(message, extraSecrets);
    let data: LogFields | undefined;
    let error: LogFields | undefined;

    if (fields) {
      const {
        event: rawEvent,
        time: _time,
        level: _level,
        message: _message,
        error: rawError,
        ...rest
      } = fields;

      if (typeof rawEvent === "string") {
        const trimmed = rawEvent.trim();
        if (trimmed.length > 0) {
          safeEvent = maskCredentials(trimmed, extraSecrets);
        }
      }
      if (rawError !== undefined) {
        const sanitized = sanitizeSecrets(serializeError(rawError), extraSecrets);
        error = isRecord(sanitized) ? sanitized : { message: String(sanitized) };
      }
      if (Object.keys(rest).length > 0) {
        const sanitized = sanitizeSecrets(rest, extraSecrets);
        if (isRecord(sanitized) && Object.keys(sanitized).length > 0) {
          data = sanitized;
        }
      }
    }

    return {
      time,
      level,
      ...(safeEvent ? { event: safeEvent } : {}),
      message: safeMessage,
      ...(data ? { data } : {}),
      ...(error ? { error } : {}),
    };
  } catch (serializationError: unknown) {
    return {
      time,
      level: "warn",
      event: "log.serialization_failed",
      message: "Log event could not be serialized",
      data: {
        ...(safeEvent ? { originalEvent: safeEvent } : {}),
        failedMessage: maskCredentials(message, extraSecrets),
      },
      error: { message: maskCredentials(safeErrorMessage(serializationError), extraSecrets) },
    };
  }
}

function writeFallbackConsole(
  sink: LogConsoleLike | undefined,
  label: string | undefined,
  entry: ForwardedLogEntry,
  forwardError: unknown,
  extraSecrets: readonly string[],
): void {
  if (!sink) return;
  try {
    const prefix = label ? `${label}:log:${entry.level}` : `log:${entry.level}`;
    const maskedError = sanitizeSecrets(serializeError(forwardError), extraSecrets);
    const fn =
      entry.level === "error"
        ? sink.error
        : entry.level === "warn"
          ? sink.warn
          : entry.level === "debug"
            ? (sink.debug ?? sink.log)
            : sink.log;
    fn.call(
      sink,
      `[${prefix}] ${entry.message}`,
      entry,
      "(forward failed)",
      maskedError,
    );
  } catch {
    // Logging fallback must never throw into application code.
  }
}

/**
 * Create a runtime-agnostic FIFO log forwarder for sandboxed frontends that
 * delegate persistence to a host backend. Entries are normalized to the shared
 * `{ time, level, event?, message, data?, error? }` shape, serialized and
 * credential-masked before delivery, and degraded to `fallbackConsole` on
 * send failures without throwing.
 */
export function createForwardedLogger(
  options: ForwardedLoggerOptions,
): ForwardedLogger {
  const {
    send,
    label,
    debugEnabled = () => true,
    secrets,
    now = () => new Date(),
    fallbackConsole,
  } = options;

  let tail: Promise<void> = Promise.resolve();

  function emit(level: LogLevel, message: string, fields?: LogFields): void {
    if (level === "debug" && !debugEnabled()) return;
    const extraSecrets = readExtraSecrets(secrets);
    const entry = buildEntry(
      level,
      message,
      fields,
      now().toISOString(),
      extraSecrets,
    );
    tail = tail.then(async () => {
      try {
        await send(entry);
      } catch (forwardError: unknown) {
        const fallbackSecrets =
          extraSecrets.length === 0
            ? readExtraSecrets(secrets)
            : [...extraSecrets, ...readExtraSecrets(secrets)];
        writeFallbackConsole(
          fallbackConsole ?? defaultConsole(),
          label,
          entry,
          forwardError,
          fallbackSecrets,
        );
      }
    });
  }

  async function flush(timeoutMs?: number): Promise<boolean> {
    const snapshot = tail;
    if (timeoutMs === undefined) {
      await snapshot;
      return true;
    }

    const timers = globalThis as unknown as TimerGlobals;
    let timer: unknown;
    try {
      return await Promise.race([
        snapshot.then(() => true),
        new Promise<false>((resolve) => {
          timer = timers.setTimeout(() => resolve(false), Math.max(0, timeoutMs));
        }),
      ]);
    } finally {
      timers.clearTimeout(timer);
    }
  }

  return {
    emit,
    debug: (message, fields) => emit("debug", message, fields),
    info: (message, fields) => emit("info", message, fields),
    warn: (message, fields) => emit("warn", message, fields),
    error: (message, fields) => emit("error", message, fields),
    flush,
  };
}
