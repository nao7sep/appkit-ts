import { createHash } from "node:crypto";
import { mkdtemp, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ChangedFileError,
  createBackupStore,
  shardedBlobPath,
} from "../../src/node/index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "appkit-backup-store-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("node/backup-store conventions and extensions", () => {
  it("uses time (not ts), preserves caller timestamps, and nests ai_exchange metadata under data", async () => {
    const root = await makeTempDir();
    const backupsDir = join(root, "backups");
    const store = createBackupStore({
      backupsDir,
      session: "20261209-050000-utc",
      now: () => new Date("2026-12-09T05:00:00.000Z"),
    });

    const mutableDate = new Date("2026-12-09T04:30:00.123Z");
    const p1 = store.recordFile({
      logicalPath: "docs/note.md",
      bytes: "hello",
      time: mutableDate,
    });
    // Mutating the Date after enqueue must not change the recorded timestamp.
    mutableDate.setUTCFullYear(2000);

    const extraData: Record<string, unknown> = {
      cardId: "card-1",
      callId: "call-42",
      attempt: 2,
      durationMs: 850,
      note: "contains super-secret-token-xyz",
    };
    const p2 = store.recordAiExchange({
      provider: "openai",
      model: "gpt-6.2",
      operation: "check",
      time: "2026-12-09T04:31:00.456Z",
      endpoint: "https://api.openai.com/v1/responses",
      request: { input: "hello" },
      error: new Error("rate limited with super-secret-token-xyz"),
      data: extraData,
      secrets: ["super-secret-token-xyz"],
    });
    // Mutating extraData after enqueue must not affect the manifest entry.
    extraData.attempt = 999;

    await Promise.all([p1, p2]);
    await store.close({ drain: true });

    const lines = (await readFile(store.manifestPath()!, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines).toHaveLength(2);

    expect(lines[0]).toMatchObject({
      time: "2026-12-09T04:30:00.123Z",
      kind: "file",
      path: "docs/note.md",
    });
    expect(lines[0].ts).toBeUndefined();

    expect(lines[1]).toMatchObject({
      time: "2026-12-09T04:31:00.456Z",
      kind: "ai_exchange",
      data: {
        provider: "openai",
        model: "gpt-6.2",
        operation: "check",
        cardId: "card-1",
        callId: "call-42",
        attempt: 2,
        durationMs: 850,
        note: "contains [REDACTED]",
      },
    });
    expect(lines[1].ts).toBeUndefined();
    expect(lines[1].provider).toBeUndefined();
    expect(lines[1].model).toBeUndefined();
    expect(lines[1].operation).toBeUndefined();

    const aiBlob = JSON.parse(
      await readFile(shardedBlobPath(store.blobsDir, lines[1].sha256), "utf8"),
    );
    expect(aiBlob.endpoint).toBe("https://api.openai.com/v1/responses");
    expect(aiBlob.request).toEqual({ input: "hello" });
    expect(aiBlob.error.message).toBe("rate limited with [REDACTED]");
    expect(aiBlob.response).toBeUndefined();
  });

  it("normalizes caller string timestamps to canonical ISO-8601 UTC ms and falls back on invalid values", async () => {
    const root = await makeTempDir();
    const backupsDir = join(root, "backups");
    const fallbackNow = "2026-12-09T05:00:00.000Z";
    const store = createBackupStore({
      backupsDir,
      session: "20261209-050500-utc",
      now: () => new Date(fallbackNow),
    });

    await store.recordFile({
      logicalPath: "docs/plus-zero.md",
      bytes: "a",
      time: "2026-12-09T04:30:00+00:00",
    });
    await store.recordFile({
      logicalPath: "docs/seconds-only.md",
      bytes: "b",
      time: "2026-12-09T04:31:00Z",
    });
    await store.recordFile({
      logicalPath: "docs/invalid-str.md",
      bytes: "c",
      time: "not-a-valid-timestamp",
    });
    await store.recordFile({
      logicalPath: "docs/invalid-date.md",
      bytes: "d",
      time: new Date(Number.NaN),
    });
    await store.recordAiExchange({
      provider: "openai",
      model: "gpt-6.2",
      time: "2026-12-09T13:32:05.007+09:00",
      request: { ok: true },
    });
    await store.recordAiExchange({
      provider: "openai",
      model: "gpt-6.2",
      time: "garbage",
      request: { ok: false },
    });
    await store.close({ drain: true });

    const entries = (await readFile(store.manifestPath()!, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { time: string; path?: string; kind: string });

    expect(entries.map((entry) => entry.time)).toEqual([
      "2026-12-09T04:30:00.000Z",
      "2026-12-09T04:31:00.000Z",
      fallbackNow,
      fallbackNow,
      "2026-12-09T04:32:05.007Z",
      fallbackNow,
    ]);
  });

  it("stores ai_exchange payload directly without double-wrapping", async () => {
    const root = await makeTempDir();
    const backupsDir = join(root, "backups");
    const store = createBackupStore({ backupsDir, session: "20261209-051000-utc" });

    const fullRecord = {
      schema: "exchange/v1",
      request: { prompt: "summarize" },
      response: { text: "summary" },
      headers: { authorization: "Bearer raw-secret-token-12345" },
    };

    await store.recordAiExchange({
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      operation: "summarize",
      payload: fullRecord,
    });
    await store.close({ drain: true });

    const manifest = JSON.parse((await readFile(store.manifestPath()!, "utf8")).trim());
    expect(manifest.data).toEqual({
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      operation: "summarize",
    });

    const stored = JSON.parse(
      await readFile(shardedBlobPath(store.blobsDir, manifest.sha256), "utf8"),
    );
    expect(stored).toEqual({
      schema: "exchange/v1",
      request: { prompt: "summarize" },
      response: { text: "summary" },
      headers: { authorization: "Bearer [REDACTED]" },
    });
  });

  it("reads from a pinned fileHandle across unlink/replacement races and always closes it", async () => {
    const root = await makeTempDir();
    const backupsDir = join(root, "backups");
    const onError = vi.fn();
    const store = createBackupStore({
      backupsDir,
      session: "20261209-052000-utc",
      onError,
    });

    const audioPath = join(root, "recording.wav");
    await writeFile(audioPath, "pinned-original-audio", "utf8");
    const expectedSha = createHash("sha256").update("pinned-original-audio").digest("hex");

    const pinnedHandle = await open(audioPath, "r");
    // Simulate an atomic replacement + unlink race after the caller pinned the original inode.
    const replacementPath = join(root, "recording-replacement.tmp");
    await writeFile(replacementPath, "replaced-inode-later", "utf8");
    await rename(replacementPath, audioPath);
    await rm(audioPath);

    await store.recordFile({
      logicalPath: "recordings/take-1.wav",
      filePath: audioPath,
      fileHandle: pinnedHandle,
      expectedSha256: expectedSha,
    });

    // The handle must be closed after recordFile finishes.
    await expect(pinnedHandle.read(Buffer.alloc(1), 0, 1, 0)).rejects.toThrow();

    // Fast-path dedup with expectedSha256 skips reading the file when already backed up and closes handle.
    const dupSource = join(root, "dup.wav");
    await writeFile(dupSource, "other-content-not-even-read", "utf8");
    const dupHandle = await open(dupSource, "r");
    await store.recordFile({
      logicalPath: "recordings/take-1.wav",
      filePath: join(root, "nonexistent-should-not-be-opened.wav"),
      openHandle: dupHandle,
      expectedSha256: expectedSha,
    });
    expect(onError).not.toHaveBeenCalled();
    await expect(dupHandle.read(Buffer.alloc(1), 0, 1, 0)).rejects.toThrow();

    // If the blob was removed externally, expectedSha256 falls back to streaming and verifies hash!
    await rm(shardedBlobPath(store.blobsDir, expectedSha));
    await writeFile(audioPath, "wrong-bytes", "utf8");
    const mismatchHandle = await open(audioPath, "r");
    await store.recordFile({
      logicalPath: "recordings/take-1.wav",
      filePath: audioPath,
      fileHandle: mismatchHandle,
      expectedSha256: expectedSha,
    });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(ChangedFileError);
    await expect(mismatchHandle.read(Buffer.alloc(1), 0, 1, 0)).rejects.toThrow();

    // Re-create the original bytes and re-backup -> restores blob.
    await writeFile(audioPath, "pinned-original-audio", "utf8");
    await store.recordFile({
      logicalPath: "recordings/take-1.wav",
      filePath: audioPath,
      expectedSha256: expectedSha,
    });

    await store.close({ drain: true });

    expect(await readFile(shardedBlobPath(store.blobsDir, expectedSha), "utf8")).toBe(
      "pinned-original-audio",
    );
    const entries = (await readFile(store.manifestPath()!, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    // Initial backup + re-creation after blob deletion (deduped call wrote no line).
    expect(entries).toHaveLength(2);
  });

  it("closes pinned handles when recordFile is called after close or dropped on close({ drain: false })", async () => {
    const root = await makeTempDir();
    const backupsDir = join(root, "backups");
    const store = createBackupStore({ backupsDir, session: "20261209-053000-utc" });

    const fileA = join(root, "a.bin");
    const fileB = join(root, "b.bin");
    await writeFile(fileA, "aaa", "utf8");
    await writeFile(fileB, "bbb", "utf8");

    const h1 = await open(fileA, "r");
    const h2 = await open(fileB, "r");

    const p1 = store.recordFile({ logicalPath: "a.bin", fileHandle: h1 });
    const p2 = store.recordFile({ logicalPath: "b.bin", fileHandle: h2 });
    await store.close({ drain: false });
    await Promise.all([p1, p2]);

    // Closed store still closes any handle passed to recordFile.
    const h3 = await open(fileA, "r");
    await store.recordFile({ logicalPath: "c.bin", fileHandle: h3 });

    // Give fire-and-forget closeAll a microtask turn.
    await new Promise((r) => setTimeout(r, 20));
    await expect(h2.read(Buffer.alloc(1), 0, 1, 0)).rejects.toThrow();
    await expect(h3.read(Buffer.alloc(1), 0, 1, 0)).rejects.toThrow();
  });
});
