import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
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
    await logger2.warn("app.second", "Second instance");
    expect(logger2.logFilePath()).toBe(join(logsDir, "20261209-010203-utc-2.jsonl"));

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
    expect(firstRecord.message).toBe("Started with [REDACTED]");
    expect(firstRecord.data.authorization).toBe("Bearer [REDACTED]");

    const fallbackRecord = JSON.parse(lines[1]!);
    expect(fallbackRecord.event).toBe("log.serialization_failed");
    expect(fallbackRecord.reason).not.toContain("my-runtime-secret-token");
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
});
