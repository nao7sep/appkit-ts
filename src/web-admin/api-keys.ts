import { randomId, randomToken, sha256Hex, toIsoUtc } from "./crypto.js";
import type { ApiKeyRecord, CreatedApiKey, WebAdminDb } from "./types.js";

const KEY_PREFIX_RE = /^[a-z][a-z0-9_-]{0,15}$/;
const API_KEY_SECRET_BYTES = 32;
// 32 random bytes encoded as unpadded base64url is always 43 characters.
const API_KEY_SECRET_CHARS = 43;

interface ApiKeyRow extends Record<string, unknown> {
  id: string;
  client_id: string;
  label: string;
  key_prefix: string;
  key_last4: string;
  key_hash: string;
  revoked_at: string | null;
  created_at: string;
}

function mapApiKeyRow(row: ApiKeyRow): ApiKeyRecord {
  return {
    id: row.id,
    clientId: row.client_id,
    label: row.label,
    keyPrefix: row.key_prefix,
    keyLast4: row.key_last4,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  };
}

/**
 * Create a new 32-byte (256-bit) CSPRNG client API key scoped to an opaque
 * `clientId`. The plaintext key is returned once; only its SHA-256 hash and
 * non-secret display prefix/last4 are stored. Multiple active keys may coexist
 * for zero-downtime key rotation.
 */
export async function createClientApiKey(
  db: WebAdminDb,
  input: {
    readonly clientId: string;
    readonly label: string;
    readonly prefix: string;
    readonly now?: Date | number;
  },
): Promise<CreatedApiKey> {
  const clientId = input.clientId.trim();
  const label = input.label.trim();
  const prefix = input.prefix.trim();
  if (clientId.length === 0) {
    throw new RangeError("clientId must be non-empty.");
  }
  if (label.length === 0) {
    throw new RangeError("label must be non-empty.");
  }
  if (!KEY_PREFIX_RE.test(prefix)) {
    throw new RangeError(`Invalid API key prefix: '${prefix}'.`);
  }

  const secret = randomToken(API_KEY_SECRET_BYTES);
  const fullKey = `${prefix}${secret}`;
  const keyPrefix = `${prefix}${secret.slice(0, 6)}`;
  const keyLast4 = secret.slice(-4);
  const keyHash = sha256Hex(fullKey);
  const id = randomId();
  const createdAt = toIsoUtc(input.now);

  await db.execute(
    `INSERT INTO api_keys
       (id, client_id, label, key_prefix, key_last4, key_hash, revoked_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
    [id, clientId, label, keyPrefix, keyLast4, keyHash, createdAt],
  );

  return {
    key: fullKey,
    record: {
      id,
      clientId,
      label,
      keyPrefix,
      keyLast4,
      revokedAt: null,
      createdAt,
    },
  };
}

/**
 * Verify a raw client API key by indexed SHA-256 hash lookup (and optional
 * exact issuance prefix check). Performs zero per-request database writes
 * (no synchronous `last_used_at` update).
 */
export async function verifyClientApiKey(
  db: WebAdminDb,
  rawKey: string,
  options: { readonly expectedPrefix?: string } = {},
): Promise<ApiKeyRecord | null> {
  if (typeof rawKey !== "string" || rawKey.length === 0 || /\s/.test(rawKey)) {
    return null;
  }
  if (options.expectedPrefix !== undefined) {
    if (
      rawKey.length <= API_KEY_SECRET_CHARS ||
      rawKey.slice(0, rawKey.length - API_KEY_SECRET_CHARS) !== options.expectedPrefix
    ) {
      return null;
    }
  }
  const keyHash = sha256Hex(rawKey);
  const rows = await db.query<ApiKeyRow>(
    "SELECT * FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL",
    [keyHash],
  );
  const row = rows[0];
  return row ? mapApiKeyRow(row) : null;
}

/** List API key metadata (never hashes), optionally filtered to one `clientId`. */
export async function listClientApiKeys(
  db: WebAdminDb,
  clientId?: string,
): Promise<ApiKeyRecord[]> {
  const rows =
    clientId !== undefined
      ? await db.query<ApiKeyRow>(
          "SELECT * FROM api_keys WHERE client_id = ? ORDER BY created_at DESC",
          [clientId],
        )
      : await db.query<ApiKeyRow>(
          "SELECT * FROM api_keys ORDER BY created_at DESC",
        );
  return rows.map(mapApiKeyRow);
}

/** Revoke an active client API key. Returns `true` if a row was revoked. */
export async function revokeClientApiKey(
  db: WebAdminDb,
  keyId: string,
  options: { readonly now?: Date | number } = {},
): Promise<boolean> {
  const revokedAt = toIsoUtc(options.now);
  const res = await db.execute(
    "UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
    [revokedAt, keyId],
  );
  return res.changes > 0;
}
