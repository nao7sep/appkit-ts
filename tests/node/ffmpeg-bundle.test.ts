import { chmod, mkdir, mkdtemp, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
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
  hasPeAmd64Header,
  renameWithRetry,
  renameWithRetrySync,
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
  entries: readonly {
    name: string;
    content: Buffer;
    method?: 0 | 8;
    symlink?: boolean;
  }[],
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
    cd.writeUInt16LE(entry.symlink ? (3 << 8) | 20 : 20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(dataBuf.length, 20);
    cd.writeUInt32LE(entry.content.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    if (entry.symlink) {
      cd.writeUInt32LE((0o120777 << 16) >>> 0, 38);
    }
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
  const buf = Buffer.alloc(32 + extra.length);
  // Little-endian 64-bit Mach-O magic (0xfeedfacf stored LE => 0xcffaedfe BE)
  buf.writeUInt32BE(0xcffaedfe, 0);
  buf.writeUInt32LE(0x0100000c, 4); // CPU_TYPE_ARM64
  buf.write(extra, 32, "utf8");
  return buf;
}

function fakeMachOX64(): Buffer {
  const buf = Buffer.alloc(32);
  buf.writeUInt32BE(0xcffaedfe, 0);
  buf.writeUInt32LE(0x01000007, 4); // CPU_TYPE_X86_64
  return buf;
}

function fakePeAmd64(extra = ""): Buffer {
  const buf = Buffer.alloc(128 + extra.length);
  buf[0] = 0x4d; // M
  buf[1] = 0x5a; // Z
  buf.writeUInt32LE(64, 60); // e_lfanew
  buf.write("PE\0\0", 64, "ascii");
  buf.writeUInt16LE(0x8664, 68); // IMAGE_FILE_MACHINE_AMD64
  buf.write(extra, 128, "utf8");
  return buf;
}

describe("ffmpeg-bundle", () => {
  it("pins pure-GPLv3 FFmpeg 9.1 for darwin-arm64 and win32-x64", () => {
    expect(FFMPEG_BUNDLE_VERSION).toBe("9.1");
    expect(FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffmpeg.license).toBe("GPL-3.0-or-later");
    expect(FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffmpeg.binarySha256).toMatch(/^[a-f0-9]{64}$/);
    expect(FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffprobe.license).toBe("GPL-3.0-or-later");
    expect(FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffprobe.binarySha256).toMatch(/^[a-f0-9]{64}$/);
    expect(FFMPEG_BUNDLE_MANIFEST["win32-x64"].ffmpeg.url).toContain("essentials_build.zip");
    expect(bundledBinaryFileName("ffmpeg", "darwin-arm64", "tauri-sidecar")).toBe(
      "ffmpeg-aarch64-apple-darwin",
    );
    expect(bundledBinaryFileName("ffmpeg", "win32-x64", "tauri-sidecar")).toBe(
      "ffmpeg-x86_64-pc-windows-msvc.exe",
    );
  });

  it("checks Mach-O ARM64 and PE AMD64 executable headers strictly", () => {
    expect(hasMachOArm64Slice(fakeMachOArm64())).toBe(true);
    expect(hasMachOArm64Slice(fakeMachOArm64().subarray(0, 8))).toBe(false);
    expect(hasMachOArm64Slice(fakeMachOX64())).toBe(false);
    expect(hasMachOArm64Slice(Buffer.from("not-a-macho"))).toBe(false);

    expect(hasPeAmd64Header(fakePeAmd64())).toBe(true);
    expect(hasPeAmd64Header(Buffer.from("MZshort"))).toBe(false);
  });

  it("requires positive GPLv3 evidence and rejects nonfree or LGPL/empty banners", () => {
    expect(() =>
      assertPureGplFfmpegOutput(
        "ffmpeg",
        "ffmpeg is free software; you can redistribute it under the GNU General Public License as published by the Free Software Foundation; either version 3",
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

    expect(() => assertPureGplFfmpegOutput("ffmpeg", "", "")).toThrow(/GPLv3/);
    expect(() =>
      assertPureGplFfmpegOutput("ffmpeg", "LGPL 2.1", "configuration: --enable-shared"),
    ).toThrow(/GPLv3/);
  });

  it("extracts stored and deflated ZIP entries safely and ignores traversal/symlink entries", () => {
    const zip = buildTestZip([
      { name: "../evil/ffmpeg", content: Buffer.from("bad"), method: 0 },
      { name: "link/bin/ffmpeg.exe", content: Buffer.from("/etc/passwd"), method: 0, symlink: true },
      { name: "ffmpeg-9.1-essentials/bin/ffmpeg.exe", content: Buffer.from("good-win"), method: 8 },
    ]);
    expect(extractZipEntryBySuffix(zip, "bin/ffmpeg.exe").toString("utf8")).toBe("good-win");
    expect(() => extractZipEntryBySuffix(zip, "ffmpeg")).toThrow(/does not contain/);
    expect(() => extractZipEntryBySuffix(Buffer.from("tiny"), "ffmpeg")).toThrow(/Invalid ZIP/);

    const emptyZip = buildTestZip([{ name: "empty.bin", content: Buffer.alloc(0), method: 8 }]);
    expect(extractZipEntryBySuffix(emptyZip, "empty.bin").byteLength).toBe(0);
  });

  it("refuses HTTP downgrades and enforces pinned archive size during download", async () => {
    const fakeRedirect: typeof fetch = async () =>
      new Response(null, { status: 302, headers: { location: "http://insecure.example/ffmpeg.zip" } });
    await expect(
      downloadHttpsArchive("https://example.com/start", { fetchImpl: fakeRedirect }),
    ).rejects.toThrow(/Refused redirect away from HTTPS/);

    const fakeOversized: typeof fetch = async () =>
      new Response(new Uint8Array(64), { status: 200 });
    await expect(
      downloadHttpsArchive("https://example.com/big.zip", {
        expectedBytes: 16,
        fetchImpl: fakeOversized,
      }),
    ).rejects.toThrow(/exceeded pinned size|size mismatch/i);
  });

  it("verifies staged binaries before publication so a rejected binary is never installed", async () => {
    const root = await makeTempDir();
    const destDir = join(root, "vendor", "ffmpeg");
    const cacheDir = join(root, "cache");
    const payload = fakeMachOArm64("bad-nonfree");
    const zip = buildTestZip([{ name: "ffmpeg", content: payload }]);
    const manifest = {
      "darwin-arm64": {
        ffmpeg: {
          ...FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffmpeg,
          url: "https://example.test/ffmpeg.zip",
          sha256: sha256Hex(zip),
          binarySha256: sha256Hex(payload),
          bytes: zip.byteLength,
        },
        ffprobe: FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffprobe,
      },
      "win32-x64": FFMPEG_BUNDLE_MANIFEST["win32-x64"],
    };

    const fakeFetch: typeof fetch = async () =>
      new Response(new Uint8Array(zip), { status: 200 });

    await expect(
      ensureBundledFfmpeg({
        destDir,
        cacheDir,
        platformKey: "darwin-arm64",
        tools: ["ffmpeg"],
        manifest,
        fetchImpl: fakeFetch,
        verifyBinary: async () => {
          throw new Error("Refusing bundled ffmpeg: nonfree");
        },
      }),
    ).rejects.toThrow(/nonfree/);

    expect(() =>
      resolveBundledFfmpegBinary("ffmpeg", {
        searchDirs: [destDir],
        platform: "darwin",
      }),
    ).toThrow(/not found/);
  });

  it("downloads, verifies SHA-256, caches, detects tampered binaries, and skips when pinned", async () => {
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
          binarySha256: sha256Hex(ffmpegPayload),
          bytes: ffmpegZip.byteLength,
        },
        ffprobe: {
          ...FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffprobe,
          url: "https://example.test/ffprobe.zip",
          sha256: sha256Hex(ffprobeZip),
          binarySha256: sha256Hex(ffprobePayload),
          bytes: ffprobeZip.byteLength,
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
    expect(first.verified).toBe(true);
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

    // Modifying an installed binary invalidates the cache hit and restores it from archive cache.
    await writeFile(first.paths.ffmpeg!, Buffer.from("tampered"));
    const repaired = await ensureBundledFfmpeg({
      destDir,
      cacheDir,
      platformKey: "darwin-arm64",
      tools: ["ffmpeg", "ffprobe"],
      manifest: testManifest,
      fetchImpl: fakeFetch,
      verifyBinary: async () => {},
    });
    expect(repaired.cached).toBe(false);
    expect(fetchCount).toBe(2);
    expect((await readFile(first.paths.ffmpeg!)).equals(ffmpegPayload)).toBe(true);

    // Tampered binary + matching tampered PINNED is still rejected because binarySha256
    // is anchored in the trusted manifest, not read from PINNED.
    const evilBytes = fakeMachOArm64("evil-replaced-binary");
    await writeFile(first.paths.ffmpeg!, evilBytes, { mode: 0o755 });
    const markerPath = join(destDir, "PINNED");
    const markerBefore = await readFile(markerPath, "utf8");
    const tamperedMarker = markerBefore.replace(
      `binary.ffmpeg=${sha256Hex(ffmpegPayload)}`,
      `binary.ffmpeg=${sha256Hex(evilBytes)}`,
    );
    await writeFile(markerPath, tamperedMarker, "utf8");

    let reVerifiedEvilCheck = false;
    const restoredFromTamperedPinned = await ensureBundledFfmpeg({
      destDir,
      cacheDir,
      platformKey: "darwin-arm64",
      tools: ["ffmpeg", "ffprobe"],
      manifest: testManifest,
      fetchImpl: fakeFetch,
      verifyBinary: async () => {
        reVerifiedEvilCheck = true;
      },
    });
    expect(restoredFromTamperedPinned.cached).toBe(false);
    expect(reVerifiedEvilCheck).toBe(true);
    expect((await readFile(first.paths.ffmpeg!)).equals(ffmpegPayload)).toBe(true);

    // Runtime resolver finds the bundled binary deterministically and ignores directories.
    const dirCollision = join(root, "dir-collision");
    await mkdir(join(dirCollision, "ffmpeg"), { recursive: true });
    const resolved = resolveBundledFfmpegBinary("ffmpeg", {
      searchDirs: [dirCollision, ...standardBundledFfmpegSearchDirs({ appRoot: root })],
      platform: "darwin",
    });
    expect(resolved).toBe(join(destDir, "ffmpeg"));
  });

  it("requires verified cache archive and host probe when binarySha256 is not pinned", async () => {
    const root = await makeTempDir();
    const destDir = join(root, "vendor", "ffmpeg");
    const cacheDir = join(root, "cache");
    const ffmpegPayload = fakeMachOArm64("unpinned-ffmpeg-9.1");
    const ffmpegZip = buildTestZip([{ name: "ffmpeg", content: ffmpegPayload }]);
    const unpinnedManifest = {
      "darwin-arm64": {
        ffmpeg: {
          ...FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffmpeg,
          url: "https://example.test/unpinned-ffmpeg.zip",
          sha256: sha256Hex(ffmpegZip),
          binarySha256: undefined,
          bytes: ffmpegZip.byteLength,
        },
        ffprobe: FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffprobe,
      },
      "win32-x64": FFMPEG_BUNDLE_MANIFEST["win32-x64"],
    };

    let fetchCount = 0;
    const fakeFetch: typeof fetch = async () => {
      fetchCount += 1;
      return new Response(new Uint8Array(ffmpegZip), { status: 200 });
    };

    let verifyCalls = 0;
    await ensureBundledFfmpeg({
      destDir,
      cacheDir,
      platformKey: "darwin-arm64",
      tools: ["ffmpeg"],
      manifest: unpinnedManifest,
      fetchImpl: fakeFetch,
      verifyBinary: async () => {
        verifyCalls += 1;
      },
    });
    expect(fetchCount).toBe(1);
    expect(verifyCalls).toBe(1);

    // Even with valid PINNED, unpinned binarySha256 still re-runs host verification against
    // the verified archive cache rather than trusting verified=true in PINNED.
    const second = await ensureBundledFfmpeg({
      destDir,
      cacheDir,
      platformKey: "darwin-arm64",
      tools: ["ffmpeg"],
      manifest: unpinnedManifest,
      fetchImpl: fakeFetch,
      verifyBinary: async () => {
        verifyCalls += 1;
      },
    });
    expect(second.cached).toBe(true);
    expect(second.verified).toBe(true);
    expect(fetchCount).toBe(1);
    expect(verifyCalls).toBe(2);

    // Tampered binary + matching tampered PINNED is rejected against the cached archive.
    const tampered = fakeMachOArm64("tampered-unpinned");
    await writeFile(second.paths.ffmpeg!, tampered, { mode: 0o755 });
    const markerPath = join(destDir, "PINNED");
    await writeFile(
      markerPath,
      (await readFile(markerPath, "utf8")).replace(
        `binary.ffmpeg=${sha256Hex(ffmpegPayload)}`,
        `binary.ffmpeg=${sha256Hex(tampered)}`,
      ),
      "utf8",
    );
    const repaired = await ensureBundledFfmpeg({
      destDir,
      cacheDir,
      platformKey: "darwin-arm64",
      tools: ["ffmpeg"],
      manifest: unpinnedManifest,
      fetchImpl: fakeFetch,
      verifyBinary: async () => {
        verifyCalls += 1;
      },
    });
    expect(repaired.cached).toBe(false);
    expect((await readFile(second.paths.ffmpeg!)).equals(ffmpegPayload)).toBe(true);
    expect(fetchCount).toBe(1);

    // Missing archive in cacheDir invalidates fast path and re-downloads.
    await rm(join(cacheDir, `${sha256Hex(ffmpegZip)}.zip`));
    const refetched = await ensureBundledFfmpeg({
      destDir,
      cacheDir,
      platformKey: "darwin-arm64",
      tools: ["ffmpeg"],
      manifest: unpinnedManifest,
      fetchImpl: fakeFetch,
      verifyBinary: async () => {
        verifyCalls += 1;
      },
    });
    expect(refetched.cached).toBe(false);
    expect(fetchCount).toBe(2);
  });

  it("sweeps leftover temp files on startup and clears PINNED + partial binaries on publish failure", async () => {
    const root = await makeTempDir();
    const destDir = join(root, "vendor", "ffmpeg");
    const cacheDir = join(root, "cache");
    const ffmpegPayload = fakeMachOArm64("ffmpeg-partial");
    const ffprobePayload = fakeMachOArm64("ffprobe-partial");
    const ffmpegZip = buildTestZip([{ name: "ffmpeg", content: ffmpegPayload }]);
    const ffprobeZip = buildTestZip([{ name: "ffprobe", content: ffprobePayload }]);
    const manifest = {
      "darwin-arm64": {
        ffmpeg: {
          ...FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffmpeg,
          url: "https://example.test/ffmpeg.zip",
          sha256: sha256Hex(ffmpegZip),
          binarySha256: sha256Hex(ffmpegPayload),
          bytes: ffmpegZip.byteLength,
        },
        ffprobe: {
          ...FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffprobe,
          url: "https://example.test/ffprobe.zip",
          sha256: sha256Hex(ffprobeZip),
          binarySha256: sha256Hex(ffprobePayload),
          bytes: ffprobeZip.byteLength,
        },
      },
      "win32-x64": FFMPEG_BUNDLE_MANIFEST["win32-x64"],
    };
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("ffmpeg.zip")) {
        return new Response(new Uint8Array(ffmpegZip), { status: 200 });
      }
      return new Response(new Uint8Array(ffprobeZip), { status: 200 });
    };

    // First install succeeds cleanly; then plant a leftover .tmp file and confirm startup sweep removes it.
    await ensureBundledFfmpeg({
      destDir,
      cacheDir,
      platformKey: "darwin-arm64",
      tools: ["ffmpeg"],
      manifest,
      fetchImpl: fakeFetch,
      verifyBinary: async () => {},
    });
    const strayTemp = join(destDir, "ffmpeg.0123456789abcdef.tmp");
    await writeFile(strayTemp, "leftover", "utf8");
    const cachedHit = await ensureBundledFfmpeg({
      destDir,
      cacheDir,
      platformKey: "darwin-arm64",
      tools: ["ffmpeg"],
      manifest,
      fetchImpl: fakeFetch,
      verifyBinary: async () => {},
    });
    expect(cachedHit.cached).toBe(true);
    expect(await readdir(destDir)).not.toContain("ffmpeg.0123456789abcdef.tmp");

    // Simulate second-binary publish failure after first binary (ffmpeg) is renamed into place:
    // replace ffprobe destination with a directory so rename(staged, ffprobe) fails.
    await mkdir(join(destDir, "ffprobe", "nested"), { recursive: true });
    await expect(
      ensureBundledFfmpeg({
        destDir,
        cacheDir,
        platformKey: "darwin-arm64",
        tools: ["ffmpeg", "ffprobe"],
        manifest,
        fetchImpl: fakeFetch,
        verifyBinary: async () => {},
      }),
    ).rejects.toThrow();

    const remainingEntries = await readdir(destDir);
    expect(remainingEntries).not.toContain("PINNED");
    expect(remainingEntries).not.toContain("ffmpeg");
    expect(remainingEntries.some((entry) => entry.endsWith(".tmp"))).toBe(false);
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
        manifest: {
          "darwin-arm64": {
            ffmpeg: {
              ...FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffmpeg,
              bytes: zip.byteLength,
            },
            ffprobe: FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffprobe,
          },
          "win32-x64": FFMPEG_BUNDLE_MANIFEST["win32-x64"],
        },
        fetchImpl: fakeFetch,
        verifyBinary: async () => {},
      }),
    ).rejects.toThrow(/SHA-256 mismatch/);
  });
});

describe("node enhancements (renameWithRetry, tightenOpenFilePermissions, logger extensions)", () => {
  it("retries transient Windows rename errors and rethrows after max attempts", async () => {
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

    let syncAttempts = 0;
    expect(() =>
      renameWithRetrySync("a", "b", {
        platform: "win32",
        renameImpl: (() => {
          syncAttempts += 1;
          const err = new Error("locked") as NodeJS.ErrnoException;
          err.code = "EPERM";
          throw err;
        }) as typeof import("node:fs").renameSync,
      }),
    ).toThrow(/locked/);
    expect(syncAttempts).toBe(5);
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

  it("isolates throwing onLog hooks, ignores blank logFile, and tightens existing logFile mode", async () => {
    const root = await makeTempDir();
    const logFile = join(root, "logs", "custom.jsonl");
    const entries: Record<string, unknown>[] = [];
    const logger = createSessionLogger({
      logFile,
      debugEnabled: false,
      onLog: (entry) => {
        entries.push(entry);
        throw new Error("hook exploded");
      },
    });
    logger.maskSecret("super-secret-value");
    expect(logger.getSecrets()).toEqual(["super-secret-value"]);
    expect(logger.logFilePath()).toBe(logFile);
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

    // Existing permissive log file is tightened to 0o600 on POSIX.
    if (process.platform !== "win32") {
      await chmod(logFile, 0o644);
      const logger2 = createSessionLogger({ logFile });
      await logger2.info("test.tighten", "hello");
      await logger2.close();
      const info = await stat(logFile);
      expect(info.mode & 0o777).toBe(0o600);
    }

    // Blank logFile falls back to stderr without writing to ".".
    const stderrLines: string[] = [];
    const stderrLogger = createSessionLogger({
      logFile: "   ",
      writeStderr: (line) => stderrLines.push(line),
    });
    expect(stderrLogger.logFilePath()).toBeNull();
    await stderrLogger.info("test.stderr", "ok");
    expect(stderrLines).toHaveLength(1);
  });
});
