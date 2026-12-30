import { afterEach, describe, expect, it, vi } from "vitest";
import { abortableDelay, parseRetryAfterMs } from "../../src/core/index.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("core/retry parseRetryAfterMs", () => {
  it("parses non-negative integer and decimal seconds with rounding", () => {
    expect(parseRetryAfterMs("0")).toBe(0);
    expect(parseRetryAfterMs("  12  ")).toBe(12_000);
    expect(parseRetryAfterMs("1.2345")).toBe(1235);
    expect(parseRetryAfterMs("0.0004")).toBe(0);
  });

  it("parses HTTP-dates and clamps past dates to 0", () => {
    const nowMs = Date.parse("Wed, 21 Oct 2026 07:28:00 GMT");
    expect(parseRetryAfterMs("Wed, 21 Oct 2026 07:28:15 GMT", nowMs)).toBe(15_000);
    expect(parseRetryAfterMs("Wed, 21 Oct 2026 07:27:00 GMT", nowMs)).toBe(0);
  });

  it("returns null for blank, negative, signed, invalid, NaN, and non-finite inputs", () => {
    expect(parseRetryAfterMs(null)).toBeNull();
    expect(parseRetryAfterMs(undefined)).toBeNull();
    expect(parseRetryAfterMs("")).toBeNull();
    expect(parseRetryAfterMs("   ")).toBeNull();
    expect(parseRetryAfterMs("-5")).toBeNull();
    expect(parseRetryAfterMs("-0.5")).toBeNull();
    expect(parseRetryAfterMs("+5")).toBeNull();
    expect(parseRetryAfterMs("NaN")).toBeNull();
    expect(parseRetryAfterMs("Infinity")).toBeNull();
    expect(parseRetryAfterMs("-Infinity")).toBeNull();
    expect(parseRetryAfterMs("1e400")).toBeNull();
    expect(parseRetryAfterMs("9".repeat(400))).toBeNull();
    expect(parseRetryAfterMs("not-a-header")).toBeNull();
    expect(parseRetryAfterMs("foo 5")).toBeNull();
    expect(parseRetryAfterMs("1, 10")).toBeNull();
    expect(parseRetryAfterMs("Wed Oct 21 07:28:15 2026")).toBeNull();
    expect(parseRetryAfterMs("Wed, 21 Oct 2026 07:28:15 GMT", Number.NaN)).toBeNull();
  });
});

describe("core/retry abortableDelay", () => {
  it("resolves immediately when ms <= 0 unless already aborted", async () => {
    await expect(abortableDelay(0)).resolves.toBeUndefined();
    await expect(abortableDelay(-50)).resolves.toBeUndefined();

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(abortableDelay(0, preAborted.signal)).rejects.toMatchObject({
      name: "AbortError",
    });

    const customReason = new Error("stop now");
    const preAbortedWithReason = new AbortController();
    preAbortedWithReason.abort(customReason);
    await expect(abortableDelay(10, preAbortedWithReason.signal)).rejects.toBe(
      customReason,
    );
  });

  it("completes after ms and removes its abort listener", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const removeSpy = vi.spyOn(controller.signal, "removeEventListener");

    let settled = false;
    const promise = abortableDelay(250, controller.signal).then(() => {
      settled = true;
    });

    vi.advanceTimersByTime(249);
    await Promise.resolve();
    expect(settled).toBe(false);

    vi.advanceTimersByTime(1);
    await promise;
    expect(settled).toBe(true);
    expect(removeSpy).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("rejects promptly on abort, clears its timer, and removes its listener", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");
    const removeSpy = vi.spyOn(controller.signal, "removeEventListener");

    const promise = abortableDelay(5_000, controller.signal);
    const reason = new Error("cancelled");
    controller.abort(reason);

    await expect(promise).rejects.toBe(reason);
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(removeSpy).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clamps delays above 32-bit timer range instead of firing in 1ms", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");

    const promise = abortableDelay(2_592_000_000, controller.signal);
    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 2_147_483_647);

    controller.abort(new Error("stop"));
    await expect(promise).rejects.toThrow("stop");
  });
});
