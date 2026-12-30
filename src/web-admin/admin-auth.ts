import {
  decryptVersionedDetailed,
  encryptVersioned,
  hashPassword,
  randomId,
  randomToken,
  sha256Hex,
  toIsoUtc,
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
  window_started_at: string;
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

type AttemptReservation =
  | { readonly allowed: true; readonly windowCutoffIso: string; readonly nowIso: string }
  | { readonly allowed: false; readonly retryAfterSec: number };

function refundAttemptStatement(bucket: string, windowCutoffIso: string, nowIso: string) {
  return {
    sql: `UPDATE auth_attempt_counters
            SET attempts = CASE WHEN attempts > 0 THEN attempts - 1 ELSE 0 END
          WHERE bucket = ? AND window_started_at > ? AND window_started_at <= ?`,
    params: [bucket, windowCutoffIso, nowIso] as const,
  };
}

/**
 * Atomically reserve one attempt across every bucket BEFORE credential
 * verification in a single batch. Rejected buckets are never incremented past
 * `policy.maxAttempts`, and any partially reserved buckets are refunded within
 * the same window.
 */
async function reserveAttemptBuckets(
  db: WebAdminDb,
  buckets: readonly string[],
  policy: RateLimitPolicy,
  nowMs: number,
): Promise<AttemptReservation> {
  const nowIso = new Date(nowMs).toISOString();
  const windowCutoffIso = new Date(nowMs - policy.windowMs).toISOString();

  const results = await db.batch(
    buckets.flatMap((bucket) => [
      {
        sql: `INSERT INTO auth_attempt_counters (bucket, attempts, window_started_at)
              VALUES (?, 0, ?)
              ON CONFLICT(bucket) DO NOTHING`,
        params: [bucket, nowIso],
      },
      {
        sql: `UPDATE auth_attempt_counters
                SET attempts = CASE WHEN window_started_at <= ? THEN 1 ELSE attempts + 1 END,
                    window_started_at = CASE WHEN window_started_at <= ? THEN ? ELSE window_started_at END
              WHERE bucket = ? AND (window_started_at <= ? OR attempts < ?)`,
        params: [windowCutoffIso, windowCutoffIso, nowIso, bucket, windowCutoffIso, policy.maxAttempts],
      },
    ]),
  );

  const reserved: string[] = [];
  const blocked: string[] = [];
  for (let i = 0; i < buckets.length; i++) {
    if ((results[i * 2 + 1]?.changes ?? 0) === 1) reserved.push(buckets[i]!);
    else blocked.push(buckets[i]!);
  }

  if (blocked.length > 0) {
    if (reserved.length > 0) {
      await db.batch(reserved.map((bucket) => refundAttemptStatement(bucket, windowCutoffIso, nowIso)));
    }
    const placeholders = blocked.map(() => "?").join(", ");
    const rows = await db.query<AttemptRow>(
      `SELECT window_started_at FROM auth_attempt_counters WHERE bucket IN (${placeholders})`,
      blocked,
    );
    const maxRetryAfterSec = rows.reduce((maxSec, row) => {
      const startMs = Date.parse(row.window_started_at);
      const remainingMs = Number.isFinite(startMs)
        ? Math.max(1000, startMs + policy.windowMs - nowMs)
        : policy.windowMs;
      return Math.max(maxSec, Math.ceil(remainingMs / 1000));
    }, 1);
    return { allowed: false, retryAfterSec: maxRetryAfterSec };
  }

  return { allowed: true, windowCutoffIso, nowIso };
}

async function releaseAttemptBucketsOnSuccess(
  db: WebAdminDb,
  primaryBucket: string,
  ipBucket: string | null,
  windowCutoffIso: string,
  nowIso: string,
): Promise<void> {
  const statements = [
    {
      sql: "DELETE FROM auth_attempt_counters WHERE bucket = ? AND window_started_at <= ?",
      params: [primaryBucket, nowIso] as const,
    },
    ...(ipBucket ? [refundAttemptStatement(ipBucket, windowCutoffIso, nowIso)] : []),
  ];
  try {
    await db.batch(statements);
  } catch {
    // Session is already committed; best-effort counter cleanup must not discard a newly rotated token.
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
  const passwordHash = await hashPassword(input.newPassword);
  const nowIso = toIsoUtc(input.now);
  const results = await db.batch([
    {
      sql: "UPDATE admin_users SET password_hash = ?, updated_at = ? WHERE id = ?",
      params: [passwordHash, nowIso, input.userId],
    },
    {
      sql: "DELETE FROM admin_sessions WHERE user_id = ?",
      params: [input.userId],
    },
  ]);
  return (results[0]?.changes ?? 0) > 0;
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
  const nowIso = toIsoUtc(input.now);
  const results = await db.batch([
    {
      sql: "UPDATE admin_users SET suspended_at = ?, updated_at = ? WHERE id = ?",
      params: [nowIso, nowIso, input.userId],
    },
    {
      sql: "DELETE FROM admin_sessions WHERE user_id = ?",
      params: [input.userId],
    },
  ]);
  return (results[0]?.changes ?? 0) > 0;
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
  const nowIso = toIsoUtc(input.now);
  const results = await db.batch([
    {
      sql: "UPDATE admin_users SET totp_secret_enc = NULL, totp_enabled = 0, totp_last_step = NULL, updated_at = ? WHERE id = ?",
      params: [nowIso, input.userId],
    },
    {
      sql: "DELETE FROM admin_sessions WHERE user_id = ?",
      params: [input.userId],
    },
  ]);
  return (results[0]?.changes ?? 0) > 0;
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
 * Verify email + password with atomic upfront rate limiting and constant-time
 * dummy verification on missing/suspended users. Session insertion is fenced on
 * the verified `password_hash` and `suspended_at IS NULL` so an in-flight login
 * can never survive a concurrent password reset or suspension.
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

  const emailBucket = `login:email:${email}`;
  const ipTrimmed = input.ip?.trim() ?? "";
  const ipBucket = ipTrimmed.length > 0 ? `login:ip:${ipTrimmed}` : null;
  const buckets = ipBucket ? [emailBucket, ipBucket] : [emailBucket];

  const reservation = await reserveAttemptBuckets(db, buckets, rateLimit, nowMs);
  if (!reservation.allowed) {
    return {
      ok: false,
      status: 429,
      code: "rate_limited",
      retryAfterSec: reservation.retryAfterSec,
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
    return {
      ok: false,
      status: 401,
      code: "invalid_credentials",
    };
  }

  const token = randomToken(32);
  const tokenHash = sha256Hex(token);
  const sessionId = randomId();
  const nowIso = new Date(nowMs).toISOString();
  // Never bypass TOTP for a user who has already enabled it.
  const preAuth = requireTotp || userRow.totp_enabled === 1;
  const expiresAt = new Date(
    nowMs + (preAuth ? sessionPolicy.preAuthTtlMs : sessionPolicy.idleTtlMs),
  ).toISOString();
  const hardExpiresAt = new Date(
    nowMs + (preAuth ? sessionPolicy.preAuthTtlMs : sessionPolicy.hardTtlMs),
  ).toISOString();
  const ip = ipTrimmed.length > 0 ? ipTrimmed : null;
  const userAgent = input.userAgent?.trim().slice(0, 512) || null;

  // Conditional insert prevents an in-flight login from creating a session
  // after a concurrent password reset, TOTP enrollment, or account suspension.
  const inserted = await db.execute(
    `INSERT INTO admin_sessions
       (id, user_id, token_hash, pre_auth, expires_at, hard_expires_at, ip, user_agent, created_at)
     SELECT ?, id, ?, ?, ?, ?, ?, ?, ?
     FROM admin_users
     WHERE id = ? AND password_hash = ? AND totp_enabled = ? AND suspended_at IS NULL`,
    [
      sessionId,
      tokenHash,
      preAuth ? 1 : 0,
      expiresAt,
      hardExpiresAt,
      ip,
      userAgent,
      nowIso,
      userRow.id,
      userRow.password_hash,
      userRow.totp_enabled,
    ],
  );
  if (inserted.changes !== 1) {
    return {
      ok: false,
      status: 401,
      code: "invalid_credentials",
    };
  }

  await releaseAttemptBucketsOnSuccess(
    db,
    emailBucket,
    ipBucket,
    reservation.windowCutoffIso,
    reservation.nowIso,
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
      readonly status: 401 | 404 | 409;
      readonly code: "invalid_session" | "user_not_found" | "totp_already_enabled";
    };

/**
 * Generate and persist an encrypted TOTP secret for an admin who does not yet
 * have TOTP enabled (`totp_enabled = 0`), fenced on a live `pre_auth = 1`
 * session for that user.
 */
export async function beginTotpEnrollment(
  db: WebAdminDb,
  input: {
    readonly sessionId: string;
    readonly userId: string;
    readonly issuer: string;
    readonly encryptionKey: Uint8Array;
    readonly now?: Date | number;
  },
): Promise<TotpEnrollmentResult> {
  const nowIso = toIsoUtc(input.now);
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
  const updated = await db.execute(
    `UPDATE admin_users
       SET totp_secret_enc = ?, updated_at = ?
     WHERE id = ? AND suspended_at IS NULL AND totp_enabled = 0
       AND EXISTS (
         SELECT 1 FROM admin_sessions
         WHERE id = ? AND user_id = ? AND pre_auth = 1 AND expires_at > ? AND hard_expires_at > ?
       )`,
    [encrypted, nowIso, userRow.id, input.sessionId, userRow.id, nowIso, nowIso],
  );
  if (updated.changes !== 1) {
    const refreshed = await getAdminUserById(db, userRow.id);
    if (refreshed?.totpEnabled) {
      return { ok: false, status: 409, code: "totp_already_enabled" };
    }
    return { ok: false, status: 401, code: "invalid_session" };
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
      readonly status: 400 | 401 | 429;
      readonly code:
        | "totp_not_enrolled"
        | "invalid_totp_code"
        | "invalid_session"
        | "rate_limited";
      readonly retryAfterSec?: number;
    };

/**
 * Verify a 6-digit RFC 6238 TOTP code on a `pre_auth = 1` session with upfront
 * atomic rate limiting, and commit `totp_last_step`, secret match, optional key
 * rotation re-encryption, and session token rotation in a single atomic batch.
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

  const userBucket = `totp:user:${input.userId}`;
  const ipTrimmed = input.ip?.trim() ?? "";
  const ipBucket = ipTrimmed.length > 0 ? `totp:ip:${ipTrimmed}` : null;
  const buckets = ipBucket ? [userBucket, ipBucket] : [userBucket];

  const reservation = await reserveAttemptBuckets(db, buckets, rateLimit, nowMs);
  if (!reservation.allowed) {
    return {
      ok: false,
      status: 429,
      code: "rate_limited",
      retryAfterSec: reservation.retryAfterSec,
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

  const decrypted = decryptVersionedDetailed(
    userRow.totp_secret_enc,
    input.encryptionKey,
    totpSecretAad(userRow.id),
    input.previousEncryptionKeys,
  );
  const verified = verifyTotpCode(decrypted.plaintext, input.code, {
    nowMs,
    windowSteps: input.windowSteps ?? 1,
    lastAcceptedStep: userRow.totp_last_step,
  });
  if (!verified.valid) {
    return { ok: false, status: 401, code: "invalid_totp_code" };
  }

  // Re-encrypt under the primary key during the same atomic update if decrypted with a rotated key.
  const nextSecretEnc = decrypted.usedPreviousKey
    ? encryptVersioned(decrypted.plaintext, input.encryptionKey, totpSecretAad(userRow.id))
    : userRow.totp_secret_enc;

  // Rotate token hash on privilege upgrade so the pre-auth cookie cannot be replayed.
  const newToken = randomToken(32);
  const newTokenHash = sha256Hex(newToken);
  const newExpiresAt = new Date(nowMs + sessionPolicy.idleTtlMs).toISOString();
  const newHardExpiresAt = new Date(nowMs + sessionPolicy.hardTtlMs).toISOString();

  // Single atomic batch with request-unique dependency:
  // Statement 1 upgrades the session ONLY if the user row still matches the
  // verified secret and has NOT yet consumed `verified.step`.
  // Statement 2 advances `totp_last_step` ONLY if statement 1 rotated this
  // exact session to `newTokenHash` (`pre_auth = 0`). A losing concurrent
  // session sees `totp_last_step >= verified.step` in statement 1 and leaves
  // both its own session row and the user row completely untouched.
  const batchResults = await db.batch([
    {
      sql: `UPDATE admin_sessions
              SET token_hash = ?, pre_auth = 0, expires_at = ?, hard_expires_at = ?
            WHERE id = ? AND user_id = ? AND pre_auth = 1 AND expires_at > ? AND hard_expires_at > ?
              AND EXISTS (
                SELECT 1 FROM admin_users
                WHERE id = ?
                  AND suspended_at IS NULL
                  AND totp_secret_enc = ?
                  AND (totp_last_step IS NULL OR totp_last_step < ?)
              )`,
      params: [
        newTokenHash,
        newExpiresAt,
        newHardExpiresAt,
        sessionRow.id,
        userRow.id,
        nowIso,
        nowIso,
        userRow.id,
        userRow.totp_secret_enc,
        verified.step,
      ],
    },
    {
      sql: `UPDATE admin_users
              SET totp_enabled = 1, totp_secret_enc = ?, totp_last_step = ?, updated_at = ?
            WHERE id = ?
              AND suspended_at IS NULL
              AND totp_secret_enc = ?
              AND (totp_last_step IS NULL OR totp_last_step < ?)
              AND EXISTS (
                SELECT 1 FROM admin_sessions
                WHERE id = ? AND user_id = ? AND token_hash = ? AND pre_auth = 0
              )`,
      params: [
        nextSecretEnc,
        verified.step,
        nowIso,
        userRow.id,
        userRow.totp_secret_enc,
        verified.step,
        sessionRow.id,
        userRow.id,
        newTokenHash,
      ],
    },
  ]);

  if ((batchResults[0]?.changes ?? 0) !== 1 || (batchResults[1]?.changes ?? 0) !== 1) {
    return { ok: false, status: 401, code: "invalid_totp_code" };
  }

  await releaseAttemptBucketsOnSuccess(
    db,
    userBucket,
    ipBucket,
    reservation.windowCutoffIso,
    reservation.nowIso,
  );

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
