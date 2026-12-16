import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FFMPEG_BUNDLE_MANIFEST,
  FFMPEG_BUNDLE_VERSION,
  currentFfmpegPlatformKey,
  ensureBundledFfmpeg,
  resolveBundledFfmpegBinary,
  sha256Hex,
  standardBundledFfmpegSearchDirs,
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

describe("ffmpeg-bundle", () => {
  it("pins pure-GPLv3 FFmpeg metadata for supported platforms", () => {
    expect(FFMPEG_BUNDLE_VERSION).toBe("9.1");
    expect(FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffmpeg.license).toBe("GPL-3.0-or-later");
    expect(FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffmpeg.binarySha256).toMatch(/^[a-f0-9]{64}$/);
    expect(FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffprobe.license).toBe("GPL-3.0-or-later");
    expect(FFMPEG_BUNDLE_MANIFEST["darwin-arm64"].ffprobe.binarySha256).toMatch(/^[a-f0-9]{64}$/);
    expect(FFMPEG_BUNDLE_MANIFEST["win32-x64"].ffmpeg.url).toContain("essentials_build.zip");
    expect(currentFfmpegPlatformKey("darwin", "arm64")).toBe("darwin-arm64");
    expect(currentFfmpegPlatformKey("win32", "x64")).toBe("win32-x64");
    expect(() => currentFfmpegPlatformKey("linux", "x64")).toThrow(/Unsupported platform/);
  });

  it("resolves bundled binaries from override or search directories and skips directories", async () => {
    const root = await makeTempDir();
    const dirCollision = join(root, "dir-collision");
    const vendorDir = join(root, "vendor", "ffmpeg");
    await mkdir(join(dirCollision, "ffmpeg"), { recursive: true });
    await mkdir(vendorDir, { recursive: true });
    await writeFile(join(vendorDir, "ffmpeg"), "binary", "utf8");
    await writeFile(join(vendorDir, "ffmpeg.exe"), "binary", "utf8");

    expect(
      resolveBundledFfmpegBinary("ffmpeg", {
        overridePath: "  /custom/ffmpeg  ",
        searchDirs: [],
      }),
    ).toBe("/custom/ffmpeg");

    const resolvedPosix = resolveBundledFfmpegBinary("ffmpeg", {
      searchDirs: [dirCollision, ...standardBundledFfmpegSearchDirs({ appRoot: root })],
      platform: "darwin",
    });
    expect(resolvedPosix).toBe(join(vendorDir, "ffmpeg"));

    const resolvedWin = resolveBundledFfmpegBinary("ffmpeg", {
      searchDirs: standardBundledFfmpegSearchDirs({ appRoot: root }),
      platform: "win32",
    });
    expect(resolvedWin).toBe(join(vendorDir, "ffmpeg.exe"));

    expect(() =>
      resolveBundledFfmpegBinary("ffprobe", {
        searchDirs: [vendorDir],
        platform: "darwin",
      }),
    ).toThrow(/not found/);
  });

  it("supports offline sidecar-stamp fast-path for unpinned binaries and rejects SHA-256 mismatches", async () => {
    const root = await makeTempDir();
    const destDir = join(root, "vendor", "ffmpeg");
    await mkdir(destDir, { recursive: true });

    const origPlatform = Object.getOwnPropertyDescriptor(process, "platform");
    const origArch = Object.getOwnPropertyDescriptor(process, "arch");
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    try {
      Object.defineProperty(process, "platform", { value: "win32", configurable: true });
      Object.defineProperty(process, "arch", { value: "x64", configurable: true });

      const dummyBytes = Buffer.from("fake-ffmpeg-exe");
      await writeFile(join(destDir, "ffmpeg.exe"), dummyBytes);
      await writeFile(
        join(destDir, ".ffmpeg-bundle.json"),
        JSON.stringify({
          "ffmpeg.exe": {
            archiveSha256: FFMPEG_BUNDLE_MANIFEST["win32-x64"].ffmpeg.sha256,
            binarySha256: sha256Hex(dummyBytes),
          },
        }),
        "utf8",
      );

      fetchSpy.mockRejectedValue(new Error("network should not be called on cache hit"));
      const cached = await ensureBundledFfmpeg({ destDir, tools: ["ffmpeg"] });
      expect(cached.cached).toBe(true);
      expect(cached.paths.ffmpeg).toBe(join(destDir, "ffmpeg.exe"));
      expect(fetchSpy).not.toHaveBeenCalled();

      // Tampering on disk invalidates the stamp and rejects a mismatched downloaded archive.
      await writeFile(join(destDir, "ffmpeg.exe"), Buffer.from("tampered"));
      fetchSpy.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
      await expect(ensureBundledFfmpeg({ destDir, tools: ["ffmpeg"] })).rejects.toThrow(
        /SHA-256 mismatch/,
      );
    } finally {
      fetchSpy.mockRestore();
      if (origPlatform) Object.defineProperty(process, "platform", origPlatform);
      if (origArch) Object.defineProperty(process, "arch", origArch);
    }
  });
});
