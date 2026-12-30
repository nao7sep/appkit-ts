import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from "node:crypto";

/**
 * Workers-safe scrypt parameters (`~16 MiB` RAM, fitting well inside
 * Cloudflare Workers Paid's 128 MiB isolate memory ceiling).
 */
export const SCRYPT_PARAMS = Object.freeze({
  N: 16384,
  r: 8,
  p: 1,
  keyLen: 32,
  maxmem: 32 * 1024 * 1024,
});

const MAX_VERIFY_SCRYPT_N = 16384;
const MAX_VERIFY_SCRYPT_R = 8;
const MAX_VERIFY_SCRYPT_P = 2;
const AES_GCM_IV_BYTES = 12;
const AES_GCM_TAG_BYTES = 16;
const MASTER_KEY_BYTES = 32;
const VERSIONED_PREFIX_RE = /^(v[1-9]\d*):([A-Za-z0-9_-]+)$/;

export function toIsoUtc(now: Date | number | undefined): string {
  const date = now === undefined ? new Date() : now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError("Invalid timestamp.");
  }
  return date.toISOString();
}

export function sha256Bytes(input: string | Uint8Array): Buffer {
  return createHash("sha256").update(input).digest();
}

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * Constant-time equality for UTF-8 strings or byte arrays without leaking
 * length differences through early exits.
 */
export function constantTimeEqual(
  a: string | Uint8Array,
  b: string | Uint8Array,
): boolean {
  return timingSafeEqual(sha256Bytes(a), sha256Bytes(b));
}

/** Generate an opaque 16-byte (128-bit) lowercase hex identifier. */
export function randomId(bytes = 16): string {
  if (!Number.isInteger(bytes) || bytes < 8 || bytes > 64) {
    throw new RangeError("randomId byte length must be an integer between 8 and 64.");
  }
  return randomBytes(bytes).toString("hex");
}

/** Generate a high-entropy URL-safe random token (default 32 bytes / 256 bits). */
export function randomToken(bytes = 32): string {
  if (!Number.isInteger(bytes) || bytes < 16 || bytes > 128) {
    throw new RangeError("randomToken byte length must be an integer between 16 and 128.");
  }
  return randomBytes(bytes).toString("base64url");
}

function scryptAsync(
  password: string,
  salt: Uint8Array,
  keyLen: number,
  options: { N: number; r: number; p: number; maxmem: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLen, options, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

/**
 * Hash a password with `scrypt` into a self-describing string:
 * `scrypt$<N>$<r>$<p>$<salt-b64url>$<dk-b64url>`.
 */
export async function hashPassword(password: string): Promise<string> {
  if (typeof password !== "string" || password.length === 0) {
    throw new RangeError("Password must be a non-empty string.");
  }
  const salt = randomBytes(16);
  const derived = await scryptAsync(password, salt, SCRYPT_PARAMS.keyLen, {
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
    maxmem: SCRYPT_PARAMS.maxmem,
  });
  return `scrypt$${SCRYPT_PARAMS.N}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

/** Verify a password against a stored `scrypt$...` hash in constant time. */
export async function verifyPassword(
  password: string,
  storedHash: string,
): Promise<boolean> {
  if (typeof password !== "string" || typeof storedHash !== "string") {
    return false;
  }
  const parts = storedHash.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") {
    return false;
  }
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (
    !Number.isInteger(N) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    N < 1024 ||
    N > MAX_VERIFY_SCRYPT_N ||
    (N & (N - 1)) !== 0 ||
    r < 1 ||
    r > MAX_VERIFY_SCRYPT_R ||
    p < 1 ||
    p > MAX_VERIFY_SCRYPT_P
  ) {
    return false;
  }

  if (!/^[A-Za-z0-9_-]+$/.test(parts[4]!) || !/^[A-Za-z0-9_-]+$/.test(parts[5]!)) {
    return false;
  }
  const salt = Buffer.from(parts[4]!, "base64url");
  const expected = Buffer.from(parts[5]!, "base64url");
  if (salt.length < 8 || expected.length < 16 || expected.length > 64) {
    return false;
  }

  const actual = await scryptAsync(password, salt, expected.length, {
    N,
    r,
    p,
    maxmem: SCRYPT_PARAMS.maxmem,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Parse a 32-byte AES-256 master key supplied as 64 hex characters or
 * base64/base64url text. Rejects keys that do not decode to exactly 32 bytes.
 */
export function parseMasterKey(raw: string): Uint8Array {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  const normalized = trimmed.replace(/-/g, "+").replace(/_/g, "/");
  if (/^[A-Za-z0-9+/]+=*$/.test(normalized)) {
    const decoded = Buffer.from(normalized, "base64");
    if (decoded.length === MASTER_KEY_BYTES) {
      return decoded;
    }
  }
  throw new RangeError("Encryption master key must decode to exactly 32 bytes (64 hex chars or 32-byte base64/base64url).");
}

function assertMasterKey(key: Uint8Array): Uint8Array {
  if (!(key instanceof Uint8Array) || key.byteLength !== MASTER_KEY_BYTES) {
    throw new RangeError("Encryption key must be a 32-byte Uint8Array.");
  }
  return key;
}

/**
 * Encrypt UTF-8 plaintext using AES-256-GCM with mandatory AAD binding and a
 * version prefix (`v1:<base64url(iv || ciphertext || tag)>`).
 */
export function encryptVersioned(
  plaintext: string,
  key: Uint8Array,
  aad: string,
  version = "v1",
): string {
  assertMasterKey(key);
  if (!/^v[1-9]\d*$/.test(version)) {
    throw new RangeError(`Invalid ciphertext version prefix: ${version}`);
  }
  if (aad.length === 0) {
    throw new RangeError("AAD must be a non-empty string.");
  }
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${version}\0${aad}`, "utf8"));
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const payload = Buffer.concat([iv, encrypted, tag]).toString("base64url");
  return `${version}:${payload}`;
}

function decryptPayloadWithKey(
  packed: Buffer,
  key: Uint8Array,
  boundAad: string,
): string {
  assertMasterKey(key);
  const iv = packed.subarray(0, AES_GCM_IV_BYTES);
  const tag = packed.subarray(packed.length - AES_GCM_TAG_BYTES);
  const ciphertext = packed.subarray(AES_GCM_IV_BYTES, packed.length - AES_GCM_TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.from(boundAad, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

export interface DecryptedVersionedResult {
  readonly plaintext: string;
  readonly version: string;
  readonly usedPreviousKey: boolean;
}

/**
 * Decrypt a versioned AES-256-GCM ciphertext (`v<n>:<base64url>`) with its
 * version prefix bound into the GCM AAD, trying the primary key first and
 * optional previous keys for zero-downtime key rotation.
 */
export function decryptVersionedDetailed(
  ciphertext: string,
  key: Uint8Array,
  aad: string,
  previousKeys: readonly Uint8Array[] = [],
): DecryptedVersionedResult {
  if (aad.length === 0) {
    throw new RangeError("AAD must be a non-empty string.");
  }
  const match = VERSIONED_PREFIX_RE.exec(ciphertext);
  if (!match) {
    throw new Error("Malformed versioned ciphertext.");
  }
  const version = match[1]!;
  const packed = Buffer.from(match[2]!, "base64url");
  if (packed.length < AES_GCM_IV_BYTES + AES_GCM_TAG_BYTES) {
    throw new Error("Truncated versioned ciphertext.");
  }

  const boundAad = `${version}\0${aad}`;
  const keys = [key, ...previousKeys];
  let lastError: unknown;
  for (let i = 0; i < keys.length; i++) {
    try {
      return {
        plaintext: decryptPayloadWithKey(packed, keys[i]!, boundAad),
        version,
        usedPreviousKey: i > 0,
      };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Failed to decrypt ciphertext.");
}

export function decryptVersioned(
  ciphertext: string,
  key: Uint8Array,
  aad: string,
  previousKeys: readonly Uint8Array[] = [],
): string {
  return decryptVersionedDetailed(ciphertext, key, aad, previousKeys).plaintext;
}
