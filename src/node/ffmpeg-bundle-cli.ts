#!/usr/bin/env node
import { parseArgs } from "node:util";
import {
  ensureBundledFfmpeg,
  type FfmpegBundleLayout,
  type FfmpegToolName,
} from "./ffmpeg-bundle.js";

function usage(): string {
  return [
    "Usage: appkit-fetch-ffmpeg --dest <dir> [--tools ffmpeg,ffprobe] [--layout flat|tauri-sidecar]",
    "",
    "Fetches pinned pure-GPLv3 FFmpeg binaries verified by SHA-256.",
  ].join("\n");
}

async function main(): Promise<void> {
  const parsed = parseArgs({
    options: {
      dest: { type: "string" },
      tools: { type: "string", default: "ffmpeg" },
      layout: { type: "string", default: "flat" },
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

  await ensureBundledFfmpeg({
    destDir,
    tools,
    layout,
    log: (msg) => process.stdout.write(`${msg}\n`),
  });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`appkit-fetch-ffmpeg failed: ${message}\n`);
  process.exitCode = 1;
});
