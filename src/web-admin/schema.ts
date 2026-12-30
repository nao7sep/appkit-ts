/**
 * Canonical SQLite / Cloudflare D1 DDL for the four tables owned by
 * `appkit-ts/web-admin`: `admin_users`, `admin_sessions`,
 * `auth_attempt_counters`, and `api_keys`.
 *
 * All timestamps are canonical ISO-8601 UTC strings (`TEXT`). `api_keys`
 * references an opaque `client_id` owned by each host service.
 */
export const WEB_ADMIN_MIGRATION_STATEMENTS: readonly string[] = Object.freeze([
  `CREATE TABLE IF NOT EXISTS admin_users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  totp_secret_enc TEXT,
  totp_enabled INTEGER NOT NULL DEFAULT 0 CHECK (totp_enabled IN (0, 1)),
  totp_last_step INTEGER,
  suspended_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS admin_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  pre_auth INTEGER NOT NULL DEFAULT 0 CHECK (pre_auth IN (0, 1)),
  expires_at TEXT NOT NULL,
  hard_expires_at TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS idx_admin_sessions_user_id ON admin_sessions(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires_at ON admin_sessions(expires_at)`,
  `CREATE TABLE IF NOT EXISTS auth_attempt_counters (
  bucket TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  window_started_at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  label TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_last4 TEXT NOT NULL,
  key_hash TEXT UNIQUE NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS idx_api_keys_client_revoked ON api_keys(client_id, revoked_at)`,
]);

export const WEB_ADMIN_SCHEMA_SQL: string = `${WEB_ADMIN_MIGRATION_STATEMENTS.join(";\n\n")};\n`;
