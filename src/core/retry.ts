const NON_NEGATIVE_SECONDS_RE = /^\d+(?:\.\d+)?$/;

/**
 * Minimal structural subset of `AbortSignal` so `appkit-ts/core` compiles
 * without DOM or Node ambient types. Standard `AbortSignal` instances satisfy
 * this interface directly.
 */
export interface AbortSignalLike {
  readonly aborted: boolean;
  readonly reason?: unknown;
  addEventListener(
    type: "abort",
    listener: () => void,
    options?: { readonly once?: boolean },
  ): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

type TimerGlobals = {
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

function createAbortError(signal: AbortSignalLike): unknown {
  if (signal.reason !== undefined) return signal.reason;
  const DOMExceptionCtor = (
    globalThis as { DOMException?: new (message: string, name: string) => Error }
  ).DOMException;
  if (typeof DOMExceptionCtor === "function") {
    return new DOMExceptionCtor("The operation was aborted.", "AbortError");
  }
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

/**
 * Parse an HTTP `Retry-After` header value into a delay in milliseconds.
 * Accepts non-negative integer/decimal seconds or HTTP-dates (clamping past
 * dates to `0`). Returns `null` for blank, negative, signed, invalid, `NaN`,
 * or non-finite values.
 */
export function parseRetryAfterMs(
  header: string | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (typeof header !== "string") return null;
  const trimmed = header.trim();
  if (trimmed.length === 0) return null;

  if (NON_NEGATIVE_SECONDS_RE.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds)) return null;
    const ms = Math.round(seconds * 1000);
    return Number.isFinite(ms) ? ms : null;
  }

  // V8's Date.parse accepts signed numbers like "-5" as calendar dates.
  if (trimmed.startsWith("-") || trimmed.startsWith("+")) return null;

  const targetMs = Date.parse(trimmed);
  if (!Number.isFinite(targetMs) || !Number.isFinite(nowMs)) return null;
  return Math.max(0, targetMs - nowMs);
}

/**
 * Wait for `ms` milliseconds, rejecting promptly if `signal` aborts. Cleans up
 * both its timer and abort listener on normal completion and cancellation.
 */
export function abortableDelay(
  ms: number,
  signal?: AbortSignalLike,
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal));
  }
  if (!(ms > 0)) {
    return Promise.resolve();
  }

  const timers = globalThis as unknown as TimerGlobals;
  return new Promise<void>((resolve, reject) => {
    let timer: unknown;
    const onAbort = (): void => {
      timers.clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(createAbortError(signal!));
    };

    timer = timers.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
