import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const { tightenPermissionsMock } = vi.hoisted(() => ({
  tightenPermissionsMock: vi.fn<
    (...args: Parameters<typeof import("../../src/node/api-keys.js").tightenOpenFilePermissions>) =>
      Promise<string | null>
  >(),
}));

vi.mock("../../src/node/api-keys.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/node/api-keys.js")>();
  tightenPermissionsMock.mockImplementation((...args) =>
    actual.tightenOpenFilePermissions(...args),
  );
  return {
    ...actual,
    tightenOpenFilePermissions: tightenPermissionsMock,
  };
});

import {
  ChangedFileError,
  createBackupStore,
  createSessionLogger,
  shardedBlobPath,
} from "../../src/node/index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "appkit-log-backup-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("node/logger", () => {
  it("lazily creates session JSONL with suffix disambiguation, secret masking, serialization fallback, and stderr fallback", async () => {
    const logsDir = await makeTempDir();
    const stderrLines: string[] = [];
    const fixedNow = () => new Date("2026-12-09T01:02:03.000Z");

    const logger1 = createSessionLogger({
      logsDir,
      now: fixedNow,
      writeStderr: (line) => stderrLines.push(line),
    });
    expect(logger1.logFilePath()).toBeNull();

    logger1.maskSecret("my-runtime-secret-token");
    await logger1.info("app.start", "Started with my-runtime-secret-token", {
      authorization: "Bearer top_secret_jwt_value",
      safe: "ok",
    });

    const firstPath = logger1.logFilePath();
    expect(firstPath).toBe(join(logsDir, "20261209-010203-utc.jsonl"));

    // Same-second logger claims -2.jsonl
    const logger2 = createSessionLogger({ logsDir, now: fixedNow });
    await logger2.warn("app.second", "Second instance", { retry: true }, new Error("warn boom"));
    expect(logger2.logFilePath()).toBe(join(logsDir, "20261209-010203-utc-2.jsonl"));
    await logger2.close();
    const secondRecord = JSON.parse((await readFile(logger2.logFilePath()!, "utf8")).trim());
    expect(secondRecord.level).toBe("warn");
    expect(secondRecord.data).toEqual({ retry: true });
    expect(secondRecord.error?.message).toBe("warn boom");

    // Hostile getter triggers log.serialization_failed valid JSONL line
    const hostile = {
      get boom(): string {
        throw new Error("cannot serialize my-runtime-secret-token");
      },
    };
    await logger1.info("app.hostile", "msg", { nested: hostile });

    await logger1.close();
    await logger2.close();

    // Writes after close fall back to stderr
    await logger1.error("app.late", "After close", new Error("late"));
    expect(stderrLines).toHaveLength(1);
    expect(JSON.parse(stderrLines[0]!).event).toBe("app.late");

    const lines = (await readFile(firstPath!, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(2);
    const firstRecord = JSON.parse(lines[0]!);
    expect(firstRecord.time).toBe("2026-12-09T01:02:03.000Z");
    expect(firstRecord.ts).toBeUndefined();
    expect(firstRecord.message).toBe("Started with [REDACTED]");
    expect(firstRecord.data.authorization).toBe("Bearer [REDACTED]");

    const fallbackRecord = JSON.parse(lines[1]!);
    expect(fallbackRecord.time).toBe("2026-12-09T01:02:03.000Z");
    expect(fallbackRecord.ts).toBeUndefined();
    expect(fallbackRecord.event).toBe("log.serialization_failed");
    expect(fallbackRecord.reason).not.toContain("my-runtime-secret-token");
  });

  it("isolates transient file-write errors instead of permanently disabling file logging", async () => {
    const root = await makeTempDir();
    const blockedPath = join(root, "logs-blocked");
    // Place a regular file where logsDir should be so first write fails with EEXIST/ENOTDIR
    await writeFile(blockedPath, "blocker", "utf8");

    const stderrLines: string[] = [];
    const logger = createSessionLogger({
      logsDir: blockedPath,
      session: "20261209-030000-utc",
      writeStderr: (line) => stderrLines.push(line),
    });

    await logger.info("app.first", "fails to disk");
    expect(logger.logFilePath()).toBeNull();
    const writeFailedLine = stderrLines
      .map((l) => JSON.parse(l))
      .find((entry) => entry.event === "log.write_failed");
    expect(writeFailedLine).toBeDefined();
    expect(typeof writeFailedLine.time).toBe("string");
    expect(writeFailedLine.ts).toBeUndefined();
    expect(stderrLines.some((l) => JSON.parse(l).event === "app.first")).toBe(true);

    // Clear the blocker: subsequent log entries succeed on disk!
    await rm(blockedPath);
    await logger.info("app.recovered", "back on disk");
    await logger.close();

    expect(logger.logFilePath()).not.toBeNull();
    const diskContent = await readFile(logger.logFilePath()!, "utf8");
    expect(JSON.parse(diskContent.trim()).event).toBe("app.recovered");
  });

  it("isolates throwing maskMessage, async rejecting onLog, and skips onLog after abandon()", async () => {
    const stderrLines: string[] = [];
    const seenEvents: string[] = [];
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      const logger = createSessionLogger({
        logsDir: null,
        writeStderr: (line) => stderrLines.push(line),
        maskMessage: () => {
          throw new Error("mask failed with Bearer secret_mask_token");
        },
        onLog: async (entry) => {
          seenEvents.push(String(entry.event));
          await Promise.resolve();
          throw new Error("async hook failure");
        },
      });

      // None of info/warn/error may throw synchronously when maskMessage throws.
      await expect(logger.info("app.one", "msg one")).resolves.toBeUndefined();
      await expect(logger.warn("app.two", "msg two")).resolves.toBeUndefined();
      await expect(logger.error("app.three", "msg three", new Error("err"))).resolves.toBeUndefined();

      // Let async onLog rejections settle and confirm none escape as unhandledRejection.
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(unhandled).toEqual([]);
      expect(seenEvents).toEqual([
        "log.serialization_failed",
        "log.serialization_failed",
        "log.serialization_failed",
      ]);
      expect(stderrLines).toHaveLength(3);
      for (const raw of stderrLines) {
        const parsed = JSON.parse(raw);
        expect(parsed.event).toBe("log.serialization_failed");
        expect(parsed.reason).not.toContain("secret_mask_token");
        expect(parsed.reason).toContain("[REDACTED]");
      }

      logger.abandon();
      await logger.info("app.after_abandon", "should not notify or write");
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(seenEvents).toHaveLength(3);
      expect(stderrLines).toHaveLength(3);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("reports tightenOpenFilePermissions warning once and falls back to stderr without writing to unsecured logFile", async () => {
    const root = await makeTempDir();
    const logFile = join(root, "unsecured.jsonl");
    await writeFile(logFile, "existing-unsecured-entry\n", { encoding: "utf8", mode: 0o644 });

    const actualApiKeys = await vi.importActual<typeof import("../../src/node/api-keys.js")>(
      "../../src/node/api-keys.js",
    );
    tightenPermissionsMock.mockResolvedValue(
      "The file system did not restrict the log file to owner-only (0o600).",
    );

    const stderrLines: string[] = [];
    try {
      const logger = createSessionLogger({
        logFile,
        writeStderr: (line) => stderrLines.push(line),
      });

      await logger.info("app.first", "first record");
      await logger.warn("app.second", "second record");
      await logger.close();

      expect(tightenPermissionsMock).toHaveBeenCalledTimes(2);
      const parsedStderr = stderrLines.map((line) => JSON.parse(line));
      const warnings = parsedStderr.filter((entry) => entry.event === "log.write_failed");
      expect(warnings).toHaveLength(1);
      expect(warnings[0]?.reason).toContain("0o600");
      expect(parsedStderr.map((entry) => entry.event)).toEqual([
        "log.write_failed",
        "app.first",
        "app.second",
      ]);

      // Nothing was appended to the unsecured file on disk.
      expect(await readFile(logFile, "utf8")).toBe("existing-unsecured-entry\n");
    } finally {
      tightenPermissionsMock.mockImplementation((...args) =>
        actualApiKeys.tightenOpenFilePermissions(...args),
      );
    }
  });
});

describe("node/backup-store", () => {
  it("stores sharded blobs lazily, seeds prior manifests, re-creates missing blobs, masks AI secrets, and isolates errors", async () => {
    const root = await makeTempDir();
    const backupsDir = join(root, "backups");
    const onError = vi.fn();

    const store1 = createBackupStore({
      backupsDir,
      session: "20261209-010000-utc",
      onError,
    });
    expect(store1.manifestPath()).toBeNull();

    await store1.recordFile({ logicalPath: "notes/a.md", bytes: "hello world" });
    await store1.recordFile({ logicalPath: "notes/a.md", bytes: "hello world" }); // deduped

    await store1.recordAiExchange({
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      request: { headers: { "x-api-key": "sk-ant-secret-9999999" }, prompt: "hi" },
      response: { text: "ok" },
      secrets: ["custom-secret-99999"],
    });

    // Trigger per-entry error (missing file) without breaking subsequent writes
    await store1.recordFile({
      logicalPath: "missing.txt",
      filePath: join(root, "does-not-exist.txt"),
    });
    expect(onError).toHaveBeenCalledTimes(1);

    // Subsequent write still succeeds!
    const sourceFile = join(root, "real.txt");
    await writeFile(sourceFile, "streamed content", "utf8");
    const expectedSha = createHash("sha256").update("streamed content").digest("hex");
    await store1.recordFile({
      logicalPath: "real.txt",
      filePath: sourceFile,
      expectedSha256: expectedSha,
    });

    // Wrong expectedSha256 triggers ChangedFileError via onError
    await store1.recordFile({
      logicalPath: "real-changed.txt",
      filePath: sourceFile,
      expectedSha256: "0".repeat(64),
    });
    expect(onError).toHaveBeenCalledTimes(2);
    expect(onError.mock.calls[1]?.[0]).toBeInstanceOf(ChangedFileError);

    await store1.close({ drain: true });

    const manifest1 = (await readFile(store1.manifestPath()!, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(manifest1).toHaveLength(3); // notes/a.md once, ai_exchange once, real.txt once
    for (const entry of manifest1) {
      expect(typeof entry.time).toBe("string");
      expect(entry.ts).toBeUndefined();
    }
    expect(manifest1[1].kind).toBe("ai_exchange");
    expect(manifest1[1].provider).toBeUndefined();
    expect(manifest1[1].model).toBeUndefined();
    expect(manifest1[1].data).toEqual({
      provider: "anthropic",
      model: "claude-sonnet-4-6",
    });

    const aiBlob = await readFile(
      shardedBlobPath(store1.blobsDir, manifest1[1].sha256),
      "utf8",
    );
    expect(aiBlob).not.toContain("sk-ant-secret-9999999");
    expect(aiBlob).toContain("[REDACTED]");

    // Session 2 seeds prior manifest and skips duplicate unchanged file
    const store2 = createBackupStore({ backupsDir, session: "20261209-020000-utc" });
    await store2.recordFile({ logicalPath: "notes/a.md", bytes: "hello world" });
    expect(store2.manifestPath()).toBeNull();

    // If the blob was deleted externally, Session 2 re-creates it!
    const aSha = manifest1[0].sha256 as string;
    await rm(shardedBlobPath(store1.blobsDir, aSha));
    await store2.recordFile({ logicalPath: "notes/a.md", bytes: "hello world" });
    expect(store2.manifestPath()).not.toBeNull();
    expect(await readFile(shardedBlobPath(store2.blobsDir, aSha), "utf8")).toBe("hello world");

    await store2.close({ drain: false });
  });

  it("synchronously snapshots Uint8Array and AI exchange payloads before enqueuing", async () => {
    const root = await makeTempDir();
    const backupsDir = join(root, "backups");
    const store = createBackupStore({ backupsDir, session: "20261209-040000-utc" });

    const mutableBytes = new Uint8Array(Buffer.from("original-bytes"));
    const p1 = store.recordFile({ logicalPath: "buf.bin", bytes: mutableBytes });
    // Mutate caller buffer immediately after calling recordFile
    mutableBytes.fill(0x58);

    const mutableReq = { prompt: "original-prompt" };
    const mutableRes = { text: "original-response" };
    const p2 = store.recordAiExchange({
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      request: mutableReq,
      response: mutableRes,
    });
    // Mutate caller objects immediately after calling recordAiExchange
    mutableReq.prompt = "MUTATED";
    mutableRes.text = "MUTATED";

    await Promise.all([p1, p2]);
    await store.close({ drain: true });

    const manifest = (await readFile(store.manifestPath()!, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(manifest).toHaveLength(2);

    const fileBlob = await readFile(shardedBlobPath(store.blobsDir, manifest[0].sha256), "utf8");
    expect(fileBlob).toBe("original-bytes");

    const aiBlob = await readFile(shardedBlobPath(store.blobsDir, manifest[1].sha256), "utf8");
    expect(aiBlob).toContain("original-prompt");
    expect(aiBlob).toContain("original-response");
    expect(aiBlob).not.toContain("MUTATED");
  });
});
