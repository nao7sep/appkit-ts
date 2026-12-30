export type SqlParam = string | number | null | Uint8Array;

export interface SqlStatement {
  readonly sql: string;
  readonly params?: readonly SqlParam[];
}

export interface SqlExecuteResult {
  readonly changes: number;
}

/**
 * Minimal async SQLite/D1 database contract implemented by host runtimes
 * (Cloudflare D1 and Node.js `node:sqlite`).
 */
export interface WebAdminDb {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: readonly SqlParam[],
  ): Promise<T[]>;
  execute(sql: string, params?: readonly SqlParam[]): Promise<SqlExecuteResult>;
  batch(statements: readonly SqlStatement[]): Promise<SqlExecuteResult[]>;
}

export interface AdminUserRecord {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
  readonly totpEnabled: boolean;
  readonly suspendedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AdminSessionRecord {
  readonly id: string;
  readonly userId: string;
  readonly preAuth: boolean;
  readonly expiresAt: string;
  readonly hardExpiresAt: string;
  readonly ip: string | null;
  readonly userAgent: string | null;
  readonly createdAt: string;
}

export interface ApiKeyRecord {
  readonly id: string;
  readonly clientId: string;
  readonly label: string;
  readonly keyPrefix: string;
  readonly keyLast4: string;
  readonly revokedAt: string | null;
  readonly createdAt: string;
}

export interface CreatedApiKey {
  readonly key: string;
  readonly record: ApiKeyRecord;
}

export interface RateLimitPolicy {
  readonly maxAttempts: number;
  readonly windowMs: number;
}

export interface SessionPolicy {
  /** Idle session lifetime in milliseconds. Default: 8 hours. */
  readonly idleTtlMs: number;
  /** Absolute maximum session lifetime in milliseconds. Default: 24 hours. */
  readonly hardTtlMs: number;
  /** Pre-auth (TOTP pending) session lifetime in milliseconds. Default: 10 minutes. */
  readonly preAuthTtlMs: number;
}

export const DEFAULT_SESSION_POLICY: Readonly<SessionPolicy> = Object.freeze({
  idleTtlMs: 8 * 60 * 60 * 1000,
  hardTtlMs: 24 * 60 * 60 * 1000,
  preAuthTtlMs: 10 * 60 * 1000,
});

export const DEFAULT_LOGIN_RATE_LIMIT: Readonly<RateLimitPolicy> = Object.freeze({
  maxAttempts: 10,
  windowMs: 15 * 60 * 1000,
});

export const DEFAULT_TOTP_RATE_LIMIT: Readonly<RateLimitPolicy> = Object.freeze({
  maxAttempts: 5,
  windowMs: 15 * 60 * 1000,
});
