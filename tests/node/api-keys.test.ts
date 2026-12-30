const { openCallCount } = vi.hoisted(() => ({ openCallCount: { value: 0 } }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: (...args: Parameters<typeof actual.open>) => {
      openCallCount.value += 1;
      return actual.open(...args);
    },
  };
});

import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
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
    // Fixed known-plaintext cross-language vector: reverse("sk-test-1234") = "4321-tset-ks" -> base64 "NDMyMS10c2V0LWtz"
    expect(obfuscateSecret("sk-test-1234")).toBe("obf:NDMyMS10c2V0LWtz");
    expect(deobfuscateSecret("obf:NDMyMS10c2V0LWtz")).toBe("sk-test-1234");

    const encoded = obfuscateSecret("sk-test-日本語-12345");
    expect(encoded.startsWith("obf:")).toBe(true);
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

  it("matches stored key IDs case-insensitively and cleans up all case variants on write and clear", async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, "api-keys.json");

    await writeFile(
      filePath,
      JSON.stringify({
        format: "demo/api-keys@1",
        keys: {
          Gemini: obfuscateSecret("mixed-case-key"),
          GEMINI: obfuscateSecret("upper-case-key"),
          openai: obfuscateSecret("exact-openai"),
          OpenAI: obfuscateSecret("variant-openai"),
        },
      }),
      "utf8",
    );

    const store = createApiKeyStore({ filePath, owner: "demo", env: {} });

    // Exact match wins over case variant when both exist.
    expect(await store.peek("openai")).toBe("exact-openai");
    expect(await store.resolve("openai")).toEqual({
      value: "exact-openai",
      source: "file",
    });

    // Falls back to case-insensitive match when exact lowercase key is absent.
    expect(await store.hasStored("gemini")).toBe(true);
    expect(await store.peek("gemini")).toBe("mixed-case-key");
    expect(await store.resolve("gemini")).toEqual({
      value: "mixed-case-key",
      source: "file",
    });

    // Writing removes ALL case variants and writes the normalized lowercase ID.
    await store.write("Gemini", "updated-gemini-key");
    const afterWrite = JSON.parse(await readFile(filePath, "utf8"));
    expect(Object.keys(afterWrite.keys).filter((k) => k.toLowerCase() === "gemini")).toEqual([
      "gemini",
    ]);
    expect(await store.peek("gemini")).toBe("updated-gemini-key");

    // Clearing removes ALL case variants.
    await store.clear("OPENAI");
    const afterClear = JSON.parse(await readFile(filePath, "utf8"));
    expect(Object.keys(afterClear.keys).filter((k) => k.toLowerCase() === "openai")).toEqual([]);
    expect(await store.peek("openai")).toBeNull();
  });

  it("leaves refused malformed or newer-format files untouched without chmodding to 0o600", async () => {
    if (process.platform === "win32") return;

    const dir = await makeTempDir();
    const malformedPath = join(dir, "malformed.json");
    await writeFile(malformedPath, "{not valid json", "utf8");
    await chmod(malformedPath, 0o644);

    const malformedResult = await readApiKeysFile(malformedPath, { owner: "demo" });
    expect(malformedResult.status).toBe("invalid");
    expect(malformedResult.permissionWarning).not.toBeNull();
    expect((await stat(malformedPath)).mode & 0o777).toBe(0o644);

    const newerPath = join(dir, "newer.json");
    await writeFile(
      newerPath,
      JSON.stringify({ format: "demo/api-keys@2", keys: {} }),
      "utf8",
    );
    await chmod(newerPath, 0o644);

    const newerResult = await readApiKeysFile(newerPath, { owner: "demo" });
    expect(newerResult.status).toBe("newer");
    expect(newerResult.permissionWarning).not.toBeNull();
    expect((await stat(newerPath)).mode & 0o777).toBe(0o644);

    // Valid file DOES get tightened to 0o600.
    const validPath = join(dir, "valid.json");
    await writeFile(
      validPath,
      JSON.stringify({ format: "demo/api-keys@1", keys: {} }),
      "utf8",
    );
    await chmod(validPath, 0o644);

    const validResult = await readApiKeysFile(validPath, { owner: "demo" });
    expect(validResult.status).toBe("ok");
    expect(validResult.permissionWarning).toBeNull();
    expect((await stat(validPath)).mode & 0o777).toBe(0o600);
  });

  it("rejects non-plain-object keys values (arrays, null, primitives)", async () => {
    const dir = await makeTempDir();
    for (const [index, badKeys] of [[], null, "not-a-map", 42, true].entries()) {
      const filePath = join(dir, `bad-keys-${index}.json`);
      await writeFile(
        filePath,
        JSON.stringify({ format: "demo/api-keys@1", keys: badKeys }),
        "utf8",
      );
      if (process.platform !== "win32") {
        await chmod(filePath, 0o644);
      }

      const result = await readApiKeysFile(filePath, { owner: "demo" });
      expect(result.status).toBe("invalid");
      if (process.platform !== "win32") {
        expect((await stat(filePath)).mode & 0o777).toBe(0o644);
      }
    }
  });

  it("reports status in a single file read and notifies onMalformedValue on reads", async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, "api-keys.json");
    const malformedCalls: string[] = [];
    const env: NodeJS.ProcessEnv = { OPENAI_API_KEY: "sk-env-openai-123456" };
    const store = createApiKeyStore({
      filePath,
      owner: "demo",
      env,
      onMalformedValue: (keyId) => malformedCalls.push(keyId),
    });

    // Missing file
    expect(await store.status("openai")).toEqual({
      fileState: "missing",
      hasEnv: true,
      hasStored: false,
      malformed: false,
      storedMask: null,
    });

    // Valid stored key + malformed obf: value + non-string value
    await writeFile(
      filePath,
      JSON.stringify({
        format: "demo/api-keys@1",
        keys: {
          openai: obfuscateSecret("sk-proj-stored-9876"),
          anthropic: "obf:not-valid!!!",
          gemini: 12345,
        },
      }),
      "utf8",
    );

    openCallCount.value = 0;
    const okStatus = await store.status("openai");
    expect(okStatus).toEqual({
      fileState: "ok",
      version: 1,
      hasEnv: true,
      hasStored: true,
      malformed: false,
      storedMask: maskApiKeyPreview("sk-proj-stored-9876"),
    });
    expect(openCallCount.value).toBe(1);

    // onMalformedValue fires for hasStored, peek, resolve (when env absent), and status
    expect(await store.hasStored("Anthropic")).toBe(false);
    expect(await store.peek("anthropic")).toBeNull();
    expect(await store.resolve("anthropic")).toBeNull();
    expect(await store.status("anthropic")).toEqual({
      fileState: "ok",
      version: 1,
      hasEnv: false,
      hasStored: false,
      malformed: true,
      storedMask: null,
    });
    expect(await store.status("gemini")).toEqual({
      fileState: "ok",
      version: 1,
      hasEnv: false,
      hasStored: false,
      malformed: true,
      storedMask: null,
    });
    expect(malformedCalls).toEqual([
      "anthropic",
      "anthropic",
      "anthropic",
      "anthropic",
      "gemini",
    ]);

    // Newer format file
    await writeFile(
      filePath,
      JSON.stringify({ format: "demo/api-keys@3", keys: {} }),
      "utf8",
    );
    expect(await store.status("openai")).toEqual({
      fileState: "newer",
      version: 3,
      hasEnv: true,
      hasStored: false,
      malformed: false,
      storedMask: null,
    });

    // Invalid JSON file
    await writeFile(filePath, "{secret-leak", "utf8");
    const invalidStatus = await store.status("anthropic");
    expect(invalidStatus.fileState).toBe("invalid");
    expect(invalidStatus.reason).toBeTruthy();
    expect(invalidStatus.reason).not.toContain("secret-leak");
    expect(invalidStatus.hasEnv).toBe(false);
    expect(invalidStatus.hasStored).toBe(false);
    expect(invalidStatus.malformed).toBe(false);
    expect(invalidStatus.storedMask).toBeNull();
  });
});
