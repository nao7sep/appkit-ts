import { createHash } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createBackupStore,
  createSessionLogger,
} from "../../src/node/index.js";

const tempDirs: string[] = [];

function blobPath(blobsDir: string, sha256: string): string {
  return join(blobsDir, sha256.slice(0, 2), sha256);
}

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
    expect(firstRecord.message).toBe("Started with [REDACTED]");
    expect(firstRecord.data.authorization).toBe("Bearer [REDACTED]");

    const fallbackRecord = JSON.parse(lines[1]!);
    expect(fallbackRecord.time).toBe("2026-12-09T01:02:03.000Z");
    expect(fallbackRecord.event).toBe("log.serialization_failed");
    expect(fallbackRecord.reason).not.toContain("my-runtime-secret-token");
  });

  it("isolates transient file-write errors and tightens fixed logFile permissions on first open", async () => {
    const root = await makeTempDir();
    const blockedPath = join(root, "logs-blocked");
    await writeFile(blockedPath, "blocker", "utf8");

    const stderrLines: string[] = [];
    const logger = createSessionLogger({
      logsDir: blockedPath,
      session: "20261209-030000-utc",
      writeStderr: (line) => stderrLines.push(line),
    });

    await logger.info("app.first", "fails to disk");
    expect(logger.logFilePath()).toBeNull();
    expect(stderrLines.some((l) => JSON.parse(l).event === "log.write_failed")).toBe(true);
    expect(stderrLines.some((l) => JSON.parse(l).event === "app.first")).toBe(true);

    // Clear the blocker: subsequent log entries succeed on disk.
    await rm(blockedPath);
    await logger.info("app.recovered", "back on disk");
    await logger.close();

    expect(logger.logFilePath()).not.toBeNull();
    const diskContent = await readFile(logger.logFilePath()!, "utf8");
    expect(JSON.parse(diskContent.trim()).event).toBe("app.recovered");

    // Fixed logFile tightens permissive mode to 0o600 even after external rotation/chmod, and supports abandon().
    const fixedLog = join(root, "fixed.jsonl");
    await writeFile(fixedLog, "", { encoding: "utf8", mode: 0o644 });
    if (process.platform !== "win32") {
      await chmod(fixedLog, 0o644);
    }
    const fixedLogger = createSessionLogger({ logFile: fixedLog });
    await fixedLogger.info("app.one", "line one");
    if (process.platform !== "win32") {
      expect((await stat(fixedLog)).mode & 0o777).toBe(0o600);
      await chmod(fixedLog, 0o644);
    }
    await fixedLogger.info("app.two", "line two");
    fixedLogger.abandon();
    await fixedLogger.info("app.dropped", "ignored after abandon");
    if (process.platform !== "win32") {
      expect((await stat(fixedLog)).mode & 0o777).toBe(0o600);
    }
    const fixedLines = (await readFile(fixedLog, "utf8")).trim().split("\n");
    expect(fixedLines).toHaveLength(2);

    // Sync/async throwing onLog hooks do not disrupt writes, and custom maskMessage runs on fallback paths.
    const hookStderr: string[] = [];
    const hookLogger = createSessionLogger({
      logsDir: null,
      writeStderr: (line) => hookStderr.push(line),
      maskMessage: (msg) => msg.replaceAll("CUSTOM_SECRET", "[CUSTOM]"),
      onLog: () => Promise.reject(new Error("async hook failure")),
    });
    const hostile = {
      get boom(): string {
        throw new Error("boom CUSTOM_SECRET");
      },
    };
    await expect(hookLogger.info("app.mask", "ok", { hostile })).resolves.toBeUndefined();
    expect(JSON.parse(hookStderr[0]!).reason).toContain("[CUSTOM]");
    expect(JSON.parse(hookStderr[0]!).reason).not.toContain("CUSTOM_SECRET");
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

    // Subsequent file-path write still succeeds
    const sourceFile = join(root, "real.txt");
    await writeFile(sourceFile, "streamed content", "utf8");
    const expectedSha = createHash("sha256").update("streamed content").digest("hex");
    await store1.recordFile({
      logicalPath: "real.txt",
      filePath: sourceFile,
      expectedSha256: expectedSha,
    });

    await store1.close({ drain: true });

    const manifest1 = (await readFile(store1.manifestPath()!, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(manifest1).toHaveLength(3);
    expect(manifest1[1].kind).toBe("ai_exchange");
    expect(manifest1[1].data).toEqual({
      provider: "anthropic",
      model: "claude-sonnet-4-6",
    });

    const aiBlob = await readFile(blobPath(store1.blobsDir, manifest1[1].sha256), "utf8");
    expect(aiBlob).not.toContain("sk-ant-secret-9999999");
    expect(aiBlob).toContain("[REDACTED]");

    // Session 2 seeds prior manifest and skips duplicate unchanged file
    const store2 = createBackupStore({ backupsDir, session: "20261209-020000-utc" });
    await store2.recordFile({ logicalPath: "notes/a.md", bytes: "hello world" });
    expect(store2.manifestPath()).toBeNull();

    // If the blob was deleted externally, Session 2 re-creates it
    const aSha = manifest1[0].sha256 as string;
    await rm(blobPath(store1.blobsDir, aSha));
    await store2.recordFile({ logicalPath: "notes/a.md", bytes: "hello world" });
    expect(store2.manifestPath()).not.toBeNull();
    expect(await readFile(blobPath(store2.blobsDir, aSha), "utf8")).toBe("hello world");

    await store2.close({ drain: false });
  });

  it("synchronously snapshots Uint8Array and AI exchange payloads before enqueuing", async () => {
    const root = await makeTempDir();
    const backupsDir = join(root, "backups");
    const store = createBackupStore({ backupsDir, session: "20261209-040000-utc" });

    const mutableBytes = new Uint8Array(Buffer.from("original-bytes"));
    const p1 = store.recordFile({ logicalPath: "buf.bin", bytes: mutableBytes });
    mutableBytes.fill(0x58);

    const mutableReq = { prompt: "original-prompt" };
    const mutableRes = { text: "original-response" };
    const p2 = store.recordAiExchange({
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      request: mutableReq,
      response: mutableRes,
    });
    mutableReq.prompt = "MUTATED";
    mutableRes.text = "MUTATED";

    await Promise.all([p1, p2]);
    await store.close({ drain: true });

    const manifest = (await readFile(store.manifestPath()!, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(manifest).toHaveLength(2);

    expect(await readFile(blobPath(store.blobsDir, manifest[0].sha256), "utf8")).toBe(
      "original-bytes",
    );
    const aiBlob = await readFile(blobPath(store.blobsDir, manifest[1].sha256), "utf8");
    expect(aiBlob).toContain("original-prompt");
    expect(aiBlob).toContain("original-response");
    expect(aiBlob).not.toContain("MUTATED");
  });
});
