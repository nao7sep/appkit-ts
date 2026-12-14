import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { inflateRawSync } from "node:zlib";
import { writeFileAtomic } from "./atomic-file.js";

const execFileAsync = promisify(execFile);

export type FfmpegToolName = "ffmpeg" | "ffprobe";
export type FfmpegPlatformKey = "darwin-arm64" | "win32-x64";
export type FfmpegBundleLayout = "flat" | "tauri-sidecar";

export interface FfmpegArtifactSpec {
  readonly url: string;
  readonly sha256: string;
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
      entrySuffix: "ffmpeg",
      license: "GPL-3.0-or-later",
      sourceUrl: "https://ffmpeg.org/download.html",
      builderUrl: "https://ffmpeg.martin-riedl.de/",
    },
    ffprobe: {
      url: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1/ffprobe.zip",
      sha256: "6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd",
      entrySuffix: "ffprobe",
      license: "GPL-3.0-or-later",
      sourceUrl: "https://ffmpeg.org/download.html",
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

const MAX_REDIRECTS = 10;
const DEFAULT_FETCH_TIMEOUT_MS = 10 * 60 * 1000;
const VERIFY_EXEC_TIMEOUT_MS = 30 * 1000;
const NONFREE_OUTPUT_RE = /--enable-nonfree|has nonfree parts|not legally redistributable/i;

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

export function bundledBinaryFileName(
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

export function defaultFfmpegCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.APPKIT_FFMPEG_CACHE_DIR?.trim();
  if (override) return resolve(override);
  if (process.platform === "win32") {
    const base = env.LOCALAPPDATA?.trim() || join(homedir(), "AppData", "Local");
    return join(base, "appkit-ffmpeg");
  }
  const xdg = env.XDG_CACHE_HOME?.trim() || join(homedir(), ".cache");
  return join(xdg, "appkit-ffmpeg");
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Check whether `bytes` is a macOS Mach-O executable carrying a native ARM64 slice
 * (either a thin 64-bit ARM64 Mach-O or a universal Fat binary containing ARM64).
 */
export function hasMachOArm64Slice(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magicBE = view.getUint32(0, false);
  const CPU_TYPE_ARM64 = 0x0100000c;

  // Thin 64-bit Mach-O: 0xfeedfacf (big-endian) or 0xcffaedfe (little-endian).
  if (magicBE === 0xfeedfacf) {
    return view.getUint32(4, false) === CPU_TYPE_ARM64;
  }
  if (magicBE === 0xcffaedfe) {
    return view.getUint32(4, true) === CPU_TYPE_ARM64;
  }

  // Universal Fat Mach-O: 0xcafebabe (32-bit offsets) or 0xcafebabf (64-bit offsets), always big-endian.
  if (magicBE === 0xcafebabe || magicBE === 0xcafebabf) {
    const count = view.getUint32(4, false);
    const entrySize = magicBE === 0xcafebabe ? 20 : 32;
    if (count === 0 || count > 64 || 8 + count * entrySize > bytes.byteLength) {
      return false;
    }
    for (let i = 0; i < count; i += 1) {
      const cpuType = view.getUint32(8 + i * entrySize, false);
      if (cpuType === CPU_TYPE_ARM64) return true;
    }
  }
  return false;
}

/**
 * Pure-Node ZIP reader extracting the first regular file whose normalized POSIX
 * entry name equals `entrySuffix` or ends with `/${entrySuffix}`. Rejects
 * traversal paths (`..` or leading `/`) and supports stored (0) and deflate (8).
 */
export function extractZipEntryBySuffix(zipBytes: Buffer, entrySuffix: string): Buffer {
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
    const uncompressedSize = zipBytes.readUInt32LE(cursor + 24);
    const nameLen = zipBytes.readUInt16LE(cursor + 28);
    const extraLen = zipBytes.readUInt16LE(cursor + 30);
    const commentLen = zipBytes.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBytes.readUInt32LE(cursor + 42);
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      throw new Error("ZIP64 archives are not supported by the FFmpeg bundle extractor.");
    }
    const rawName = zipBytes.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    cursor += 46 + nameLen + extraLen + commentLen;

    const normalizedName = rawName.replaceAll("\\", "/");
    if (
      normalizedName.startsWith("/") ||
      normalizedName.split("/").includes("..") ||
      normalizedName.endsWith("/")
    ) {
      continue;
    }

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
      let output: Buffer;
      if (method === 0) {
        output = Buffer.from(compressed);
      } else if (method === 8) {
        output = inflateRawSync(compressed);
      } else {
        throw new Error(`Unsupported ZIP compression method ${method} for "${normalizedName}".`);
      }
      if (output.byteLength !== uncompressedSize) {
        throw new Error(
          `ZIP entry "${normalizedName}" size mismatch (expected ${uncompressedSize}, got ${output.byteLength}).`,
        );
      }
      return output;
    }
  }

  throw new Error(`ZIP archive does not contain an entry matching "${entrySuffix}".`);
}

function findZipEocdOffset(zipBytes: Buffer): number {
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

export function assertPureGplFfmpegOutput(
  tool: FfmpegToolName,
  licenseOutput: string,
  versionOutput: string,
): void {
  const combined = `${licenseOutput}\n${versionOutput}`;
  if (NONFREE_OUTPUT_RE.test(combined)) {
    throw new Error(
      `Refusing bundled ${tool}: binary reports nonfree components and is not legally redistributable.`,
    );
  }
}

export async function verifyBundledFfmpegBinary(
  binaryPath: string,
  tool: FfmpegToolName,
): Promise<void> {
  const [{ stdout: licOut, stderr: licErr }, { stdout: verOut, stderr: verErr }] =
    await Promise.all([
      execFileAsync(binaryPath, ["-L"], {
        timeout: VERIFY_EXEC_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      }),
      execFileAsync(binaryPath, ["-version"], {
        timeout: VERIFY_EXEC_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      }),
    ]);
  assertPureGplFfmpegOutput(tool, `${licOut}\n${licErr}`, `${verOut}\n${verErr}`);
}

export async function downloadHttpsArchive(
  initialUrl: string,
  options?: {
    readonly timeoutMs?: number;
    readonly fetchImpl?: typeof fetch;
  },
): Promise<Buffer> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let currentUrl = initialUrl;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const parsed = new URL(currentUrl);
      if (parsed.protocol !== "https:") {
        throw new Error(`Refused non-HTTPS URL during FFmpeg download: ${currentUrl}`);
      }
      const response = await fetchImpl(currentUrl, {
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "user-agent": "appkit-ts-ffmpeg-bundle",
        },
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) {
          throw new Error(`Redirect (${response.status}) without Location header from ${currentUrl}`);
        }
        const nextUrl = new URL(location, currentUrl);
        if (nextUrl.protocol !== "https:") {
          throw new Error(`Refused redirect away from HTTPS: ${nextUrl.toString()}`);
        }
        currentUrl = nextUrl.toString();
        continue;
      }
      if (!response.ok) {
        throw new Error(`Failed to download ${currentUrl}: HTTP ${response.status}`);
      }
      const arrayBuffer = await response.arrayBuffer();
      return Buffer.from(arrayBuffer);
    }
    throw new Error(`Exceeded maximum redirect hops (${MAX_REDIRECTS}) downloading ${initialUrl}`);
  } finally {
    clearTimeout(timer);
  }
}

export interface EnsureBundledFfmpegOptions {
  /** Destination directory where extracted binaries (and PINNED marker) are written. */
  readonly destDir: string;
  /** Which FFmpeg binaries to install. Default: `["ffmpeg"]`. */
  readonly tools?: readonly FfmpegToolName[];
  /** Target platform key. Defaults to the current host (`darwin-arm64` or `win32-x64`). */
  readonly platformKey?: FfmpegPlatformKey;
  /** File naming layout: `"flat"` (`ffmpeg[.exe]`) or `"tauri-sidecar"` (`ffmpeg-<triple>[.exe]`). */
  readonly layout?: FfmpegBundleLayout;
  /** Override shared archive cache directory (defaults to user cache dir). */
  readonly cacheDir?: string;
  /** Override fetch implementation (for offline unit tests). */
  readonly fetchImpl?: typeof fetch;
  /** Override pinned manifest (for offline unit tests). */
  readonly manifest?: Readonly<
    Record<FfmpegPlatformKey, Readonly<Record<FfmpegToolName, FfmpegArtifactSpec>>>
  >;
  /** Override binary verification step (defaults to executing `-L` and `-version` when matching host). */
  readonly verifyBinary?: (binaryPath: string, tool: FfmpegToolName) => Promise<void>;
  /** Override download timeout in milliseconds. */
  readonly timeoutMs?: number;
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

function markerContent(
  platformKey: FfmpegPlatformKey,
  layout: FfmpegBundleLayout,
  tools: readonly FfmpegToolName[],
  manifest: Readonly<
    Record<FfmpegPlatformKey, Readonly<Record<FfmpegToolName, FfmpegArtifactSpec>>>
  >,
): string {
  const sorted = [...new Set(tools)].sort();
  const lines = [
    `version=${FFMPEG_BUNDLE_VERSION}`,
    `platform=${platformKey}`,
    `layout=${layout}`,
    ...sorted.map((tool) => `${tool}=${manifest[platformKey][tool].sha256}`),
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * Ensure the pinned pure-GPLv3 FFmpeg (and optionally ffprobe) binaries for the
 * target platform are present in `destDir`, verified by SHA-256, Mach-O arm64
 * slice (macOS), and `-L` non-nonfree check. Uses a shared local archive cache
 * so multiple products never re-download the same archive.
 */
export async function ensureBundledFfmpeg(
  options: EnsureBundledFfmpegOptions,
): Promise<EnsureBundledFfmpegResult> {
  const platformKey = options.platformKey ?? currentFfmpegPlatformKey();
  const layout = options.layout ?? "flat";
  const tools = [...new Set(options.tools ?? (["ffmpeg"] as const))];
  if (tools.length === 0) {
    throw new Error("ensureBundledFfmpeg requires at least one tool.");
  }

  const manifest = options.manifest ?? FFMPEG_BUNDLE_MANIFEST;
  const destDir = resolve(options.destDir);
  const markerName = layout === "tauri-sidecar" ? "PINNED-FFMPEG" : "PINNED";
  const markerPath = join(destDir, markerName);
  const expectedMarker = markerContent(platformKey, layout, tools, manifest);
  const paths: Partial<Record<FfmpegToolName, string>> = {};
  for (const tool of tools) {
    paths[tool] = join(destDir, bundledBinaryFileName(tool, platformKey, layout));
  }

  // Fast idempotent path: marker matches and every requested binary exists.
  try {
    const existingMarker = await readFile(markerPath, "utf8");
    if (existingMarker === expectedMarker) {
      let allPresent = true;
      for (const tool of tools) {
        const info = await stat(paths[tool]!).catch(() => null);
        if (!info || !info.isFile() || info.size === 0) {
          allPresent = false;
          break;
        }
      }
      if (allPresent) {
        return { version: FFMPEG_BUNDLE_VERSION, platformKey, destDir, cached: true, paths };
      }
    }
  } catch {
    // Missing or unreadable marker; proceed to populate.
  }

  const cacheDir = resolve(options.cacheDir ?? defaultFfmpegCacheDir());
  await mkdir(destDir, { recursive: true });
  await mkdir(cacheDir, { recursive: true });

  // Deduplicate downloads when multiple tools share one archive (e.g. Windows essentials_build.zip).
  const archiveCache = new Map<string, Buffer>();
  const getVerifiedArchive = async (spec: FfmpegArtifactSpec): Promise<Buffer> => {
    const memo = archiveCache.get(spec.sha256);
    if (memo) return memo;

    const cachedZipPath = join(cacheDir, `${spec.sha256}.zip`);
    try {
      const cachedBytes = await readFile(cachedZipPath);
      if (sha256Hex(cachedBytes) === spec.sha256) {
        archiveCache.set(spec.sha256, cachedBytes);
        return cachedBytes;
      }
    } catch {
      // Cache miss or unreadable; download fresh.
    }

    options.log?.(`Downloading FFmpeg ${FFMPEG_BUNDLE_VERSION} (${platformKey}) from ${spec.url}`);
    const downloaded = await downloadHttpsArchive(spec.url, {
      timeoutMs: options.timeoutMs,
      fetchImpl: options.fetchImpl,
    });
    const actualSha = sha256Hex(downloaded);
    if (actualSha !== spec.sha256) {
      throw new Error(
        `FFmpeg archive SHA-256 mismatch for ${spec.url}: expected ${spec.sha256}, got ${actualSha}.`,
      );
    }
    await writeFileAtomic(cachedZipPath, downloaded, { knownChanged: true });
    archiveCache.set(spec.sha256, downloaded);
    return downloaded;
  };

  const hostMatches = `${process.platform}-${process.arch}` === platformKey;
  const verifyFn =
    options.verifyBinary ?? (hostMatches ? verifyBundledFfmpegBinary : undefined);

  for (const tool of tools) {
    const spec = manifest[platformKey][tool];
    const archiveBytes = await getVerifiedArchive(spec);
    const binaryBytes = extractZipEntryBySuffix(archiveBytes, spec.entrySuffix);
    if (platformKey === "darwin-arm64" && !hasMachOArm64Slice(binaryBytes)) {
      throw new Error(
        `Extracted ${tool} for darwin-arm64 does not contain a native arm64 Mach-O slice.`,
      );
    }
    const targetPath = paths[tool]!;
    const mode = platformKey.startsWith("win32-") ? undefined : 0o755;
    await writeFileAtomic(targetPath, binaryBytes, { knownChanged: true, mode });
    if (process.platform !== "win32" && mode !== undefined) {
      await chmod(targetPath, mode);
    }
    if (verifyFn) {
      await verifyFn(targetPath, tool);
    }
  }

  await writeFileAtomic(markerPath, expectedMarker, { knownChanged: true });
  options.log?.(`FFmpeg ${FFMPEG_BUNDLE_VERSION} (${tools.join(", ")}) ready in ${destDir}`);
  return { version: FFMPEG_BUNDLE_VERSION, platformKey, destDir, cached: false, paths };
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
    if (existsSync(candidate)) {
      return candidate;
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
