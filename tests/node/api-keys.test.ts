import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OBFUSCATED_PREFIX,
  apiKeyEnvVar,
  createApiKeyStore,
  deobfuscateSecret,
  isValidApiKeyId,
  maskApiKeyPreview,
  obfuscateSecret,
  readApiKeysFile,
} from "../../src/node/index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "appkit-apikeys-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("node/api-keys codec & validation", () => {
  it("obfuscates and strictly validates canonical base64 payloads", () => {
    const encoded = obfuscateSecret("sk-test-日本語-12345");
    expect(encoded.startsWith(OBFUSCATED_PREFIX)).toBe(true);
    expect(deobfuscateSecret(encoded)).toBe("sk-test-日本語-12345");

    // Untagged plaintext passes through
    expect(deobfuscateSecret("plain-key")).toBe("plain-key");

    // Rejects empty obf:, wrong padding, non-canonical padding bits (AR== vs AQ==), invalid chars
    expect(deobfuscateSecret("obf:")).toBeNull();
    expect(deobfuscateSecret("obf:abc")).toBeNull();
    expect(deobfuscateSecret("obf:AR==")).toBeNull();
    expect(deobfuscateSecret("obf:!!!!")).toBeNull();
  });

  it("derives env vars, validates key IDs, and masks key previews", () => {
    expect(apiKeyEnvVar("anthropic")).toBe("ANTHROPIC_API_KEY");
    expect(apiKeyEnvVar("google.gemini")).toBe("GOOGLE_GEMINI_API_KEY");
    expect(isValidApiKeyId("google.gemini")).toBe(true);
    expect(isValidApiKeyId("Bad_Key")).toBe(false);
    expect(maskApiKeyPreview("short")).toBe("••••••••");
    expect(maskApiKeyPreview("sk-ant-1234567890")).toBe("sk-a••••7890");
  });
});

describe("node/api-keys store", () => {
  it("resolves env over stored key, preserves unknown fields, tightens 0o600, and refuses newer/damaged files", async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, "api-keys.json");
    const env: NodeJS.ProcessEnv = { ANTHROPIC_API_KEY: "  env-secret-key  " };
    const onWarning = vi.fn();

    const store = createApiKeyStore({
      filePath,
      owner: "mumbler",
      env,
      onPermissionWarning: onWarning,
    });

    expect((await store.checkFile()).status).toBe("missing");
    expect(store.hasEnv("anthropic")).toBe(true);
    expect(await store.resolve("anthropic")).toEqual({
      value: "env-secret-key",
      source: "env",
    });

    await store.write("google", "file-gemini-key");
    expect(await store.hasStored("google")).toBe(true);
    expect(await store.peek("google")).toBe("file-gemini-key");
    expect(await store.resolve("google")).toEqual({
      value: "file-gemini-key",
      source: "file",
    });

    const rawSaved = JSON.parse(await readFile(filePath, "utf8"));
    expect(rawSaved.format).toBe("mumbler/api-keys@1");
    expect(rawSaved.keys.google.startsWith("obf:")).toBe(true);

    // Preserve unknown top-level fields on write and tighten loose permissions
    rawSaved.extraField = { kept: true };
    await writeFile(filePath, JSON.stringify(rawSaved), "utf8");
    if (process.platform !== "win32") {
      await chmod(filePath, 0o644);
    }

    await store.write("openai", "openai-secret");
    const afterUpdate = JSON.parse(await readFile(filePath, "utf8"));
    expect(afterUpdate.extraField).toEqual({ kept: true });
    if (process.platform !== "win32") {
      expect((await stat(filePath)).mode & 0o777).toBe(0o600);
    }

    await store.clear("openai");
    expect(await store.peek("openai")).toBeNull();

    // Detached write method clearing with blank value does not rely on `this`.
    const { write: detachedWrite } = store;
    await detachedWrite("google", "   ");
    expect(await store.peek("google")).toBeNull();

    // Malformed JSON does NOT leak raw secret bytes in error reason
    await writeFile(filePath, '{"keys": {"google": "super-secret-leak-999"', "utf8");
    const bad = await readApiKeysFile(filePath, { owner: "mumbler" });
    expect(bad.status).toBe("invalid");
    if (bad.status === "invalid") {
      expect(bad.reason).not.toContain("super-secret-leak-999");
    }
    await expect(store.write("google", "new")).rejects.toThrow(/Refusing to overwrite/);

    // Newer format version refuses overwrite
    await writeFile(
      filePath,
      JSON.stringify({ format: "mumbler/api-keys@9", keys: {} }),
      "utf8",
    );
    expect((await store.checkFile()).status).toBe("newer");
    await expect(store.write("google", "new")).rejects.toThrow(/newer format version 9/);
  });
});
