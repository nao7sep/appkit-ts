import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

// SHA-256 digests of normalized private-repo path segments so this public test
// never embeds private repository names or developer usernames in plaintext.
const PRIVATE_SEGMENT_SHA256 = new Set([
  "f168ccdd91548c5a8c871bd4b9b757c5e889a1672e774bddef4a2714759a7a8f",
  "4a0a339b0c6d0553897752a84115adc81c75812e1743eb2519258e5000f70deb",
  "5f9afd005f063fdf8c19f74068aaac2ad9e05f6eb1dde43a24a33ea31b102141",
  "0017dea7770f7ecff7ab3c20506546129e96bdeba2f544bb8e5414eb79786122",
  "085154084c7427596104bc42f51f59f6d3ffd3d5f49f098210c20449fb7b2c71",
]);

const PATH_TOKEN_RE = /(?:[/\\:])([A-Za-z0-9._-]+)|([A-Za-z0-9._-]+)(?=[/\\])/g;
const GENERIC_TEST_USERNAMES = ["demo", "example", "alice", "bob", "test"].join("|");

const FORBIDDEN_PATTERNS: ReadonlyArray<{ readonly label: string; readonly pattern: RegExp }> = [
  {
    label: "dated private convention/plan slug",
    pattern: /\b20\d{6}-\d{6}-utc-[a-z]{2,}[a-z0-9-]*\b/i,
  },
  {
    label: "local macOS/Linux user home path",
    pattern: new RegExp(
      `[/\\\\](?:Users|home)[/\\\\](?!(?:${GENERIC_TEST_USERNAMES})(?![A-Za-z0-9._-]))([A-Za-z0-9._-]+)`,
      "i",
    ),
  },
  {
    label: "local Windows user home path",
    pattern: new RegExp(
      `[A-Za-z]:(?:\\\\\\\\|\\\\|/)Users(?:\\\\\\\\|\\\\|/)(?!(?:${GENERIC_TEST_USERNAMES})(?![A-Za-z0-9._-]))`,
      "i",
    ),
  },
];

const SKIPPED_DIRS = new Set([".git", "coverage", "dist", "node_modules"]);

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function findBoundaryViolations(
  relPath: string,
  text: string,
  privateDigests: ReadonlySet<string> = PRIVATE_SEGMENT_SHA256,
): string[] {
  const violations: string[] = [];

  for (const match of text.matchAll(PATH_TOKEN_RE)) {
    const rawSegment = (match[1] ?? match[2] ?? "").toLowerCase().replace(/\.git$/, "");
    if (!rawSegment) continue;
    if (privateDigests.has(sha256Hex(rawSegment))) {
      violations.push(`${relPath}: private repository path segment`);
      break;
    }
  }

  for (const { label, pattern } of FORBIDDEN_PATTERNS) {
    if (pattern.test(text)) {
      violations.push(`${relPath}: ${label}`);
    }
  }

  return violations;
}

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
  it("contains zero private repository references or developer local machine paths across all tracked files including itself", () => {
    const files = listFilesToScan();
    expect(files.length).toBeGreaterThan(0);
    expect(files).toContain("tests/no-private-repo-refs.test.ts");

    const violations: string[] = [];
    for (const relPath of files) {
      const fullPath = resolve(REPO_ROOT, relPath);
      if (!existsSync(fullPath)) continue;
      const bytes = readFileSync(fullPath);
      if (bytes.includes(0)) continue;
      violations.push(...findBoundaryViolations(relPath, bytes.toString("utf8")));
    }

    expect(violations).toEqual([]);
  });

  it("detects hashed private path tokens and local user paths while allowing generic test paths", () => {
    const syntheticDigests = new Set([sha256Hex("secret-repo")]);

    expect(
      findBoundaryViolations(
        "fixture.ts",
        'const path = "~/code/secret-repo/sub";',
        syntheticDigests,
      ),
    ).toHaveLength(1);
    expect(
      findBoundaryViolations(
        "fixture.ts",
        'const url = "https://github.com/owner/secret-repo.git";',
        syntheticDigests,
      ),
    ).toHaveLength(1);
    expect(
      findBoundaryViolations(
        "fixture.ts",
        'const rel = "secret-repo/plans/file.md";',
        syntheticDigests,
      ),
    ).toHaveLength(1);
    expect(
      findBoundaryViolations("fixture.ts", "Prose naming secret-repo without delimiters.", syntheticDigests),
    ).toEqual([]);

    expect(
      findBoundaryViolations("fixture.ts", ["", "Users", "demo", "ok"].join("/"), syntheticDigests),
    ).toEqual([]);
    expect(
      findBoundaryViolations("fixture.ts", ["", "home", "alice", "ok"].join("/"), syntheticDigests),
    ).toEqual([]);
    expect(
      findBoundaryViolations("fixture.ts", ["", "Users", "devacct", "code"].join("/"), syntheticDigests),
    ).toHaveLength(1);
    expect(
      findBoundaryViolations("fixture.ts", ["C:", "Us" + "ers", "devacct", "code"].join("\\"), syntheticDigests),
    ).toContain("fixture.ts: local Windows user home path");
    expect(
      findBoundaryViolations("fixture.ts", ["C:", "Us" + "ers", "devacct", "code"].join("\\\\"), syntheticDigests),
    ).toContain("fixture.ts: local Windows user home path");
  });
});
