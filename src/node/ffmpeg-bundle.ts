import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { mkdir, open, readFile, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { inflateRawSync } from "node:zlib";
import { renameWithRetry, sweepTempFiles, tempPathFor, writeFileAtomic } from "./atomic-file.js";

const execFileAsync = promisify(execFile);

export type FfmpegToolName = "ffmpeg" | "ffprobe";
export type FfmpegPlatformKey = "darwin-arm64" | "win32-x64";
export type FfmpegBundleLayout = "flat" | "tauri-sidecar";

export interface FfmpegArtifactSpec {
  readonly url: string;
  readonly sha256: string;
  /** Exact extracted binary SHA-256 when pinned in the trusted manifest. */
  readonly binarySha256?: string;
  /** Exact archive size in bytes when pinned, preventing oversized memory buffering. */
  readonly bytes?: number;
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
      bytes: 28623086,
      entrySuffix: "ffmpeg",
      license: "GPL-3.0-or-later",
      sourceUrl: "https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz",
      builderUrl: "https://ffmpeg.martin-riedl.de/",
    },
    ffprobe: {
      url: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1/ffprobe.zip",
      sha256: "6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd",
      binarySha256: "9f0f5582b5d59c26279309b71fa8d7e2cec23910a2dfb0212e6724f2e18a521d",
      bytes: 28541295,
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
      bytes: 119467219,
      entrySuffix: "bin/ffmpeg.exe",
      license: "GPL-3.0-or-later",
      sourceUrl: "https://github.com/FFmpeg/FFmpeg/commit/74e4393595",
      builderUrl: "https://github.com/GyanD/codexffmpeg",
    },
    ffprobe: {
      url: "https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip",
      sha256: "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd",
      bytes: 119467219,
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
const GPLV3_LICENSE_RE = /GNU General Public License.*version 3/is;
const GPLV3_CONFIG_RE = /(?=.*--enable-gpl)(?=.*--enable-version3)/is;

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

function isThinMachOArm64At(bytes: Uint8Array, offset: number, length: number): boolean {
  // Complete 64-bit Mach-O header is 32 bytes.
  if (length < 32 || offset < 0 || offset + 32 > bytes.byteLength) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 32);
  const magicBE = view.getUint32(0, false);
  const CPU_TYPE_ARM64 = 0x0100000c;

  if (magicBE === 0xfeedfacf) {
    return view.getUint32(4, false) === CPU_TYPE_ARM64;
  }
  if (magicBE === 0xcffaedfe) {
    return view.getUint32(4, true) === CPU_TYPE_ARM64;
  }
  return false;
}

/**
 * Check whether `bytes` is a macOS Mach-O executable carrying a valid native
 * ARM64 slice (either a thin 64-bit ARM64 Mach-O or a universal Fat binary
 * whose ARM64 slice lies in bounds and carries a valid 64-bit ARM64 header).
 */
export function hasMachOArm64Slice(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 32) return false;
  if (isThinMachOArm64At(bytes, 0, bytes.byteLength)) return true;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magicBE = view.getUint32(0, false);
  const CPU_TYPE_ARM64 = 0x0100000c;

  // Universal Fat Mach-O: 0xcafebabe (32-bit offsets) or 0xcafebabf (64-bit offsets), always big-endian.
  if (magicBE === 0xcafebabe || magicBE === 0xcafebabf) {
    const count = view.getUint32(4, false);
    const isFat64 = magicBE === 0xcafebabf;
    const entrySize = isFat64 ? 32 : 20;
    if (count === 0 || count > 64 || 8 + count * entrySize > bytes.byteLength) {
      return false;
    }
    for (let i = 0; i < count; i += 1) {
      const base = 8 + i * entrySize;
      const cpuType = view.getUint32(base, false);
      if (cpuType !== CPU_TYPE_ARM64) continue;
      const sliceOffset = isFat64 ? Number(view.getBigUint64(base + 8, false)) : view.getUint32(base + 8, false);
      const sliceSize = isFat64 ? Number(view.getBigUint64(base + 16, false)) : view.getUint32(base + 12, false);
      if (
        Number.isSafeInteger(sliceOffset) &&
        Number.isSafeInteger(sliceSize) &&
        sliceOffset >= 8 + count * entrySize &&
        sliceOffset + sliceSize <= bytes.byteLength &&
        isThinMachOArm64At(bytes, sliceOffset, sliceSize)
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Check whether `bytes` is a Windows x64 (`IMAGE_FILE_MACHINE_AMD64`) PE executable.
 */
export function hasPeAmd64Header(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 64) return false;
  if (bytes[0] !== 0x4d || bytes[1] !== 0x5a) return false; // "MZ"
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const peOffset = view.getUint32(60, true);
  if (peOffset < 64 || peOffset + 6 > bytes.byteLength) return false;
  if (
    bytes[peOffset] !== 0x50 ||
    bytes[peOffset + 1] !== 0x45 ||
    bytes[peOffset + 2] !== 0x00 ||
    bytes[peOffset + 3] !== 0x00
  ) {
    return false;
  }
  const machine = view.getUint16(peOffset + 4, true);
  return machine === 0x8664; // IMAGE_FILE_MACHINE_AMD64
}

/**
 * Pure-Node ZIP reader extracting the first regular file whose normalized POSIX
 * entry name equals `entrySuffix` or ends with `/${entrySuffix}`. Rejects
 * traversal paths, symlinks, and ZIP64 records, and enforces `maxOutputLength`
 * during deflate inflation.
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
    const versionMadeBy = zipBytes.readUInt16LE(cursor + 4);
    const method = zipBytes.readUInt16LE(cursor + 10);
    const compressedSize = zipBytes.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBytes.readUInt32LE(cursor + 24);
    const nameLen = zipBytes.readUInt16LE(cursor + 28);
    const extraLen = zipBytes.readUInt16LE(cursor + 30);
    const commentLen = zipBytes.readUInt16LE(cursor + 32);
    const externalAttrs = zipBytes.readUInt32LE(cursor + 38);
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

    // Skip POSIX symlinks (made by Unix = 3 and S_IFLNK = 0o120000).
    const unixMode = (externalAttrs >>> 16) & 0o170000;
    if ((versionMadeBy >> 8) === 3 && unixMode === 0o120000) {
      continue;
    }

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
        // Node's inflateRawSync rejects maxOutputLength: 0; clamp to >= 1 and rely on the exact length check below.
        output = inflateRawSync(compressed, {
          maxOutputLength: Math.max(1, uncompressedSize),
        });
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
  if (!GPLV3_LICENSE_RE.test(licenseOutput) && !GPLV3_CONFIG_RE.test(versionOutput)) {
    throw new Error(
      `Refusing bundled ${tool}: binary did not report GPLv3 licence/configuration evidence.`,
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
    readonly expectedBytes?: number;
    readonly timeoutMs?: number;
    readonly fetchImpl?: typeof fetch;
  },
): Promise<Buffer> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const expectedBytes = options?.expectedBytes;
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
        await response.body?.cancel().catch(() => {});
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
        await response.body?.cancel().catch(() => {});
        throw new Error(`Failed to download ${currentUrl}: HTTP ${response.status}`);
      }

      if (expectedBytes !== undefined) {
        const cl = response.headers.get("content-length");
        if (cl !== null && /^\d+$/.test(cl.trim()) && Number(cl.trim()) !== expectedBytes) {
          await response.body?.cancel().catch(() => {});
          throw new Error(
            `FFmpeg archive size mismatch for ${currentUrl}: expected ${expectedBytes} bytes, Content-Length ${cl}.`,
          );
        }
      }

      if (response.body) {
        const reader = response.body.getReader();
        const chunks: Buffer[] = [];
        let total = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (expectedBytes !== undefined && total > expectedBytes) {
              await reader.cancel().catch(() => {});
              throw new Error(
                `FFmpeg archive exceeded pinned size (${expectedBytes} bytes) from ${currentUrl}.`,
              );
            }
            chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
          }
        } finally {
          reader.releaseLock();
        }
        if (expectedBytes !== undefined && total !== expectedBytes) {
          throw new Error(
            `FFmpeg archive size mismatch for ${currentUrl}: expected ${expectedBytes} bytes, received ${total}.`,
          );
        }
        return Buffer.concat(chunks, total);
      }

      const buf = Buffer.from(await response.arrayBuffer());
      if (expectedBytes !== undefined && buf.byteLength !== expectedBytes) {
        throw new Error(
          `FFmpeg archive size mismatch for ${currentUrl}: expected ${expectedBytes} bytes, received ${buf.byteLength}.`,
        );
      }
      return buf;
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
  readonly verified: boolean;
  readonly paths: Readonly<Partial<Record<FfmpegToolName, string>>>;
}

function parseMarker(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const eq = rawLine.indexOf("=");
    if (eq <= 0) continue;
    map.set(rawLine.slice(0, eq).trim(), rawLine.slice(eq + 1).trim());
  }
  return map;
}

function formatMarker(
  platformKey: FfmpegPlatformKey,
  layout: FfmpegBundleLayout,
  tools: readonly FfmpegToolName[],
  manifest: Readonly<
    Record<FfmpegPlatformKey, Readonly<Record<FfmpegToolName, FfmpegArtifactSpec>>>
  >,
  binaryHashes: ReadonlyMap<FfmpegToolName, string>,
  verified: boolean,
): string {
  const sorted = [...new Set(tools)].sort();
  const lines = [
    `version=${FFMPEG_BUNDLE_VERSION}`,
    `platform=${platformKey}`,
    `layout=${layout}`,
    `tools=${sorted.join(",")}`,
    `verified=${verified ? "true" : "false"}`,
    ...sorted.map((tool) => `archive.${tool}=${manifest[platformKey][tool].sha256}`),
    ...sorted.map((tool) => `binary.${tool}=${binaryHashes.get(tool) ?? ""}`),
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * Ensure the pinned pure-GPLv3 FFmpeg (and optionally ffprobe) binaries for the
 * target platform are present in `destDir`, verified by archive SHA-256,
 * architecture header (Mach-O arm64 / PE amd64), and staged `-L`/`-version`
 * pure-GPLv3 probe before atomic publication. Uses a shared local archive cache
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
  const sortedTools = [...tools].sort();

  const manifest = options.manifest ?? FFMPEG_BUNDLE_MANIFEST;
  const destDir = resolve(options.destDir);
  const cacheDir = resolve(options.cacheDir ?? defaultFfmpegCacheDir());
  const markerName = layout === "tauri-sidecar" ? "PINNED-FFMPEG" : "PINNED";
  const markerPath = join(destDir, markerName);
  const paths: Partial<Record<FfmpegToolName, string>> = {};
  for (const tool of sortedTools) {
    paths[tool] = join(destDir, bundledBinaryFileName(tool, platformKey, layout));
  }

  // Sweep stranded staging/marker temp files before checking cache or publishing so
  // an interrupted run never leaves oversized .tmp payloads inside a packaged directory.
  await sweepTempFiles(destDir, [
    "ffmpeg",
    "ffprobe",
    "ffmpeg.exe",
    "ffprobe.exe",
    bundledBinaryFileName("ffmpeg", "darwin-arm64", "tauri-sidecar"),
    bundledBinaryFileName("ffprobe", "darwin-arm64", "tauri-sidecar"),
    bundledBinaryFileName("ffmpeg", "win32-x64", "tauri-sidecar"),
    bundledBinaryFileName("ffprobe", "win32-x64", "tauri-sidecar"),
    "PINNED",
    "PINNED-FFMPEG",
  ]);
  // Do not sweep cacheDir on startup: cacheDir is shared across concurrent builds,
  // and each run already removes its own archive staging file in finally.

  const hostMatches = `${process.platform}-${process.arch}` === platformKey;
  const verifyFn =
    options.verifyBinary ?? (hostMatches ? verifyBundledFfmpegBinary : undefined);
  const willVerify = verifyFn !== undefined;

  const archiveCache = new Map<string, Buffer>();
  const readVerifiedCachedArchive = async (spec: FfmpegArtifactSpec): Promise<Buffer | null> => {
    const memo = archiveCache.get(spec.sha256);
    if (memo && (spec.bytes === undefined || memo.byteLength === spec.bytes)) {
      return memo;
    }

    const cachedZipPath = join(cacheDir, `${spec.sha256}.zip`);
    try {
      const cachedBytes = await readFile(cachedZipPath);
      if (
        (spec.bytes === undefined || cachedBytes.byteLength === spec.bytes) &&
        sha256Hex(cachedBytes) === spec.sha256
      ) {
        archiveCache.set(spec.sha256, cachedBytes);
        return cachedBytes;
      }
    } catch {
      // Cache miss or unreadable; caller handles fallback/download.
    }
    return null;
  };

  // Fast idempotent path anchored to the trusted manifest (never trusting binary.<tool>
  // or verified=true from the writable marker file alone):
  // - If spec.binarySha256 is pinned in the manifest, verify the on-disk binary against it.
  // - Otherwise, verify the cached archive in cacheDir, compare the on-disk binary against
  //   the extracted entry, and re-run native verification when running on the host.
  let fastPathReady = false;
  const unpinnedToVerify: FfmpegToolName[] = [];

  try {
    const existingText = await readFile(markerPath, "utf8");
    const parsed = parseMarker(existingText);
    const markerVerified = parsed.get("verified") === "true";
    const metadataMatches =
      parsed.get("version") === FFMPEG_BUNDLE_VERSION &&
      parsed.get("platform") === platformKey &&
      parsed.get("layout") === layout &&
      parsed.get("tools") === sortedTools.join(",") &&
      (!willVerify || markerVerified) &&
      sortedTools.every(
        (tool) => parsed.get(`archive.${tool}`) === manifest[platformKey][tool].sha256,
      );

    if (metadataMatches) {
      let allIntact = true;
      for (const tool of sortedTools) {
        const spec = manifest[platformKey][tool];
        const info = await stat(paths[tool]!).catch(() => null);
        if (!info || !info.isFile() || info.size === 0) {
          allIntact = false;
          break;
        }
        if (
          process.platform !== "win32" &&
          !platformKey.startsWith("win32-") &&
          (info.mode & 0o111) === 0
        ) {
          allIntact = false;
          break;
        }
        const diskBytes = await readFile(paths[tool]!).catch(() => null);
        if (!diskBytes) {
          allIntact = false;
          break;
        }
        if (spec.binarySha256 !== undefined) {
          if (sha256Hex(diskBytes) !== spec.binarySha256) {
            allIntact = false;
            break;
          }
        } else {
          const cachedArchive = await readVerifiedCachedArchive(spec);
          if (!cachedArchive) {
            allIntact = false;
            break;
          }
          const expectedEntryBytes = extractZipEntryBySuffix(cachedArchive, spec.entrySuffix);
          if (sha256Hex(diskBytes) !== sha256Hex(expectedEntryBytes)) {
            allIntact = false;
            break;
          }
          if (verifyFn) {
            unpinnedToVerify.push(tool);
          }
        }
      }
      fastPathReady = allIntact;
    }
  } catch {
    // Missing/unreadable marker or corrupt cached archive; proceed to populate.
    fastPathReady = false;
  }

  if (fastPathReady) {
    for (const tool of unpinnedToVerify) {
      await verifyFn!(paths[tool]!, tool);
    }
    return {
      version: FFMPEG_BUNDLE_VERSION,
      platformKey,
      destDir,
      cached: true,
      verified: willVerify,
      paths,
    };
  }

  await mkdir(destDir, { recursive: true });
  await mkdir(cacheDir, { recursive: true });

  const getVerifiedArchive = async (spec: FfmpegArtifactSpec): Promise<Buffer> => {
    const cached = await readVerifiedCachedArchive(spec);
    if (cached) return cached;

    options.log?.(`Downloading FFmpeg ${FFMPEG_BUNDLE_VERSION} (${platformKey}) from ${spec.url}`);
    const downloaded = await downloadHttpsArchive(spec.url, {
      expectedBytes: spec.bytes,
      timeoutMs: options.timeoutMs,
      fetchImpl: options.fetchImpl,
    });
    const actualSha = sha256Hex(downloaded);
    if (actualSha !== spec.sha256) {
      throw new Error(
        `FFmpeg archive SHA-256 mismatch for ${spec.url}: expected ${spec.sha256}, got ${actualSha}.`,
      );
    }
    const cachedZipPath = join(cacheDir, `${spec.sha256}.zip`);
    await writeFileAtomic(cachedZipPath, downloaded, { knownChanged: true });
    archiveCache.set(spec.sha256, downloaded);
    return downloaded;
  };

  if (!willVerify) {
    options.log?.(
      `Warning: skipping native FFmpeg -L/-version execution check for cross-target ${platformKey} on ${process.platform}-${process.arch}.`,
    );
  }

  // Stage, validate architecture, and run native license/version probes BEFORE publishing
  // any binary into its final path so a rejected binary can never remain installed.
  const stagedFiles: Array<{ tool: FfmpegToolName; stagedPath: string; targetPath: string }> = [];
  const publishedTargets: string[] = [];
  const binaryHashes = new Map<FfmpegToolName, string>();
  const mode = platformKey.startsWith("win32-") ? undefined : 0o755;

  try {
    for (const tool of sortedTools) {
      const spec = manifest[platformKey][tool];
      const archiveBytes = await getVerifiedArchive(spec);
      const binaryBytes = extractZipEntryBySuffix(archiveBytes, spec.entrySuffix);
      const binarySha = sha256Hex(binaryBytes);
      if (spec.binarySha256 !== undefined && binarySha !== spec.binarySha256) {
        throw new Error(
          `Extracted ${tool} binary SHA-256 mismatch for ${platformKey}: expected ${spec.binarySha256}, got ${binarySha}.`,
        );
      }
      if (platformKey === "darwin-arm64" && !hasMachOArm64Slice(binaryBytes)) {
        throw new Error(
          `Extracted ${tool} for darwin-arm64 does not contain a valid native arm64 Mach-O slice.`,
        );
      }
      if (platformKey === "win32-x64" && !hasPeAmd64Header(binaryBytes)) {
        throw new Error(
          `Extracted ${tool} for win32-x64 does not contain a valid Windows x64 PE header.`,
        );
      }

      const targetPath = paths[tool]!;
      const stagedPath = tempPathFor(targetPath);
      const handle = await open(stagedPath, "wx", mode ?? 0o600);
      stagedFiles.push({ tool, stagedPath, targetPath });
      try {
        await handle.writeFile(binaryBytes);
        if (process.platform !== "win32" && mode !== undefined) {
          await handle.chmod(mode);
        }
        await handle.sync().catch(() => {});
      } finally {
        await handle.close();
      }

      if (verifyFn) {
        await verifyFn(stagedPath, tool);
      }
      binaryHashes.set(tool, binarySha);
    }

    // All tools passed verification; atomically publish every binary and then write PINNED.
    for (const entry of stagedFiles) {
      await renameWithRetry(entry.stagedPath, entry.targetPath);
      publishedTargets.push(entry.targetPath);
    }
    const nextMarker = formatMarker(
      platformKey,
      layout,
      sortedTools,
      manifest,
      binaryHashes,
      willVerify,
    );
    await writeFileAtomic(markerPath, nextMarker, { knownChanged: true });
  } catch (error: unknown) {
    for (const entry of stagedFiles) {
      await rm(entry.stagedPath, { force: true }).catch(() => {});
    }
    if (publishedTargets.length > 0) {
      await rm(markerPath, { force: true }).catch(() => {});
      for (const publishedTarget of publishedTargets) {
        await rm(publishedTarget, { force: true }).catch(() => {});
      }
    }
    throw error;
  }

  options.log?.(`FFmpeg ${FFMPEG_BUNDLE_VERSION} (${sortedTools.join(", ")}) ready in ${destDir}`);
  return {
    version: FFMPEG_BUNDLE_VERSION,
    platformKey,
    destDir,
    cached: false,
    verified: willVerify,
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
