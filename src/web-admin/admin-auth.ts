import {
  decryptVersioned,
  encryptVersioned,
  hashPassword,
  randomId,
  randomToken,
  sha256Hex,
  verifyPassword,
} from "./crypto.js";
import { buildOtpAuthUri, generateTotpSecret, verifyTotpCode } from "./totp.js";
import {
  DEFAULT_LOGIN_RATE_LIMIT,
  DEFAULT_SESSION_POLICY,
  DEFAULT_TOTP_RATE_LIMIT,
  type AdminSessionRecord,
  type AdminUserRecord,
  type RateLimitPolicy,
  type SessionPolicy,
  type WebAdminDb,
} from "./types.js";

// Precomputed valid scrypt hash with Workers-safe params (N=16384, r=8, p=1)
// used when a login email does not exist so timing matches real password checks.
const DUMMY_PASSWORD_HASH =
  "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

interface AdminUserRow extends Record<string, unknown> {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  totp_secret_enc: string | null;
  totp_enabled: number;
  totp_last_step: number | null;
  suspended_at: string | null;
  created_at: string;
  updated_at: string;
}

interface AdminSessionRow extends Record<string, unknown> {
  id: string;
  user_id: string;
  token_hash: string;
  pre_auth: number;
  expires_at: string;
  hard_expires_at: string;
  ip: string | null;
  user_agent: string | null;
  created_at: string;
}

interface SessionWithUserRow extends Record<string, unknown> {
  s_id: string;
  s_user_id: string;
  s_pre_auth: number;
  s_expires_at: string;
  s_hard_expires_at: string;
  s_ip: string | null;
  s_user_agent: string | null;
  s_created_at: string;
  u_id: string;
  u_email: string;
  u_display_name: string;
  u_totp_enabled: number;
  u_suspended_at: string | null;
  u_created_at: string;
  u_updated_at: string;
}

interface AttemptRow extends Record<string, unknown> {
  attempts: number;
  window_started_at: string;
}

function toIsoUtc(now: Date | number | undefined): string {
  const date = now === undefined ? new Date() : now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError("Invalid timestamp.");
  }
  return date.toISOString();
}

function toEpochMs(now: Date | number | undefined): number {
  if (now === undefined) return Date.now();
  const ms = now instanceof Date ? now.getTime() : now;
  if (!Number.isFinite(ms)) {
    throw new RangeError("Invalid timestamp.");
  }
  return ms;
}

export function normalizeAdminEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function totpSecretAad(userId: string): string {
  return `admin_users:totp_secret_enc:${userId}`;
}

function mapUser(row: AdminUserRow): AdminUserRecord {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    totpEnabled: row.totp_enabled === 1,
    suspendedAt: row.suspended_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapSession(row: AdminSessionRow): AdminSessionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    preAuth: row.pre_auth === 1,
    expiresAt: row.expires_at,
    hardExpiresAt: row.hard_expires_at,
    ip: row.ip,
    userAgent: row.user_agent,
    createdAt: row.created_at,
  };
}

export type AuthAttemptCheck =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfterSec: number };

/**
 * Inspect whether any of `buckets` has already reached `policy.maxAttempts`
 * within the current window, without incrementing counters.
 */
async function checkRateLimitBuckets(
  db: WebAdminDb,
  buckets: readonly string[],
  policy: RateLimitPolicy,
  nowMs: number,
): Promise<AuthAttemptCheck> {
  let maxRetryAfterSec = 0;
  for (const bucket of buckets) {
    const rows = await db.query<AttemptRow>(
      "SELECT attempts, window_started_at FROM auth_attempt_counters WHERE bucket = ?",
      [bucket],
    );
    const row = rows[0];
    if (!row) continue;
    const windowStartMs = Date.parse(row.window_started_at);
    if (!Number.isFinite(windowStartMs) || nowMs - windowStartMs >= policy.windowMs) {
      continue;
    }
    if (row.attempts >= policy.maxAttempts) {
      const remainingMs = Math.max(1000, windowStartMs + policy.windowMs - nowMs);
      maxRetryAfterSec = Math.max(maxRetryAfterSec, Math.ceil(remainingMs / 1000));
    }
  }
  return maxRetryAfterSec > 0
    ? { allowed: false, retryAfterSec: maxRetryAfterSec }
    : { allowed: true };
}

/** Atomically increment a failed-attempt bucket, resetting expired windows. */
async function recordFailedAttemptBuckets(
  db: WebAdminDb,
  buckets: readonly string[],
  policy: RateLimitPolicy,
  nowMs: number,
): Promise<void> {
  const nowIso = new Date(nowMs).toISOString();
  const windowCutoffIso = new Date(nowMs - policy.windowMs).toISOString();
  for (const bucket of buckets) {
    await db.execute(
      `INSERT INTO auth_attempt_counters (bucket, attempts, window_started_at)
       VALUES (?, 1, ?)
       ON CONFLICT(bucket) DO UPDATE SET
         attempts = CASE WHEN window_started_at <= ? THEN 1 ELSE attempts + 1 END,
         window_started_at = CASE WHEN window_started_at <= ? THEN excluded.window_started_at ELSE window_started_at END`,
      [bucket, nowIso, windowCutoffIso, windowCutoffIso],
    );
  }
}

async function clearAttemptBuckets(db: WebAdminDb, buckets: readonly string[]): Promise<void> {
  for (const bucket of buckets) {
    await db.execute("DELETE FROM auth_attempt_counters WHERE bucket = ?", [bucket]);
  }
}

export async function createAdminUser(
  db: WebAdminDb,
  input: {
    readonly email: string;
    readonly displayName: string;
    readonly password: string;
    readonly now?: Date | number;
  },
): Promise<AdminUserRecord> {
  const email = normalizeAdminEmail(input.email);
  const displayName = input.displayName.trim();
  if (email.length === 0 || !email.includes("@")) {
    throw new RangeError("Admin email must be a valid non-empty email address.");
  }
  if (displayName.length === 0) {
    throw new RangeError("Admin displayName must be non-empty.");
  }
  const passwordHash = await hashPassword(input.password);
  const id = randomId();
  const nowIso = toIsoUtc(input.now);
  const res = await db.execute(
    `INSERT INTO admin_users
       (id, email, display_name, password_hash, totp_secret_enc, totp_enabled, totp_last_step, suspended_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, 0, NULL, NULL, ?, ?)
     ON CONFLICT(email) DO NOTHING`,
    [id, email, displayName, passwordHash, nowIso, nowIso],
  );
  if (res.changes !== 1) {
    throw new Error(`Admin user with email '${email}' already exists.`);
  }
  return {
    id,
    email,
    displayName,
    totpEnabled: false,
    suspendedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export async function getAdminUserById(
  db: WebAdminDb,
  userId: string,
): Promise<AdminUserRecord | null> {
  const rows = await db.query<AdminUserRow>(
    "SELECT * FROM admin_users WHERE id = ?",
    [userId],
  );
  return rows[0] ? mapUser(rows[0]) : null;
}

export async function getAdminUserByEmail(
  db: WebAdminDb,
  email: string,
): Promise<AdminUserRecord | null> {
  const rows = await db.query<AdminUserRow>(
    "SELECT * FROM admin_users WHERE email = ?",
    [normalizeAdminEmail(email)],
  );
  return rows[0] ? mapUser(rows[0]) : null;
}

/**
 * Update an admin user's password and atomically revoke all existing sessions.
 */
export async function resetAdminPassword(
  db: WebAdminDb,
  input: {
    readonly userId: string;
    readonly newPassword: string;
    readonly now?: Date | number;
  },
): Promise<boolean> {
  const existing = await db.query<{ id: string }>(
    "SELECT id FROM admin_users WHERE id = ?",
    [input.userId],
  );
  if (existing.length === 0) {
    return false;
  }
  const passwordHash = await hashPassword(input.newPassword);
  const nowIso = toIsoUtc(input.now);
  await db.batch([
    {
      sql: "UPDATE admin_users SET password_hash = ?, updated_at = ? WHERE id = ?",
      params: [passwordHash, nowIso, input.userId],
    },
    {
      sql: "DELETE FROM admin_sessions WHERE user_id = ?",
      params: [input.userId],
    },
  ]);
  return true;
}

/**
 * Suspend an admin user and atomically revoke all existing sessions.
 */
export async function suspendAdminUser(
  db: WebAdminDb,
  input: {
    readonly userId: string;
    readonly now?: Date | number;
  },
): Promise<boolean> {
  const existing = await db.query<{ id: string }>(
    "SELECT id FROM admin_users WHERE id = ?",
    [input.userId],
  );
  if (existing.length === 0) {
    return false;
  }
  const nowIso = toIsoUtc(input.now);
  await db.batch([
    {
      sql: "UPDATE admin_users SET suspended_at = ?, updated_at = ? WHERE id = ?",
      params: [nowIso, nowIso, input.userId],
    },
    {
      sql: "DELETE FROM admin_sessions WHERE user_id = ?",
      params: [input.userId],
    },
  ]);
  return true;
}

/**
 * Clear an admin user's TOTP secret/state so they must re-enroll, and
 * atomically revoke all existing sessions.
 */
export async function resetAdminTotp(
  db: WebAdminDb,
  input: {
    readonly userId: string;
    readonly now?: Date | number;
  },
): Promise<boolean> {
  const existing = await db.query<{ id: string }>(
    "SELECT id FROM admin_users WHERE id = ?",
    [input.userId],
  );
  if (existing.length === 0) {
    return false;
  }
  const nowIso = toIsoUtc(input.now);
  await db.batch([
    {
      sql: "UPDATE admin_users SET totp_secret_enc = NULL, totp_enabled = 0, totp_last_step = NULL, updated_at = ? WHERE id = ?",
      params: [nowIso, input.userId],
    },
    {
      sql: "DELETE FROM admin_sessions WHERE user_id = ?",
      params: [input.userId],
    },
  ]);
  return true;
}

export type AdminLoginResult =
  | {
      readonly ok: true;
      readonly token: string;
      readonly session: AdminSessionRecord;
      readonly user: AdminUserRecord;
      readonly requiresTotpSetup: boolean;
      readonly requiresTotpVerify: boolean;
    }
  | {
      readonly ok: false;
      readonly status: 401 | 429;
      readonly code: "invalid_credentials" | "rate_limited";
      readonly retryAfterSec?: number;
    };

/**
 * Verify email + password with rate limiting and constant-time dummy verification
 * on missing/suspended users. On success, creates a `pre_auth = 1` session bound
 * to TOTP enrollment or verification (unless `requireTotp: false`).
 */
export async function loginAdminWithPassword(
  db: WebAdminDb,
  input: {
    readonly email: string;
    readonly password: string;
    readonly ip?: string | null;
    readonly userAgent?: string | null;
    readonly requireTotp?: boolean;
    readonly rateLimit?: RateLimitPolicy;
    readonly sessionPolicy?: SessionPolicy;
    readonly now?: Date | number;
  },
): Promise<AdminLoginResult> {
  const nowMs = toEpochMs(input.now);
  const email = normalizeAdminEmail(input.email);
  const rateLimit = input.rateLimit ?? DEFAULT_LOGIN_RATE_LIMIT;
  const sessionPolicy = input.sessionPolicy ?? DEFAULT_SESSION_POLICY;
  const requireTotp = input.requireTotp ?? true;

  const buckets = [`login:email:${email}`];
  if (input.ip && input.ip.trim().length > 0) {
    buckets.push(`login:ip:${input.ip.trim()}`);
  }

  const limit = await checkRateLimitBuckets(db, buckets, rateLimit, nowMs);
  if (!limit.allowed) {
    return {
      ok: false,
      status: 429,
      code: "rate_limited",
      retryAfterSec: limit.retryAfterSec,
    };
  }

  const rows = await db.query<AdminUserRow>(
    "SELECT * FROM admin_users WHERE email = ?",
    [email],
  );
  const userRow = rows[0];
  const hashToCheck =
    userRow && userRow.suspended_at === null ? userRow.password_hash : DUMMY_PASSWORD_HASH;
  const passwordOk = await verifyPassword(input.password, hashToCheck);

  if (!userRow || userRow.suspended_at !== null || !passwordOk) {
    await recordFailedAttemptBuckets(db, buckets, rateLimit, nowMs);
    return {
      ok: false,
      status: 401,
      code: "invalid_credentials",
    };
  }

  await clearAttemptBuckets(db, [`login:email:${email}`]);

  const token = randomToken(32);
  const tokenHash = sha256Hex(token);
  const sessionId = randomId();
  const nowIso = new Date(nowMs).toISOString();
  const preAuth = requireTotp;
  const expiresAt = new Date(
    nowMs + (preAuth ? sessionPolicy.preAuthTtlMs : sessionPolicy.idleTtlMs),
  ).toISOString();
  const hardExpiresAt = new Date(
    nowMs + (preAuth ? sessionPolicy.preAuthTtlMs : sessionPolicy.hardTtlMs),
  ).toISOString();
  const ip = input.ip?.trim() || null;
  const userAgent = input.userAgent?.trim().slice(0, 512) || null;

  await db.execute(
    `INSERT INTO admin_sessions
       (id, user_id, token_hash, pre_auth, expires_at, hard_expires_at, ip, user_agent, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      sessionId,
      userRow.id,
      tokenHash,
      preAuth ? 1 : 0,
      expiresAt,
      hardExpiresAt,
      ip,
      userAgent,
      nowIso,
    ],
  );

  const user = mapUser(userRow);
  const session: AdminSessionRecord = {
    id: sessionId,
    userId: userRow.id,
    preAuth,
    expiresAt,
    hardExpiresAt,
    ip,
    userAgent,
    createdAt: nowIso,
  };

  return {
    ok: true,
    token,
    session,
    user,
    requiresTotpSetup: preAuth && !user.totpEnabled,
    requiresTotpVerify: preAuth && user.totpEnabled,
  };
}

export type TotpEnrollmentResult =
  | {
      readonly ok: true;
      readonly secret: string;
      readonly otpauthUri: string;
    }
  | {
      readonly ok: false;
      readonly status: 404 | 409;
      readonly code: "user_not_found" | "totp_already_enabled";
    };

/**
 * Generate and persist an encrypted TOTP secret for an admin who does not yet
 * have TOTP enabled (`totp_enabled = 0`).
 */
export async function beginTotpEnrollment(
  db: WebAdminDb,
  input: {
    readonly userId: string;
    readonly issuer: string;
    readonly encryptionKey: Uint8Array;
    readonly now?: Date | number;
  },
): Promise<TotpEnrollmentResult> {
  const rows = await db.query<AdminUserRow>(
    "SELECT * FROM admin_users WHERE id = ? AND suspended_at IS NULL",
    [input.userId],
  );
  const userRow = rows[0];
  if (!userRow) {
    return { ok: false, status: 404, code: "user_not_found" };
  }
  if (userRow.totp_enabled === 1) {
    return { ok: false, status: 409, code: "totp_already_enabled" };
  }

  const secret = generateTotpSecret();
  const encrypted = encryptVersioned(secret, input.encryptionKey, totpSecretAad(userRow.id));
  const nowIso = toIsoUtc(input.now);
  const updated = await db.execute(
    `UPDATE admin_users
       SET totp_secret_enc = ?, updated_at = ?
     WHERE id = ? AND suspended_at IS NULL AND totp_enabled = 0`,
    [encrypted, nowIso, userRow.id],
  );
  if (updated.changes !== 1) {
    return { ok: false, status: 409, code: "totp_already_enabled" };
  }

  return {
    ok: true,
    secret,
    otpauthUri: buildOtpAuthUri({
      issuer: input.issuer,
      accountName: userRow.email,
      secret,
    }),
  };
}

export type VerifyTotpSessionResult =
  | {
      readonly ok: true;
      readonly token: string;
      readonly session: AdminSessionRecord;
      readonly user: AdminUserRecord;
    }
  | {
      readonly ok: false;
      readonly status: 400 | 401 | 409 | 429;
      readonly code:
        | "totp_not_enrolled"
        | "invalid_totp_code"
        | "invalid_session"
        | "rate_limited";
      readonly retryAfterSec?: number;
    };

/**
 * Verify a 6-digit RFC 6238 TOTP code on a `pre_auth = 1` session, atomically
 * advance `totp_last_step` to block single-step replays, enable TOTP on first
 * enrollment, and rotate the session token when upgrading to `pre_auth = 0`.
 */
export async function verifyTotpAndUpgradeSession(
  db: WebAdminDb,
  input: {
    readonly sessionId: string;
    readonly userId: string;
    readonly code: string;
    readonly encryptionKey: Uint8Array;
    readonly previousEncryptionKeys?: readonly Uint8Array[];
    readonly ip?: string | null;
    readonly rateLimit?: RateLimitPolicy;
    readonly sessionPolicy?: SessionPolicy;
    readonly windowSteps?: number;
    readonly now?: Date | number;
  },
): Promise<VerifyTotpSessionResult> {
  const nowMs = toEpochMs(input.now);
  const nowIso = new Date(nowMs).toISOString();
  const rateLimit = input.rateLimit ?? DEFAULT_TOTP_RATE_LIMIT;
  const sessionPolicy = input.sessionPolicy ?? DEFAULT_SESSION_POLICY;

  const buckets = [`totp:user:${input.userId}`];
  if (input.ip && input.ip.trim().length > 0) {
    buckets.push(`totp:ip:${input.ip.trim()}`);
  }

  const limit = await checkRateLimitBuckets(db, buckets, rateLimit, nowMs);
  if (!limit.allowed) {
    return {
      ok: false,
      status: 429,
      code: "rate_limited",
      retryAfterSec: limit.retryAfterSec,
    };
  }

  const sessionRows = await db.query<AdminSessionRow>(
    `SELECT * FROM admin_sessions
     WHERE id = ? AND user_id = ? AND pre_auth = 1 AND expires_at > ? AND hard_expires_at > ?`,
    [input.sessionId, input.userId, nowIso, nowIso],
  );
  const sessionRow = sessionRows[0];
  if (!sessionRow) {
    return { ok: false, status: 401, code: "invalid_session" };
  }

  const userRows = await db.query<AdminUserRow>(
    "SELECT * FROM admin_users WHERE id = ? AND suspended_at IS NULL",
    [input.userId],
  );
  const userRow = userRows[0];
  if (!userRow) {
    return { ok: false, status: 401, code: "invalid_session" };
  }
  if (!userRow.totp_secret_enc) {
    return { ok: false, status: 400, code: "totp_not_enrolled" };
  }

  const secret = decryptVersioned(
    userRow.totp_secret_enc,
    input.encryptionKey,
    totpSecretAad(userRow.id),
    input.previousEncryptionKeys,
  );
  const verified = verifyTotpCode(secret, input.code, {
    nowMs,
    windowSteps: input.windowSteps ?? 1,
    lastAcceptedStep: userRow.totp_last_step,
  });
  if (!verified.valid) {
    await recordFailedAttemptBuckets(db, buckets, rateLimit, nowMs);
    return { ok: false, status: 401, code: "invalid_totp_code" };
  }

  // Atomic monotonic replay fence: only one concurrent caller can advance `totp_last_step`.
  const stepUpdate = await db.execute(
    `UPDATE admin_users
       SET totp_enabled = 1, totp_last_step = ?, updated_at = ?
     WHERE id = ? AND suspended_at IS NULL AND (totp_last_step IS NULL OR totp_last_step < ?)`,
    [verified.step, nowIso, userRow.id, verified.step],
  );
  if (stepUpdate.changes !== 1) {
    await recordFailedAttemptBuckets(db, buckets, rateLimit, nowMs);
    return { ok: false, status: 401, code: "invalid_totp_code" };
  }

  // Rotate token hash on privilege upgrade so the pre-auth cookie cannot be replayed.
  const newToken = randomToken(32);
  const newTokenHash = sha256Hex(newToken);
  const newExpiresAt = new Date(nowMs + sessionPolicy.idleTtlMs).toISOString();
  const newHardExpiresAt = new Date(nowMs + sessionPolicy.hardTtlMs).toISOString();

  const sessionUpdate = await db.execute(
    `UPDATE admin_sessions
       SET token_hash = ?, pre_auth = 0, expires_at = ?, hard_expires_at = ?
     WHERE id = ? AND user_id = ? AND pre_auth = 1`,
    [newTokenHash, newExpiresAt, newHardExpiresAt, sessionRow.id, userRow.id],
  );
  if (sessionUpdate.changes !== 1) {
    return { ok: false, status: 401, code: "invalid_session" };
  }

  await clearAttemptBuckets(db, [`totp:user:${input.userId}`]);

  const upgradedSession: AdminSessionRecord = {
    ...mapSession(sessionRow),
    preAuth: false,
    expiresAt: newExpiresAt,
    hardExpiresAt: newHardExpiresAt,
  };
  const upgradedUser: AdminUserRecord = {
    ...mapUser(userRow),
    totpEnabled: true,
    updatedAt: nowIso,
  };

  return {
    ok: true,
    token: newToken,
    session: upgradedSession,
    user: upgradedUser,
  };
}

export interface ValidatedAdminSession {
  readonly session: AdminSessionRecord;
  readonly user: AdminUserRecord;
}

/**
 * Look up an opaque admin session token by its SHA-256 digest, verifying that
 * the session has not expired and the owning admin user is not suspended.
 * Full sessions (`pre_auth = 0`) lazily slide `expires_at` up to `hard_expires_at`
 * once more than half of `idleTtlMs` has elapsed.
 */
export async function validateAdminSessionToken(
  db: WebAdminDb,
  token: string,
  options: {
    readonly sessionPolicy?: SessionPolicy;
    readonly now?: Date | number;
  } = {},
): Promise<ValidatedAdminSession | null> {
  if (token.trim().length === 0) {
    return null;
  }
  const nowMs = toEpochMs(options.now);
  const nowIso = new Date(nowMs).toISOString();
  const tokenHash = sha256Hex(token);
  const rows = await db.query<SessionWithUserRow>(
    `SELECT
       s.id AS s_id,
       s.user_id AS s_user_id,
       s.pre_auth AS s_pre_auth,
       s.expires_at AS s_expires_at,
       s.hard_expires_at AS s_hard_expires_at,
       s.ip AS s_ip,
       s.user_agent AS s_user_agent,
       s.created_at AS s_created_at,
       u.id AS u_id,
       u.email AS u_email,
       u.display_name AS u_display_name,
       u.totp_enabled AS u_totp_enabled,
       u.suspended_at AS u_suspended_at,
       u.created_at AS u_created_at,
       u.updated_at AS u_updated_at
     FROM admin_sessions s
     INNER JOIN admin_users u ON u.id = s.user_id
     WHERE s.token_hash = ?
       AND s.expires_at > ?
       AND s.hard_expires_at > ?
       AND u.suspended_at IS NULL`,
    [tokenHash, nowIso, nowIso],
  );
  const row = rows[0];
  if (!row) {
    return null;
  }

  let expiresAt = row.s_expires_at;
  const sessionPolicy = options.sessionPolicy ?? DEFAULT_SESSION_POLICY;
  if (row.s_pre_auth === 0) {
    const currentExpMs = Date.parse(row.s_expires_at);
    const hardExpMs = Date.parse(row.s_hard_expires_at);
    const targetExpMs = Math.min(nowMs + sessionPolicy.idleTtlMs, hardExpMs);
    if (
      Number.isFinite(currentExpMs) &&
      Number.isFinite(hardExpMs) &&
      targetExpMs > currentExpMs &&
      currentExpMs - nowMs <= sessionPolicy.idleTtlMs / 2
    ) {
      expiresAt = new Date(targetExpMs).toISOString();
      await db.execute(
        "UPDATE admin_sessions SET expires_at = ? WHERE id = ? AND pre_auth = 0",
        [expiresAt, row.s_id],
      );
    }
  }

  return {
    session: {
      id: row.s_id,
      userId: row.s_user_id,
      preAuth: row.s_pre_auth === 1,
      expiresAt,
      hardExpiresAt: row.s_hard_expires_at,
      ip: row.s_ip,
      userAgent: row.s_user_agent,
      createdAt: row.s_created_at,
    },
    user: {
      id: row.u_id,
      email: row.u_email,
      displayName: row.u_display_name,
      totpEnabled: row.u_totp_enabled === 1,
      suspendedAt: row.u_suspended_at,
      createdAt: row.u_created_at,
      updatedAt: row.u_updated_at,
    },
  };
}

export async function logoutAdminSession(
  db: WebAdminDb,
  sessionId: string,
): Promise<boolean> {
  const res = await db.execute("DELETE FROM admin_sessions WHERE id = ?", [sessionId]);
  return res.changes > 0;
}

export async function revokeAllUserSessions(
  db: WebAdminDb,
  userId: string,
): Promise<number> {
  const res = await db.execute("DELETE FROM admin_sessions WHERE user_id = ?", [userId]);
  return res.changes;
}

/**
 * Remove expired sessions and stale rate-limit buckets (suitable for periodic
 * Cron cleanup).
 */
export async function pruneExpiredAdminAuthState(
  db: WebAdminDb,
  options: {
    readonly attemptWindowMs?: number;
    readonly now?: Date | number;
  } = {},
): Promise<void> {
  const nowMs = toEpochMs(options.now);
  const nowIso = new Date(nowMs).toISOString();
  const attemptWindowMs = options.attemptWindowMs ?? DEFAULT_LOGIN_RATE_LIMIT.windowMs;
  const cutoffIso = new Date(nowMs - attemptWindowMs).toISOString();
  await db.batch([
    {
      sql: "DELETE FROM admin_sessions WHERE expires_at <= ? OR hard_expires_at <= ?",
      params: [nowIso, nowIso],
    },
    {
      sql: "DELETE FROM auth_attempt_counters WHERE window_started_at <= ?",
      params: [cutoffIso],
    },
  ]);
}
