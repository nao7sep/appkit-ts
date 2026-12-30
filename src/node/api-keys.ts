import { open, type FileHandle } from "node:fs/promises";
import {
  checkFileHeader,
  formatHeader,
  isRecord,
  withFileHeader,
} from "../core/store-format.js";
import { writeFileAtomic } from "./atomic-file.js";
import {
  isErrnoWithCode,
  tightenHandlePermissions,
  tightenPathPermissionsSync,
} from "./internal.js";

const OBFUSCATED_PREFIX = "obf:" as const;
const API_KEY_ID_RE = /^[a-z0-9]+(\.[a-z0-9]+)*$/;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Obfuscate a plaintext API key for local storage using `obf:` + base64 of
 * reversed UTF-8 bytes.
 */
export function obfuscateSecret(plain: string): string {
  const reversed = Buffer.from(plain, "utf8").reverse();
  return `${OBFUSCATED_PREFIX}${reversed.toString("base64")}`;
}

/**
 * Decode a stored secret string. Untagged values are returned as plaintext
 * (supporting manually edited files). `obf:`-prefixed values must be non-empty,
 * strictly canonical base64; malformed payloads return `null`.
 */
export function deobfuscateSecret(stored: string): string | null {
  if (!stored.startsWith(OBFUSCATED_PREFIX)) {
    return stored;
  }

  const payload = stored.slice(OBFUSCATED_PREFIX.length);
  if (
    payload.length === 0 ||
    payload.length % 4 !== 0 ||
    !STRICT_BASE64_RE.test(payload)
  ) {
    return null;
  }

  const decoded = Buffer.from(payload, "base64");
  // Reject non-canonical trailing padding bits or silently ignored characters.
  if (decoded.toString("base64") !== payload) {
    return null;
  }

  return decoded.reverse().toString("utf8");
}

export function isValidApiKeyId(keyId: string): boolean {
  return API_KEY_ID_RE.test(keyId);
}

/**
 * Derive the environment override name `<ID>_API_KEY` for a provider key ID
 * (dots become underscores, e.g. `"google.gemini"` -> `"GOOGLE_GEMINI_API_KEY"`).
 */
export function apiKeyEnvVar(keyId: string): string {
  return `${keyId.toUpperCase().replaceAll(".", "_")}_API_KEY`;
}

/**
 * Render a safe short preview of an API key without leaking its secret middle.
 */
export function maskApiKeyPreview(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length <= 8) return "••••••••";
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

/**
 * Tighten an already-open secret file handle's permissions to owner-only
 * (`0o600`) on POSIX. Returns a warning string if permissions could not be
 * tightened, or `null` when already restricted or successfully tightened.
 */
export function tightenOpenFilePermissions(
  handle: FileHandle,
  label = "API keys file",
): Promise<string | null> {
  return tightenHandlePermissions(handle, 0o600, label);
}

/**
 * Synchronously tighten a secret file's permissions to owner-only (`0o600`) on
 * POSIX. Returns a warning string if permissions could not be tightened, or `null`.
 */
export function tightenSecretFilePermissionsSync(
  filePath: string,
): string | null {
  return tightenPathPermissionsSync(filePath, 0o600, "API keys file");
}

export interface ApiKeysFileHeaderSpec {
  readonly owner: string;
  readonly kind?: string;
  readonly supportedVersion?: number;
}

export type ApiKeysFileReadResult =
  | { readonly status: "missing"; readonly permissionWarning: null }
  | {
      readonly status: "ok";
      readonly version: number;
      readonly document: Record<string, unknown>;
      readonly permissionWarning: string | null;
    }
  | {
      readonly status: "newer";
      readonly version: number;
      readonly permissionWarning: string | null;
    }
  | {
      readonly status: "invalid";
      readonly reason: string;
      readonly permissionWarning: string | null;
    }
  | {
      readonly status: "unreadable";
      readonly reason: string;
      readonly permissionWarning: null;
    };

/**
 * Read and validate an `api-keys.json` file with TOCTOU-free `0o600` permission
 * tightening on the open `FileHandle` and sanitized JSON parse errors (so
 * malformed file bytes containing secrets never leak into logs or alerts).
 */
export async function readApiKeysFile(
  filePath: string,
  spec: ApiKeysFileHeaderSpec,
): Promise<ApiKeysFileReadResult> {
  const kind = spec.kind ?? "api-keys";
  const supportedVersion = spec.supportedVersion ?? 1;

  let handle;
  try {
    handle = await open(filePath, "r");
  } catch (error: unknown) {
    if (isErrnoWithCode(error, "ENOENT")) {
      return { status: "missing", permissionWarning: null };
    }
    const reason = error instanceof Error ? error.message : String(error);
    return { status: "unreadable", reason, permissionWarning: null };
  }

  let fileMode: number | null = null;
  let rawText: string;
  try {
    try {
      if (process.platform !== "win32") {
        const info = await handle.stat();
        fileMode = info.mode;
      }
      rawText = await handle.readFile({ encoding: "utf8" });
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      return { status: "unreadable", reason, permissionWarning: null };
    }

    const looseMode = fileMode !== null && (fileMode & 0o077) !== 0;
    const looseWarning = looseMode
      ? "The API keys file is readable by other users (expected owner-only 0o600)."
      : null;

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      // Deliberately omit SyntaxError text so raw secret fragments cannot leak.
      // Leave malformed files untouched on disk (do not chmod before validation).
      return {
        status: "invalid",
        reason: "The API keys file is not valid JSON.",
        permissionWarning: looseWarning,
      };
    }

    const check = checkFileHeader(parsed, {
      owner: spec.owner,
      kind,
      supportedVersion,
    });

    if (check.status === "newer") {
      return { status: "newer", version: check.version, permissionWarning: looseWarning };
    }
    if (check.status === "invalid" || !isRecord(parsed)) {
      return {
        status: "invalid",
        reason: `Expected format "${formatHeader(spec.owner, kind, supportedVersion)}".`,
        permissionWarning: looseWarning,
      };
    }
    if (Object.hasOwn(parsed, "keys") && !isRecord(parsed.keys)) {
      return {
        status: "invalid",
        reason: 'Expected "keys" to be a JSON object.',
        permissionWarning: looseWarning,
      };
    }

    const permissionWarning = looseMode
      ? await tightenOpenFilePermissions(handle, "API keys file")
      : null;

    return {
      status: "ok",
      version: check.version,
      document: parsed,
      permissionWarning,
    };
  } finally {
    await handle.close().catch(() => {});
  }
}

export interface ApiKeyStoreOptions {
  readonly filePath: string;
  readonly owner: string;
  readonly kind?: string;
  readonly supportedVersion?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly onPermissionWarning?: (warning: string) => void;
  readonly onMalformedValue?: (keyId: string) => void;
}

export type ApiKeyFileState = ApiKeysFileReadResult["status"];

export interface ApiKeyStatus {
  readonly fileState: ApiKeyFileState;
  readonly version?: number;
  readonly reason?: string;
  readonly hasEnv: boolean;
  readonly hasStored: boolean;
  readonly storedMask: string | null;
}

export interface ResolvedApiKey {
  readonly value: string;
  readonly source: "env" | "file";
}

export interface ApiKeyStore {
  checkFile(): Promise<ApiKeysFileReadResult>;
  hasEnv(keyId: string): boolean;
  hasStored(keyId: string): Promise<boolean>;
  peek(keyId: string): Promise<string | null>;
  status(keyId: string): Promise<ApiKeyStatus>;
  resolve(keyId: string): Promise<ResolvedApiKey | null>;
  write(keyId: string, value: string): Promise<void>;
  clear(keyId: string): Promise<void>;
}

/**
 * Create a serialized flat-map `api-keys.json` store (`{ format, keys }`)
 * supporting `<ID>_API_KEY` env overrides, `obf:` encoding, `0o600` atomic
 * writes, unknown field preservation, and refusal to overwrite newer or
 * unreadable files.
 */
export function createApiKeyStore(options: ApiKeyStoreOptions): ApiKeyStore {
  const {
    filePath,
    owner,
    kind = "api-keys",
    supportedVersion = 1,
    env = process.env,
    onPermissionWarning,
    onMalformedValue,
  } = options;

  let warnedPermission = false;
  let tail: Promise<unknown> = Promise.resolve();

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = tail.then(task, task);
    tail = next.catch(() => {});
    return next;
  }

  function normalizeKeyId(keyId: string): string {
    const normalized = keyId.toLowerCase();
    if (!isValidApiKeyId(normalized)) {
      throw new RangeError(`Invalid API key identifier "${keyId}".`);
    }
    return normalized;
  }

  function readEnvValue(keyId: string): string | null {
    const raw = env[apiKeyEnvVar(keyId)];
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  async function inspectFile(): Promise<ApiKeysFileReadResult> {
    const state = await readApiKeysFile(filePath, {
      owner,
      kind,
      supportedVersion,
    });
    if (state.permissionWarning && !warnedPermission) {
      warnedPermission = true;
      onPermissionWarning?.(state.permissionWarning);
    }
    return state;
  }

  function extractStoredKey(
    state: ApiKeysFileReadResult,
    keyId: string,
  ): string | null {
    if (state.status !== "ok") return null;
    const keys = state.document.keys;
    if (!isRecord(keys)) return null;
    let raw: unknown;
    if (Object.hasOwn(keys, keyId)) {
      raw = keys[keyId];
    } else {
      const lower = keyId.toLowerCase();
      for (const [k, v] of Object.entries(keys)) {
        if (k.toLowerCase() === lower) {
          raw = v;
          break;
        }
      }
    }
    if (typeof raw !== "string") return null;
    const decoded = deobfuscateSecret(raw);
    if (decoded === null) {
      onMalformedValue?.(keyId);
      return null;
    }
    const trimmed = decoded.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  function removeCaseVariants(keys: Record<string, string>, normalizedId: string): void {
    for (const existingKey of Object.keys(keys)) {
      if (existingKey.toLowerCase() === normalizedId) {
        delete keys[existingKey];
      }
    }
  }

  async function mutateKeys(
    mutate: (keys: Record<string, string>) => void,
  ): Promise<void> {
    const state = await inspectFile();
    if (state.status === "newer") {
      throw new Error(
        `Refusing to overwrite API keys file from newer format version ${state.version}.`,
      );
    }
    if (state.status === "invalid" || state.status === "unreadable") {
      throw new Error(`Refusing to overwrite API keys file: ${state.reason}`);
    }

    const baseDocument = state.status === "ok" ? { ...state.document } : {};
    const existingKeys: Record<string, string> = {};
    if (isRecord(baseDocument.keys)) {
      for (const [k, v] of Object.entries(baseDocument.keys)) {
        if (typeof v === "string") existingKeys[k] = v;
      }
    }

    const beforeSnapshot = JSON.stringify(existingKeys);
    mutate(existingKeys);
    if (state.status === "ok" && JSON.stringify(existingKeys) === beforeSnapshot) {
      return;
    }

    const nextDoc = withFileHeader(
      { ...baseDocument, keys: existingKeys },
      formatHeader(owner, kind, supportedVersion),
    );
    await writeFileAtomic(filePath, `${JSON.stringify(nextDoc, null, 2)}\n`, {
      mode: 0o600,
    });
  }

  const clear = (keyId: string): Promise<void> => {
    const normalizedId = normalizeKeyId(keyId);
    return enqueue(() =>
      mutateKeys((keys) => {
        removeCaseVariants(keys, normalizedId);
      }),
    );
  };

  return {
    checkFile() {
      return enqueue(() => inspectFile());
    },
    hasEnv(keyId) {
      const normalizedId = normalizeKeyId(keyId);
      return readEnvValue(normalizedId) !== null;
    },
    hasStored(keyId) {
      const normalizedId = normalizeKeyId(keyId);
      return enqueue(async () => {
        const state = await inspectFile();
        return extractStoredKey(state, normalizedId) !== null;
      });
    },
    peek(keyId) {
      const normalizedId = normalizeKeyId(keyId);
      return enqueue(async () => {
        const state = await inspectFile();
        return extractStoredKey(state, normalizedId);
      });
    },
    status(keyId) {
      const normalizedId = normalizeKeyId(keyId);
      const hasEnv = readEnvValue(normalizedId) !== null;
      return enqueue(async () => {
        const state = await inspectFile();
        if (state.status === "ok") {
          const stored = extractStoredKey(state, normalizedId);
          return {
            fileState: "ok",
            version: state.version,
            hasEnv,
            hasStored: stored !== null,
            storedMask: stored !== null ? maskApiKeyPreview(stored) : null,
          };
        }
        if (state.status === "newer") {
          return {
            fileState: "newer",
            version: state.version,
            hasEnv,
            hasStored: false,
            storedMask: null,
          };
        }
        if (state.status === "invalid" || state.status === "unreadable") {
          return {
            fileState: state.status,
            reason: state.reason,
            hasEnv,
            hasStored: false,
            storedMask: null,
          };
        }
        return {
          fileState: "missing",
          hasEnv,
          hasStored: false,
          storedMask: null,
        };
      });
    },
    resolve(keyId) {
      const normalizedId = normalizeKeyId(keyId);
      const fromEnv = readEnvValue(normalizedId);
      if (fromEnv !== null) {
        return Promise.resolve({ value: fromEnv, source: "env" });
      }
      return enqueue(async () => {
        const state = await inspectFile();
        const stored = extractStoredKey(state, normalizedId);
        return stored !== null ? { value: stored, source: "file" } : null;
      });
    },
    write(keyId, value) {
      const normalizedId = normalizeKeyId(keyId);
      const trimmed = value.trim();
      if (trimmed.length === 0) {
        return clear(normalizedId);
      }
      return enqueue(() =>
        mutateKeys((keys) => {
          removeCaseVariants(keys, normalizedId);
          keys[normalizedId] = obfuscateSecret(trimmed);
        }),
      );
    },
    clear,
  };
}
