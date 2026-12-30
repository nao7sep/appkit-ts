import {
  isRecord,
} from "./store-format.js";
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

function normalizeErrorField(error: unknown): LogFields {
  const serialized =
    error instanceof Error
      ? serializeError(error)
      : isRecord(error)
        ? error
        : serializeError(error);
  const sanitized = sanitizeSecrets(serialized);
  return isRecord(sanitized) ? sanitized : { message: String(sanitized) };
}

function buildEntry(
  level: LogLevel,
  message: string,
  fields: LogFields | undefined,
  time: string,
): ForwardedLogEntry {
  const rawEvent =
    fields && typeof fields.event === "string" ? fields.event.trim() : "";
  const event = rawEvent.length > 0 ? rawEvent : undefined;

  try {
    const safeMessage = maskCredentials(message);
    const safeEvent = event ? maskCredentials(event) : undefined;
    let data: LogFields | undefined;
    let error: LogFields | undefined;

    if (fields) {
      const {
        event: _event,
        time: _time,
        level: _level,
        message: _message,
        error: rawError,
        ...rest
      } = fields;

      if (rawError !== undefined) {
        error = normalizeErrorField(rawError);
      }
      if (Object.keys(rest).length > 0) {
        const sanitized = sanitizeSecrets(rest);
        if (isRecord(sanitized) && Object.keys(sanitized).length > 0) {
          data = sanitized;
        }
      }
    }

    const entry: ForwardedLogEntry = {
      time,
      level,
      ...(safeEvent ? { event: safeEvent } : {}),
      message: safeMessage,
      ...(data ? { data } : {}),
      ...(error ? { error } : {}),
    };
    JSON.stringify(entry);
    return entry;
  } catch (serializationError: unknown) {
    const rawReason =
      serializationError instanceof Error
        ? serializationError.message
        : String(serializationError);
    return {
      time,
      level: "warn",
      event: "log.serialize_failed",
      message: "Log event could not be serialized",
      data: {
        ...(event ? { failedEvent: maskCredentials(event) } : {}),
        failedMessage: maskCredentials(message),
      },
      error: { message: maskCredentials(rawReason) },
    };
  }
}

function writeFallbackConsole(
  sink: LogConsoleLike | undefined,
  label: string | undefined,
  entry: ForwardedLogEntry,
  forwardError: unknown,
): void {
  if (!sink) return;
  try {
    const prefix = label ? `${label}:log:${entry.level}` : `log:${entry.level}`;
    const maskedError = sanitizeSecrets(serializeError(forwardError));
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
    now = () => new Date(),
    fallbackConsole,
  } = options;

  const pending: ForwardedLogEntry[] = [];
  let forwarding: Promise<void> | null = null;

  function startForwarding(): void {
    if (forwarding !== null) return;
    forwarding = Promise.resolve()
      .then(async () => {
        while (pending.length > 0) {
          const entry = pending.shift()!;
          try {
            await send(entry);
          } catch (forwardError: unknown) {
            writeFallbackConsole(
              fallbackConsole ?? defaultConsole(),
              label,
              entry,
              forwardError,
            );
          }
        }
      })
      .finally(() => {
        forwarding = null;
        if (pending.length > 0) {
          startForwarding();
        }
      });
  }

  function emit(level: LogLevel, message: string, fields?: LogFields): void {
    if (level === "debug" && !debugEnabled()) return;
    const entry = buildEntry(level, message, fields, now().toISOString());
    pending.push(entry);
    startForwarding();
  }

  async function flush(timeoutMs?: number): Promise<boolean> {
    const active = forwarding;
    if (active === null) return true;
    if (timeoutMs === undefined) {
      await active;
      return true;
    }

    const timers = globalThis as unknown as TimerGlobals;
    let timer: unknown;
    try {
      return await Promise.race([
        active.then(() => true),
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
