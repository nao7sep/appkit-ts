import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

const PRIVATE_REPOS = [
  "com" + "pany",
  "per" + "sonal",
  "j-" + "vila",
  "p" + "ub",
  "tas" + "ks",
];
const REPO_GROUP = PRIVATE_REPOS.join("|");
const LOCAL_USER = "nao" + "7sep";
const WINDOWS_USERS_DIR = "U" + "sers";

const FORBIDDEN_PATTERNS: ReadonlyArray<{ readonly label: string; readonly pattern: RegExp }> = [
  {
    label: "private repository root/sibling path",
    pattern: new RegExp(`(?:~|\\.\\.|[/\\\\]code)[/\\\\](?:${REPO_GROUP})\\b`, "i"),
  },
  {
    label: "private repository relative directory reference",
    pattern: new RegExp(`(?<![A-Za-z0-9_-])(?:${REPO_GROUP})[/\\\\]`, "i"),
  },
  {
    label: "private repository remote reference",
    pattern: new RegExp(
      `(?:github\\.com[:/]|git@[^:]+:)[^/\\s"']+/(?:${REPO_GROUP})\\b`,
      "i",
    ),
  },
  {
    label: "dated private convention/plan slug",
    pattern: /\b20\d{6}-\d{6}-utc-[a-z]{2,}[a-z0-9-]*\b/i,
  },
  {
    label: "developer local macOS/Linux user path",
    pattern: new RegExp(`[/\\\\](?:Users|home)[/\\\\]${LOCAL_USER}\\b`, "i"),
  },
  {
    label: "developer local Windows user path",
    pattern: new RegExp(
      `[A-Za-z]:(?:\\\\\\\\|\\\\|/)${WINDOWS_USERS_DIR}(?:\\\\\\\\|\\\\|/)`,
      "i",
    ),
  },
];

const SKIPPED_DIRS = new Set([".git", "coverage", "dist", "node_modules"]);

function collectRepoFiles(directory: string, files: string[] = []): string[] {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) {
        collectRepoFiles(join(directory, entry.name), files);
      }
    } else if (entry.isFile() && !entry.name.endsWith(".tsbuildinfo")) {
      files.push(relative(REPO_ROOT, join(directory, entry.name)));
    }
  }
  return files;
}

function listFilesToScan(): string[] {
  if (existsSync(join(REPO_ROOT, ".git"))) {
    return execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: REPO_ROOT, encoding: "utf8" },
    )
      .split("\0")
      .filter(Boolean);
  }
  return collectRepoFiles(REPO_ROOT);
}

describe("repository boundary", () => {
  it("contains zero private repository references or developer local machine paths", () => {
    const files = listFilesToScan();
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const relPath of files) {
      const fullPath = resolve(REPO_ROOT, relPath);
      if (!existsSync(fullPath)) continue;
      const bytes = readFileSync(fullPath);
      if (bytes.includes(0)) continue;
      const text = bytes.toString("utf8");
      for (const { label, pattern } of FORBIDDEN_PATTERNS) {
        if (pattern.test(text)) {
          violations.push(`${relPath}: ${label}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
