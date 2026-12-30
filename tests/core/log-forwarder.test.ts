import { describe, expect, it, vi } from "vitest";
import {
  REDACTED,
  createForwardedLogger,
  type ForwardedLogEntry,
} from "../../src/core/index.js";

describe("core/log-forwarder", () => {
  it("normalizes entries, masks credentials, serializes errors, and preserves envelope fields", async () => {
    const sent: ForwardedLogEntry[] = [];
    const fixedTime = new Date("2026-12-30T04:00:00.000Z");
    const logger = createForwardedLogger({
      send: (entry) => {
        sent.push(entry);
      },
      secrets: () => ["opaque-custom-secret-9999"],
      now: () => fixedTime,
    });

    const err = new Error("request failed token=super-secret-value-1234 opaque-custom-secret-9999", {
      cause: new Error("root cause sk-ant-secret123456"),
    });
    logger.warn("auth check sk-ant-abc123456789 opaque-custom-secret-9999", {
      event: "auth.check",
      time: "override-blocked",
      level: "error",
      message: "override-blocked",
      apiKey: "plain-secret-key",
      pattern: /Bearer super-secret-regex-token/,
      retryCount: 2,
      error: err,
    });

    expect(await logger.flush()).toBe(true);
    expect(sent).toHaveLength(1);
    const entry = sent[0]!;
    expect(entry.time).toBe("2026-12-30T04:00:00.000Z");
    expect(entry.level).toBe("warn");
    expect(entry.event).toBe("auth.check");
    expect(entry.message).toContain(REDACTED);
    expect(entry.message).not.toContain("sk-ant-abc123456789");
    expect(entry.message).not.toContain("opaque-custom-secret-9999");
    expect(entry.data?.apiKey).toBe(REDACTED);
    expect(entry.data?.retryCount).toBe(2);
    expect(String(entry.data?.pattern)).toContain(REDACTED);
    expect(String(entry.data?.pattern)).not.toContain("super-secret-regex-token");
    expect(entry.error?.name).toBe("Error");
    expect(String(entry.error?.message)).not.toContain("super-secret-value-1234");
    expect(String(entry.error?.message)).not.toContain("opaque-custom-secret-9999");
    expect((entry.error?.cause as Record<string, unknown>)?.message).toContain(REDACTED);
  });

  it("gates debug events and falls back cleanly for unserializable fields", async () => {
    const sent: ForwardedLogEntry[] = [];
    let allowDebug = false;
    const logger = createForwardedLogger({
      send: (entry) => {
        sent.push(entry);
      },
      debugEnabled: () => allowDebug,
      now: () => new Date("2026-12-30T04:00:00.000Z"),
    });

    logger.debug("dropped");
    allowDebug = true;
    logger.debug("kept");

    const hostile: Record<string, unknown> = {};
    Object.defineProperty(hostile, "event", {
      enumerable: true,
      get() {
        throw new Error("getter exploded sk-ant-1234567890");
      },
    });
    logger.info("hostile payload", hostile);

    await logger.flush();
    expect(sent.map((e) => e.message)).toEqual([
      "kept",
      "Log event could not be serialized",
    ]);
    expect(sent[1]?.level).toBe("warn");
    expect(sent[1]?.event).toBe("log.serialization_failed");
    expect(String(sent[1]?.error?.message)).toContain(REDACTED);
  });

  it("delivers entries in FIFO order, swallows send rejections/throws with masked console fallback, and bounds flush", async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const fallbackConsole = {
      debug: vi.fn(),
      log: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };

    const logger = createForwardedLogger({
      label: "demo",
      fallbackConsole,
      send: async (entry) => {
        order.push(`start:${entry.message}`);
        if (entry.message === "first") {
          await firstGate;
        }
        if (entry.message === "boom-async") {
          throw new Error("ipc rejected token=secret-ipc-12345");
        }
        if (entry.message === "boom-sync") {
          throw new Error("sync boom");
        }
        order.push(`end:${entry.message}`);
      },
    });

    logger.info("first");
    logger.error("boom-async");
    logger.warn("boom-sync");
    logger.info("last");

    expect(await logger.flush(10)).toBe(false);
    releaseFirst();
    expect(await logger.flush(500)).toBe(true);

    expect(order).toEqual([
      "start:first",
      "end:first",
      "start:boom-async",
      "start:boom-sync",
      "start:last",
      "end:last",
    ]);
    expect(fallbackConsole.error).toHaveBeenCalledTimes(1);
    expect(fallbackConsole.warn).toHaveBeenCalledTimes(1);
    const loggedError = fallbackConsole.error.mock.calls[0]?.[3] as Record<string, unknown>;
    expect(String(loggedError.message)).not.toContain("secret-ipc-12345");
    expect(String(loggedError.message)).toContain(REDACTED);
  });
});
