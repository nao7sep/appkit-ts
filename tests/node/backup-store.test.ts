import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBackupStore } from "../../src/node/index.js";

const tempDirs: string[] = [];

function blobPath(blobsDir: string, sha256: string): string {
  return join(blobsDir, sha256.slice(0, 2), sha256);
}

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

    const aiBlob = JSON.parse(
      await readFile(blobPath(store.blobsDir, lines[1].sha256), "utf8"),
    );
    expect(aiBlob.endpoint).toBe("https://api.openai.com/v1/responses");
    expect(aiBlob.request).toEqual({ input: "hello" });
    expect(aiBlob.error.message).toBe("rate limited with [REDACTED]");
    expect(aiBlob.response).toBeUndefined();
  });

  it("normalizes valid caller timestamps to ISO-8601 UTC ms and rejects invalid timestamps", async () => {
    const root = await makeTempDir();
    const backupsDir = join(root, "backups");
    const store = createBackupStore({
      backupsDir,
      session: "20261209-050500-utc",
    });

    await store.recordFile({
      logicalPath: "docs/plus-zero.md",
      bytes: "a",
      time: "2026-12-09T04:30:00+00:00",
    });
    await store.recordAiExchange({
      provider: "openai",
      model: "gpt-6.2",
      time: "2026-12-09T13:32:05.007+09:00",
      request: { ok: true },
    });

    await expect(
      store.recordFile({
        logicalPath: "docs/invalid.md",
        bytes: "b",
        time: "not-a-valid-timestamp",
      }),
    ).rejects.toThrow(RangeError);
    await expect(
      store.recordAiExchange({
        provider: "openai",
        model: "gpt-6.2",
        time: new Date(Number.NaN),
        request: { ok: false },
      }),
    ).rejects.toThrow(RangeError);

    await store.close({ drain: true });

    const entries = (await readFile(store.manifestPath()!, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { time: string });

    expect(entries.map((entry) => entry.time)).toEqual([
      "2026-12-09T04:30:00.000Z",
      "2026-12-09T04:32:05.007Z",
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
      await readFile(blobPath(store.blobsDir, manifest.sha256), "utf8"),
    );
    expect(stored).toEqual({
      schema: "exchange/v1",
      request: { prompt: "summarize" },
      response: { text: "summary" },
      headers: { authorization: "Bearer [REDACTED]" },
    });
  });

  it("fails cleanly without persisting blob or manifest entry when expectedSha256 mismatches", async () => {
    const root = await makeTempDir();
    const backupsDir = join(root, "backups");
    const sourcePath = join(root, "payload.txt");
    await writeFile(sourcePath, "actual content", "utf8");
    const actualSha = createHash("sha256").update("actual content").digest("hex");
    const wrongSha = "0".repeat(64);
    const onError = vi.fn();

    const store = createBackupStore({
      backupsDir,
      session: "20261209-052000-utc",
      onError,
    });

    await store.recordFile({
      logicalPath: "docs/payload.txt",
      filePath: sourcePath,
      expectedSha256: wrongSha,
    });

    expect(onError).toHaveBeenCalledTimes(1);
    const [err, ctx] = onError.mock.calls[0]!;
    expect(ctx).toEqual({ kind: "file" });
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain(wrongSha);
    expect((err as Error).message).toContain(actualSha);
    expect(store.manifestPath()).toBeNull();
    expect(await readdir(store.blobsDir)).toEqual([]);

    // Subsequent valid write with matching expectedSha256 succeeds.
    await store.recordFile({
      logicalPath: "docs/payload.txt",
      filePath: sourcePath,
      expectedSha256: actualSha,
    });
    await store.close({ drain: true });

    const manifest = JSON.parse((await readFile(store.manifestPath()!, "utf8")).trim());
    expect(manifest.sha256).toBe(actualSha);
    expect(await readFile(blobPath(store.blobsDir, actualSha), "utf8")).toBe("actual content");
  });
});
