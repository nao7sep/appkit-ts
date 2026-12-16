import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import { writeFileAtomic } from "./atomic-file.js";

export type FfmpegToolName = "ffmpeg" | "ffprobe";
export type FfmpegPlatformKey = "darwin-arm64" | "win32-x64";
export type FfmpegBundleLayout = "flat" | "tauri-sidecar";

export interface FfmpegArtifactSpec {
  readonly url: string;
  readonly sha256: string;
  /** Exact extracted binary SHA-256 when pinned in the trusted manifest. */
  readonly binarySha256?: string;
  /** Exact archive entry name or suffix (normalized to POSIX `/`). */
  readonly entrySuffix: string;
  readonly license: "GPL-3.0-or-later";
  readonly sourceUrl: string;
  readonly builderUrl: string;
}

export const FFMPEG_BUNDLE_VERSION = "9.1" as const;

export const FFMPEG_BUNDLE_MANIFEST: Readonly<
  Record<FfmpegPlatformKey, Readonly<Record<FfmpegToolName, FfmpegArtifactSpec>>>
> = {
  "darwin-arm64": {
    ffmpeg: {
      url: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1/ffmpeg.zip",
      sha256: "1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1",
      binarySha256: "bc18dd239c4e699e080f0d92d3707004a160da54e12f8d4946e4145080143d40",
      entrySuffix: "ffmpeg",
      license: "GPL-3.0-or-later",
      sourceUrl: "https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz",
      builderUrl: "https://ffmpeg.martin-riedl.de/",
    },
    ffprobe: {
      url: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1/ffprobe.zip",
      sha256: "6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd",
      binarySha256: "9f0f5582b5d59c26279309b71fa8d7e2cec23910a2dfb0212e6724f2e18a521d",
      entrySuffix: "ffprobe",
      license: "GPL-3.0-or-later",
      sourceUrl: "https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz",
      builderUrl: "https://ffmpeg.martin-riedl.de/",
    },
  },
  "win32-x64": {
    ffmpeg: {
      url: "https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip",
      sha256: "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd",
      entrySuffix: "bin/ffmpeg.exe",
      license: "GPL-3.0-or-later",
      sourceUrl: "https://github.com/FFmpeg/FFmpeg/commit/74e4393595",
      builderUrl: "https://github.com/GyanD/codexffmpeg",
    },
    ffprobe: {
      url: "https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip",
      sha256: "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd",
      entrySuffix: "bin/ffprobe.exe",
      license: "GPL-3.0-or-later",
      sourceUrl: "https://github.com/FFmpeg/FFmpeg/commit/74e4393595",
      builderUrl: "https://github.com/GyanD/codexffmpeg",
    },
  },
};

const TAURI_TARGET_TRIPLES: Readonly<Record<FfmpegPlatformKey, string>> = {
  "darwin-arm64": "aarch64-apple-darwin",
  "win32-x64": "x86_64-pc-windows-msvc",
};

const FETCH_TIMEOUT_MS = 10 * 60 * 1000;
const STAMP_FILE = ".ffmpeg-bundle.json";

interface BundleStampEntry {
  readonly archiveSha256: string;
  readonly binarySha256: string;
}

async function readBundleStamp(destDir: string): Promise<Record<string, BundleStampEntry>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(destDir, STAMP_FILE), "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, BundleStampEntry>)
      : {};
  } catch {
    return {};
  }
}

export function currentFfmpegPlatformKey(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): FfmpegPlatformKey {
  const key = `${platform}-${arch}`;
  if (key === "darwin-arm64" || key === "win32-x64") {
    return key;
  }
  throw new Error(
    `Unsupported platform/arch for bundled FFmpeg: "${key}" (supported: darwin-arm64, win32-x64).`,
  );
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function bundledBinaryFileName(
  tool: FfmpegToolName,
  platformKey: FfmpegPlatformKey,
  layout: FfmpegBundleLayout = "flat",
): string {
  const ext = platformKey.startsWith("win32-") ? ".exe" : "";
  if (layout === "tauri-sidecar") {
    return `${tool}-${TAURI_TARGET_TRIPLES[platformKey]}${ext}`;
  }
  return `${tool}${ext}`;
}

function findZipEocdOffset(zipBytes: Buffer): number {
  if (zipBytes.length < 22) {
    throw new Error("Invalid ZIP archive: End of Central Directory record not found.");
  }
  const minOffset = Math.max(0, zipBytes.length - 22 - 65535);
  for (let offset = zipBytes.length - 22; offset >= minOffset; offset -= 1) {
    if (zipBytes.readUInt32LE(offset) === 0x06054b50) {
      const commentLen = zipBytes.readUInt16LE(offset + 20);
      if (offset + 22 + commentLen === zipBytes.length) {
        return offset;
      }
    }
  }
  throw new Error("Invalid ZIP archive: End of Central Directory record not found.");
}

function extractZipEntryBySuffix(zipBytes: Buffer, entrySuffix: string): Buffer {
  const normalizedSuffix = entrySuffix.replaceAll("\\", "/").replace(/^\/+/, "");
  const eocdOffset = findZipEocdOffset(zipBytes);
  const totalEntries = zipBytes.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBytes.readUInt32LE(eocdOffset + 16);

  let cursor = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > zipBytes.length || zipBytes.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("Invalid ZIP central directory header.");
    }
    const method = zipBytes.readUInt16LE(cursor + 10);
    const compressedSize = zipBytes.readUInt32LE(cursor + 20);
    const nameLen = zipBytes.readUInt16LE(cursor + 28);
    const extraLen = zipBytes.readUInt16LE(cursor + 30);
    const commentLen = zipBytes.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBytes.readUInt32LE(cursor + 42);
    const rawName = zipBytes.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    cursor += 46 + nameLen + extraLen + commentLen;

    const normalizedName = rawName.replaceAll("\\", "/");
    if (
      normalizedName === normalizedSuffix ||
      normalizedName.endsWith(`/${normalizedSuffix}`)
    ) {
      if (
        localHeaderOffset + 30 > zipBytes.length ||
        zipBytes.readUInt32LE(localHeaderOffset) !== 0x04034b50
      ) {
        throw new Error(`Invalid ZIP local header for "${normalizedName}".`);
      }
      const localNameLen = zipBytes.readUInt16LE(localHeaderOffset + 26);
      const localExtraLen = zipBytes.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const dataEnd = dataStart + compressedSize;
      if (dataEnd > zipBytes.length) {
        throw new Error(`Truncated ZIP entry data for "${normalizedName}".`);
      }
      const compressed = zipBytes.subarray(dataStart, dataEnd);
      if (method === 0) return Buffer.from(compressed);
      if (method === 8) return inflateRawSync(compressed);
      throw new Error(`Unsupported ZIP compression method ${method} for "${normalizedName}".`);
    }
  }

  throw new Error(`ZIP archive does not contain an entry matching "${entrySuffix}".`);
}

async function downloadArchive(url: string): Promise<Buffer> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { "user-agent": "appkit-ts-ffmpeg-bundle" },
  });
  if (!response.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${response.status}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

export interface EnsureBundledFfmpegOptions {
  /** Destination directory where extracted binaries are written. */
  readonly destDir: string;
  /** Which FFmpeg binaries to install. Default: `["ffmpeg"]`. */
  readonly tools?: readonly FfmpegToolName[];
  /** File naming layout: `"flat"` (`ffmpeg[.exe]`) or `"tauri-sidecar"` (`ffmpeg-<triple>[.exe]`). */
  readonly layout?: FfmpegBundleLayout;
  /** Optional progress logger. */
  readonly log?: (message: string) => void;
}

export interface EnsureBundledFfmpegResult {
  readonly version: string;
  readonly platformKey: FfmpegPlatformKey;
  readonly destDir: string;
  readonly cached: boolean;
  readonly paths: Readonly<Partial<Record<FfmpegToolName, string>>>;
}

/**
 * Ensure the pinned pure-GPLv3 FFmpeg (and optionally ffprobe) binaries for the
 * current host platform are present in `destDir`, verified by pinned SHA-256.
 */
export async function ensureBundledFfmpeg(
  options: EnsureBundledFfmpegOptions,
): Promise<EnsureBundledFfmpegResult> {
  const platformKey = currentFfmpegPlatformKey();
  const layout = options.layout ?? "flat";
  const sortedTools = [...new Set(options.tools ?? (["ffmpeg"] as const))].sort();
  if (sortedTools.length === 0) {
    throw new Error("ensureBundledFfmpeg requires at least one tool.");
  }

  const destDir = resolve(options.destDir);
  const paths: Partial<Record<FfmpegToolName, string>> = {};
  const fileNames: Partial<Record<FfmpegToolName, string>> = {};
  for (const tool of sortedTools) {
    const fileName = bundledBinaryFileName(tool, platformKey, layout);
    fileNames[tool] = fileName;
    paths[tool] = join(destDir, fileName);
  }

  const needsStamp = sortedTools.some(
    (tool) => FFMPEG_BUNDLE_MANIFEST[platformKey][tool].binarySha256 === undefined,
  );
  const stamp = needsStamp ? await readBundleStamp(destDir) : {};

  // Fast path: skip download when every requested binary already matches its
  // pinned `binarySha256` or a previously verified sidecar stamp for `spec.sha256`.
  let allVerifiedOnDisk = true;
  for (const tool of sortedTools) {
    const spec = FFMPEG_BUNDLE_MANIFEST[platformKey][tool];
    const stampEntry = stamp[fileNames[tool]!];
    const expectedBinarySha =
      spec.binarySha256 ??
      (stampEntry?.archiveSha256 === spec.sha256 ? stampEntry.binarySha256 : undefined);
    if (!expectedBinarySha) {
      allVerifiedOnDisk = false;
      break;
    }
    const targetPath = paths[tool]!;
    const info = await stat(targetPath).catch(() => null);
    if (!info || !info.isFile()) {
      allVerifiedOnDisk = false;
      break;
    }
    if (process.platform !== "win32" && (info.mode & 0o111) === 0) {
      allVerifiedOnDisk = false;
      break;
    }
    const diskBytes = await readFile(targetPath).catch(() => null);
    if (!diskBytes || sha256Hex(diskBytes) !== expectedBinarySha) {
      allVerifiedOnDisk = false;
      break;
    }
  }

  if (allVerifiedOnDisk) {
    return {
      version: FFMPEG_BUNDLE_VERSION,
      platformKey,
      destDir,
      cached: true,
      paths,
    };
  }

  await mkdir(destDir, { recursive: true });
  const archives = new Map<string, Buffer>();
  const mode = platformKey.startsWith("win32-") ? undefined : 0o755;
  let stampUpdated = false;

  for (const tool of sortedTools) {
    const spec = FFMPEG_BUNDLE_MANIFEST[platformKey][tool];
    let archiveBytes = archives.get(spec.sha256);
    if (!archiveBytes) {
      options.log?.(`Downloading FFmpeg ${FFMPEG_BUNDLE_VERSION} (${platformKey}) from ${spec.url}`);
      archiveBytes = await downloadArchive(spec.url);
      const actualSha = sha256Hex(archiveBytes);
      if (actualSha !== spec.sha256) {
        throw new Error(
          `FFmpeg archive SHA-256 mismatch for ${spec.url}: expected ${spec.sha256}, got ${actualSha}.`,
        );
      }
      archives.set(spec.sha256, archiveBytes);
    }

    const binaryBytes = extractZipEntryBySuffix(archiveBytes, spec.entrySuffix);
    const actualBinarySha = sha256Hex(binaryBytes);
    if (spec.binarySha256 !== undefined) {
      if (actualBinarySha !== spec.binarySha256) {
        throw new Error(
          `Extracted ${tool} binary SHA-256 mismatch for ${platformKey}: expected ${spec.binarySha256}, got ${actualBinarySha}.`,
        );
      }
    } else {
      stamp[fileNames[tool]!] = { archiveSha256: spec.sha256, binarySha256: actualBinarySha };
      stampUpdated = true;
    }

    await writeFileAtomic(paths[tool]!, binaryBytes, { mode });
  }

  if (stampUpdated) {
    await writeFileAtomic(join(destDir, STAMP_FILE), `${JSON.stringify(stamp, null, 2)}\n`);
  }

  options.log?.(`FFmpeg ${FFMPEG_BUNDLE_VERSION} (${sortedTools.join(", ")}) ready in ${destDir}`);
  return {
    version: FFMPEG_BUNDLE_VERSION,
    platformKey,
    destDir,
    cached: false,
    paths,
  };
}

export interface ResolveBundledFfmpegOptions {
  /** Explicit binary path override (checked first if non-empty). */
  readonly overridePath?: string;
  /** Ordered directories to search for `ffmpeg[.exe]` / `ffprobe[.exe]`. */
  readonly searchDirs: readonly string[];
  readonly platform?: NodeJS.Platform;
}

/**
 * Resolve a bundled `ffmpeg` or `ffprobe` executable from an explicit override
 * or an ordered list of application-owned directories (for example packaged
 * Electron `process.resourcesPath/ffmpeg`, Node SEA `dirname(process.execPath)`,
 * and dev checkout `vendor/ffmpeg`). Never falls back silently to `PATH`.
 */
export function resolveBundledFfmpegBinary(
  tool: FfmpegToolName,
  options: ResolveBundledFfmpegOptions,
): string {
  const override = options.overridePath?.trim();
  if (override) return override;

  const platform = options.platform ?? process.platform;
  const fileName = platform === "win32" ? `${tool}.exe` : tool;
  const checked: string[] = [];

  for (const dir of options.searchDirs) {
    if (!dir) continue;
    const candidate = join(dir, fileName);
    checked.push(candidate);
    try {
      if (statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Not present or inaccessible; try next search directory.
    }
  }

  throw new Error(
    `Bundled ${tool} binary not found. Checked: ${checked.join(", ") || "(no directories)"}. Run the project's FFmpeg fetch script first.`,
  );
}

/**
 * Build standard search directories for an application using bundled FFmpeg:
 * packaged Electron `resources/ffmpeg`, executable sibling directory (Node SEA
 * or sidecar), and dev checkout `vendor/ffmpeg`.
 */
export function standardBundledFfmpegSearchDirs(options: {
  readonly resourcesPath?: string;
  readonly execPath?: string;
  readonly appRoot?: string;
}): string[] {
  const dirs: string[] = [];
  if (options.resourcesPath) {
    dirs.push(join(options.resourcesPath, "ffmpeg"));
  }
  if (options.execPath) {
    dirs.push(dirname(options.execPath));
  }
  if (options.appRoot) {
    dirs.push(join(options.appRoot, "vendor", "ffmpeg"));
  }
  return dirs;
}
