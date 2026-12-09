import { chmod, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import {
  StorageRootVariableError,
  ensureStorageRoot,
  ensureStorageRootSync,
  expandEnvReferences,
  resolvePathFromHome,
  resolveStorageRoot,
  writeFileAtomic,
  writeFileAtomicSync,
} from "../../src/node/index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "appkit-node-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("node/storage-root", () => {
  it("expands $VAR, ${VAR}, %VAR%, and ~ in a single pass and rejects unset or empty env vars", () => {
    const env = { BASE: "/opt/data", SUB: "demo", TRICKY: "$SUB/%SUB%", EMPTY: "", BLANK: "   " };
    expect(expandEnvReferences("$BASE/${SUB}/%SUB%", env)).toBe("/opt/data/demo/demo");
    // Single-pass: $SUB and %SUB% inside $TRICKY are NOT re-expanded.
    expect(expandEnvReferences("$TRICKY", env)).toBe("$SUB/%SUB%");
    expect(() => expandEnvReferences("$MISSING/sub", env)).toThrow(StorageRootVariableError);
    expect(() => expandEnvReferences("$MISSING/sub", env)).toThrow(/unset environment variable/i);
    // Empty and whitespace-only env vars must throw rather than collapsing `${EMPTY}photos` -> `~/photos`.
    expect(() => expandEnvReferences("${EMPTY}photos", env)).toThrow(StorageRootVariableError);
    expect(() => expandEnvReferences("${BLANK}photos", env)).toThrow(StorageRootVariableError);
    expect(() =>
      resolveStorageRoot({
        appName: "demo",
        homeDirectory: "/home/alice",
        env: { DEMO_DATA_DIR: "${EMPTY}photos", EMPTY: "" },
      }),
    ).toThrow(/empty environment variable/i);

    expect(resolvePathFromHome("~/custom", "/home/alice", env)).toBe("/home/alice/custom");
    expect(resolvePathFromHome("relative/dir", "/home/alice", env)).toBe(
      "/home/alice/relative/dir",
    );
    expect(() => resolvePathFromHome("   ", "/home/alice", env)).toThrow();
  });

  it("resolves default ~/.<app> and <APP>_DATA_DIR overrides", () => {
    expect(
      resolveStorageRoot({
        appName: "mumbler",
        homeDirectory: "/home/alice",
        env: {},
      }),
    ).toBe("/home/alice/.mumbler");

    expect(
      resolveStorageRoot({
        appName: "mumbler",
        homeDirectory: "/home/alice",
        env: { MUMBLER_DATA_DIR: "~/alt-data" },
      }),
    ).toBe("/home/alice/alt-data");
  });

  it("creates and tightens POSIX 0o700 permissions on storage roots", async () => {
    const base = await makeTempDir();
    const targetAsync = join(base, "async-root");
    const res1 = await ensureStorageRoot(targetAsync);
    expect(res1.permissionWarning).toBeNull();
    if (process.platform !== "win32") {
      expect((await stat(targetAsync)).mode & 0o777).toBe(0o700);
      await chmod(targetAsync, 0o755);
      const tightened = await ensureStorageRoot(targetAsync);
      expect(tightened.permissionWarning).toBeNull();
      expect((await stat(targetAsync)).mode & 0o777).toBe(0o700);
    }

    const targetSync = join(base, "sync-root");
    const res2 = ensureStorageRootSync(targetSync);
    expect(res2.permissionWarning).toBeNull();
    if (process.platform !== "win32") {
      expect((await stat(targetSync)).mode & 0o777).toBe(0o700);
    }
  });
});

describe("node/atomic-file", () => {
  it("writes atomically, skips unchanged files, tightens mode, and leaves no temp files", async () => {
    const dir = await makeTempDir();
    const file = join(dir, "sub", "config.json");

    expect(await writeFileAtomic(file, '{"a":1}\n', { mode: 0o600 })).toBe(true);
    expect(await readFile(file, "utf8")).toBe('{"a":1}\n');
    expect(await writeFileAtomic(file, '{"a":1}\n', { mode: 0o600 })).toBe(false);

    if (process.platform !== "win32") {
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      // Unchanged content still tightens overly permissive mode
      await chmod(file, 0o644);
      expect(await writeFileAtomic(file, '{"a":1}\n', { mode: 0o600 })).toBe(false);
      expect((await stat(file)).mode & 0o777).toBe(0o600);

      // Preserves existing mode when `mode` is omitted
      expect(await writeFileAtomic(file, '{"a":2}\n')).toBe(true);
      expect((await stat(file)).mode & 0o777).toBe(0o600);
    }

    const entries = await readdir(join(dir, "sub"));
    expect(entries).toEqual(["config.json"]);
  });

  it("supports synchronous atomic writes and skip-if-unchanged", async () => {
    const dir = await makeTempDir();
    const file = join(dir, "sync.txt");

    expect(writeFileAtomicSync(file, "hello", { mode: 0o600 })).toBe(true);
    expect(writeFileAtomicSync(file, "hello", { mode: 0o600 })).toBe(false);
    expect(writeFileAtomicSync(file, "world")).toBe(true);
    expect(await readFile(file, "utf8")).toBe("world");
  });

  it("works inside worker_threads without calling set-umask", async () => {
    const dir = await makeTempDir();
    const target = join(dir, "worker-file.txt");
    const moduleUrl = pathToFileURL(join(process.cwd(), "dist/node/atomic-file.js")).href;

    await new Promise<void>((resolve, reject) => {
      const worker = new Worker(
        `
        import { workerData, parentPort } from "node:worker_threads";
        import { writeFileAtomic } from ${JSON.stringify(moduleUrl)};
        await writeFileAtomic(workerData.target, "from-worker");
        parentPort.postMessage("ok");
        `,
        { eval: true, workerData: { target } },
      );
      worker.once("message", () => resolve());
      worker.once("error", reject);
      worker.once("exit", (code) => {
        if (code !== 0) reject(new Error(`Worker exited with code ${code}`));
      });
    });

    expect(await readFile(target, "utf8")).toBe("from-worker");
  });
});
