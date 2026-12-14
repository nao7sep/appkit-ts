import { mkdtemp, open, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  FFMPEG_BUNDLE_MANIFEST,
  FFMPEG_BUNDLE_VERSION,
  assertPureGplFfmpegOutput,
  bundledBinaryFileName,
  createSessionLogger,
  downloadHttpsArchive,
  ensureBundledFfmpeg,
  extractZipEntryBySuffix,
  hasMachOArm64Slice,
  renameWithRetry,
  resolveBundledFfmpegBinary,
  sha256Hex,
  standardBundledFfmpegSearchDirs,
  tightenOpenFilePermissions,
} from "../../src/node/index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "appkit-ffmpeg-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

/** Build a minimal valid ZIP archive with stored (0) or deflated (8) entries. */
function buildTestZip(
  entries: readonly { name: string; content: Buffer; method?: 0 | 8 }[],
): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const method = entry.method ?? 8;
    const nameBuf = Buffer.from(entry.name, "utf8");
    const dataBuf =
      method === 8 ? deflateRawSync(entry.content) : Buffer.from(entry.content);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(entry.content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    localParts.push(local, dataBuf);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(dataBuf.length, 20);
    cd.writeUInt32LE(entry.content.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);
    cdParts.push(cd);

    offset += local.length + dataBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function fakeMachOArm64(extra = ""): Buffer {
  const buf = Buffer.alloc(16 + extra.length);
  // Little-endian 64-bit Mach-O magic (0xfeedfacf stored LE => 0xcffaedfe BE)
  buf.writeUInt32BE(0xcffaedfe, 0);
  buf.writeUInt32LE(0x0100000c, 4); // CPU_TYPE_ARM64
  buf.write(extra, 16, "utf8");
  return buf;
}

function fakeMachOX64(): Buffer {
  const buf = Buffer.alloc(16);
  buf.writeUInt32BE(0xcffaedfe, 0);
  buf.writeUInt32LE(0x01000007, 4); // CPU_TYPE_X86_64
  return buf;
}

describe("ffmpeg-bundle", () => {
  it("pins pure-GPLv3 FFmpeg 9.1 for darwin-arm64 and win32-x64", () => {
    expect(FFMPEG_BUNDLE_VERSION).toBe("9.1");
    expect(FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffmpeg.license).toBe("GPL-3.0-or-later");
    expect(FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffprobe.license).toBe("GPL-3.0-or-later");
    expect(FFMPEG_BUNDLE_MANIFEST["win32-x64"].ffmpeg.url).toContain("essentials_build.zip");
    expect(bundledBinaryFileName("ffmpeg", "darwin-arm64", "tauri-sidecar")).toBe(
      "ffmpeg-aarch64-apple-darwin",
    );
    expect(bundledBinaryFileName("ffmpeg", "win32-x64", "tauri-sidecar")).toBe(
      "ffmpeg-x86_64-pc-windows-msvc.exe",
    );
  });

  it("checks Mach-O ARM64 slice and rejects x86_64-only binaries", () => {
    expect(hasMachOArm64Slice(fakeMachOArm64())).toBe(true);
    expect(hasMachOArm64Slice(fakeMachOX64())).toBe(false);
    expect(hasMachOArm64Slice(Buffer.from("not-a-macho"))).toBe(false);
  });

  it("rejects nonfree FFmpeg license banners and accepts pure GPLv3", () => {
    expect(() =>
      assertPureGplFfmpegOutput(
        "ffmpeg",
        "ffmpeg is free software; you can redistribute it under GPL v3",
        "configuration: --enable-gpl --enable-version3",
      ),
    ).not.toThrow();

    expect(() =>
      assertPureGplFfmpegOutput(
        "ffmpeg",
        "This version of ffmpeg has nonfree parts compiled in. Therefore it is not legally redistributable.",
        "configuration: --enable-gpl --enable-nonfree",
      ),
    ).toThrow(/nonfree/i);
  });

  it("extracts stored and deflated ZIP entries safely and ignores traversal paths", () => {
    const zip = buildTestZip([
      { name: "../evil/ffmpeg", content: Buffer.from("bad"), method: 0 },
      { name: "ffmpeg-9.1-essentials/bin/ffmpeg.exe", content: Buffer.from("good-win"), method: 8 },
    ]);
    expect(extractZipEntryBySuffix(zip, "bin/ffmpeg.exe").toString("utf8")).toBe("good-win");
    expect(() => extractZipEntryBySuffix(zip, "ffmpeg")).toThrow(/does not contain/);
  });

  it("refuses HTTP downgrades during redirect chains", async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(null, { status: 302, headers: { location: "http://insecure.example/ffmpeg.zip" } });
    await expect(
      downloadHttpsArchive("https://example.com/start", { fetchImpl: fakeFetch }),
    ).rejects.toThrow(/Refused redirect away from HTTPS/);
  });

  it("downloads, verifies SHA-256, caches, extracts, verifies nonfree, and skips when pinned", async () => {
    const root = await makeTempDir();
    const destDir = join(root, "vendor", "ffmpeg");
    const cacheDir = join(root, "cache");

    const ffmpegPayload = fakeMachOArm64("ffmpeg-9.1");
    const ffprobePayload = fakeMachOArm64("ffprobe-9.1");
    const ffmpegZip = buildTestZip([{ name: "ffmpeg", content: ffmpegPayload }]);
    const ffprobeZip = buildTestZip([{ name: "ffprobe", content: ffprobePayload }]);

    const testManifest = {
      "darwin-arm64": {
        ffmpeg: {
          ...FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffmpeg,
          url: "https://example.test/ffmpeg.zip",
          sha256: sha256Hex(ffmpegZip),
        },
        ffprobe: {
          ...FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffprobe,
          url: "https://example.test/ffprobe.zip",
          sha256: sha256Hex(ffprobeZip),
        },
      },
      "win32-x64": FFMPEG_BUNDLE_MANIFEST["win32-x64"],
    };

    let fetchCount = 0;
    const fakeFetch: typeof fetch = async (input) => {
      fetchCount += 1;
      const url = String(input);
      if (url === "https://example.test/ffmpeg.zip") {
        return new Response(new Uint8Array(ffmpegZip), { status: 200 });
      }
      if (url === "https://example.test/ffprobe.zip") {
        return new Response(new Uint8Array(ffprobeZip), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const verified: string[] = [];
    const first = await ensureBundledFfmpeg({
      destDir,
      cacheDir,
      platformKey: "darwin-arm64",
      tools: ["ffmpeg", "ffprobe"],
      manifest: testManifest,
      fetchImpl: fakeFetch,
      verifyBinary: async (_p, tool) => {
        verified.push(tool);
      },
    });
    expect(first.cached).toBe(false);
    expect(fetchCount).toBe(2);
    expect(verified).toEqual(["ffmpeg", "ffprobe"]);
    expect((await readFile(first.paths.ffmpeg!)).equals(ffmpegPayload)).toBe(true);
    expect((await readFile(first.paths.ffprobe!)).equals(ffprobePayload)).toBe(true);

    // Second call with same destDir is an instant pinned no-op.
    const second = await ensureBundledFfmpeg({
      destDir,
      cacheDir,
      platformKey: "darwin-arm64",
      tools: ["ffmpeg", "ffprobe"],
      manifest: testManifest,
      fetchImpl: fakeFetch,
      verifyBinary: async () => {
        throw new Error("should not re-verify cached pinned install");
      },
    });
    expect(second.cached).toBe(true);
    expect(fetchCount).toBe(2);

    // A second product directory reuses the shared archive cache with zero extra downloads.
    const destDir2 = join(root, "other-app", "ffmpeg");
    const third = await ensureBundledFfmpeg({
      destDir: destDir2,
      cacheDir,
      platformKey: "darwin-arm64",
      tools: ["ffmpeg"],
      manifest: testManifest,
      fetchImpl: fakeFetch,
      verifyBinary: async () => {},
    });
    expect(third.cached).toBe(false);
    expect(fetchCount).toBe(2);

    // Runtime resolver finds the bundled binary deterministically.
    const resolved = resolveBundledFfmpegBinary("ffmpeg", {
      searchDirs: standardBundledFfmpegSearchDirs({ appRoot: root }),
      platform: "darwin",
    });
    expect(resolved).toBe(join(destDir, "ffmpeg"));
  });

  it("rejects mismatched SHA-256 digests", async () => {
    const root = await makeTempDir();
    const zip = buildTestZip([{ name: "ffmpeg", content: fakeMachOArm64() }]);
    const fakeFetch: typeof fetch = async () =>
      new Response(new Uint8Array(zip), { status: 200 });

    await expect(
      ensureBundledFfmpeg({
        destDir: join(root, "out"),
        cacheDir: join(root, "cache"),
        platformKey: "darwin-arm64",
        tools: ["ffmpeg"],
        fetchImpl: fakeFetch,
        verifyBinary: async () => {},
      }),
    ).rejects.toThrow(/SHA-256 mismatch/);
  });
});

describe("node enhancements (renameWithRetry, tightenOpenFilePermissions, logger extensions)", () => {
  it("retries transient Windows rename errors and succeeds", async () => {
    let attempts = 0;
    await renameWithRetry("a", "b", {
      platform: "win32",
      renameImpl: (async () => {
        attempts += 1;
        if (attempts < 3) {
          const err = new Error("busy") as NodeJS.ErrnoException;
          err.code = "EBUSY";
          throw err;
        }
      }) as typeof import("node:fs/promises").rename,
    });
    expect(attempts).toBe(3);
  });

  it("tightens loose POSIX permissions on an already-open FileHandle", async () => {
    if (process.platform === "win32") return;
    const root = await makeTempDir();
    const secretFile = join(root, "secret.json");
    const handle = await open(secretFile, "wx", 0o644);
    try {
      await handle.chmod(0o644);
      const warning = await tightenOpenFilePermissions(handle, "credentials file");
      expect(warning).toBeNull();
      const info = await stat(secretFile);
      expect(info.mode & 0o777).toBe(0o600);
    } finally {
      await handle.close();
    }
  });

  it("supports fixed logFile, debugEnabled=false, onLog hook, and flush()", async () => {
    const root = await makeTempDir();
    const logFile = join(root, "logs", "custom.jsonl");
    const entries: Record<string, unknown>[] = [];
    const logger = createSessionLogger({
      logFile,
      debugEnabled: false,
      onLog: (entry) => entries.push(entry),
    });
    logger.maskSecret("super-secret-value");
    expect(logger.getSecrets()).toEqual(["super-secret-value"]);
    await logger.debug("test.debug", "ignored");
    await logger.info("test.info", "contains super-secret-value");
    await logger.flush();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.event).toBe("test.info");
    expect(entries[0]?.message).toBe("contains [REDACTED]");
    const disk = await readFile(logFile, "utf8");
    expect(disk).toContain("test.info");
    expect(disk).not.toContain("super-secret-value");
    await logger.close();
  });
});
