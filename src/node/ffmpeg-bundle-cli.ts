#!/usr/bin/env node
import { parseArgs } from "node:util";
import {
  ensureBundledFfmpeg,
  type FfmpegBundleLayout,
  type FfmpegPlatformKey,
  type FfmpegToolName,
} from "./ffmpeg-bundle.js";

function usage(): string {
  return [
    "Usage: appkit-fetch-ffmpeg --dest <dir> [--tools ffmpeg,ffprobe] [--platform darwin-arm64|win32-x64] [--layout flat|tauri-sidecar] [--cache-dir <dir>]",
    "",
    "Fetches pinned pure-GPLv3 FFmpeg binaries verified by SHA-256 and non-nonfree check.",
  ].join("\n");
}

async function main(): Promise<void> {
  const parsed = parseArgs({
    options: {
      dest: { type: "string" },
      tools: { type: "string", default: "ffmpeg" },
      platform: { type: "string" },
      layout: { type: "string", default: "flat" },
      "cache-dir": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: false,
  });

  if (parsed.values.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }

  const destDir = parsed.values.dest?.trim();
  if (!destDir) {
    process.stderr.write(`Missing required --dest <dir>.\n${usage()}\n`);
    process.exitCode = 2;
    return;
  }

  const rawTools = (parsed.values.tools ?? "ffmpeg")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const tools: FfmpegToolName[] = [];
  for (const item of rawTools) {
    if (item !== "ffmpeg" && item !== "ffprobe") {
      throw new Error(`Invalid tool name "${item}" (expected ffmpeg or ffprobe).`);
    }
    tools.push(item);
  }

  const layoutRaw = parsed.values.layout ?? "flat";
  if (layoutRaw !== "flat" && layoutRaw !== "tauri-sidecar") {
    throw new Error(`Invalid --layout "${layoutRaw}" (expected flat or tauri-sidecar).`);
  }
  const layout: FfmpegBundleLayout = layoutRaw;

  const platformRaw = parsed.values.platform?.trim();
  let platformKey: FfmpegPlatformKey | undefined;
  if (platformRaw) {
    if (platformRaw !== "darwin-arm64" && platformRaw !== "win32-x64") {
      throw new Error(`Invalid --platform "${platformRaw}" (expected darwin-arm64 or win32-x64).`);
    }
    platformKey = platformRaw;
  }

  await ensureBundledFfmpeg({
    destDir,
    tools,
    platformKey,
    layout,
    cacheDir: parsed.values["cache-dir"]?.trim() || undefined,
    log: (msg) => process.stdout.write(`${msg}\n`),
  });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`appkit-fetch-ffmpeg failed: ${message}\n`);
  process.exitCode = 1;
});
