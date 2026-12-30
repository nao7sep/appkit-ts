import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  adminSessionCookieName,
  authenticateAdminRequest,
  beginTotpEnrollment,
  buildClearSessionCookie,
  buildOtpAuthUri,
  buildSessionCookie,
  computeTotpAtStep,
  constantTimeEqual,
  createAdminUser,
  createClientApiKey,
  decryptVersioned,
  encodeBase32,
  encryptVersioned,
  extractBearerToken,
  hashPassword,
  listClientApiKeys,
  loginAdminWithPassword,
  logoutAdminSession,
  parseCookieHeader,
  parseMasterKey,
  pruneExpiredAdminAuthState,
  resetAdminPassword,
  resetAdminTotp,
  revokeClientApiKey,
  SCRYPT_PARAMS,
  suspendAdminUser,
  validateAdminSessionToken,
  verifyClientApiKey,
  verifyMutationOrigin,
  verifyPassword,
  verifyTotpAndUpgradeSession,
  verifyTotpCode,
  WEB_ADMIN_MIGRATION_STATEMENTS,
  type SqlParam,
  type SqlStatement,
  type WebAdminDb,
} from "../../src/web-admin/index.js";

function createSqliteTestDb(): { db: WebAdminDb; raw: DatabaseSync } {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON;");
  for (const sql of WEB_ADMIN_MIGRATION_STATEMENTS) {
    raw.exec(sql);
  }
  const db: WebAdminDb = {
    async query<T extends Record<string, unknown>>(
      sql: string,
      params: readonly SqlParam[] = [],
    ): Promise<T[]> {
      return raw.prepare(sql).all(...params) as T[];
    },
    async execute(sql: string, params: readonly SqlParam[] = []) {
      const info = raw.prepare(sql).run(...params);
      return { changes: Number(info.changes) };
    },
    async batch(statements: readonly SqlStatement[]) {
      const results: { changes: number }[] = [];
      raw.exec("BEGIN IMMEDIATE;");
      try {
        for (const stmt of statements) {
          const info = raw.prepare(stmt.sql).run(...(stmt.params ?? []));
          results.push({ changes: Number(info.changes) });
        }
        raw.exec("COMMIT;");
        return results;
      } catch (error) {
        raw.exec("ROLLBACK;");
        throw error;
      }
    },
  };
  return { db, raw };
}

describe("appkit-ts/web-admin runtime boundary", () => {
  it("imports only node:crypto and local relative modules (Workers + Node.js 26 portable)", () => {
    const dir = join(process.cwd(), "src/web-admin");
    const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThanOrEqual(7);
    const importRe = /from\s+["']([^"']+)["']/g;
    for (const file of files) {
      const src = readFileSync(join(dir, file), "utf8");
      for (const match of src.matchAll(importRe)) {
        const spec = match[1]!;
        const allowed = spec === "node:crypto" || spec.startsWith("./") || spec.startsWith("../core/");
        expect(allowed, `${file} imports forbidden specifier '${spec}'`).toBe(true);
      }
    }
  });
});

describe("web-admin crypto and TOTP", () => {
  it("hashes and verifies passwords with Workers-safe scrypt params and rejects malformed hashes", async () => {
    const hash = await hashPassword("correct-horse-battery-staple");
    expect(hash.startsWith(`scrypt$${SCRYPT_PARAMS.N}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$`)).toBe(true);
    expect(await verifyPassword("correct-horse-battery-staple", hash)).toBe(true);
    expect(await verifyPassword("wrong-password", hash)).toBe(false);
    expect(await verifyPassword("anything", "scrypt$1048576$8$1$AAAA$BBBB")).toBe(false);
    expect(await verifyPassword("anything", "not-a-hash")).toBe(false);
  });

  it("encrypts/decrypts versioned AES-256-GCM with AAD binding and key rotation", () => {
    const key1 = parseMasterKey("01".repeat(32));
    const key2 = parseMasterKey(Buffer.from("02".repeat(32), "hex").toString("base64url"));
    expect(() => parseMasterKey("short")).toThrow();

    const ct = encryptVersioned("top-secret-totp", key1, "admin_users:totp_secret_enc:u1", "v1");
    expect(ct.startsWith("v1:")).toBe(true);
    expect(decryptVersioned(ct, key1, "admin_users:totp_secret_enc:u1")).toBe("top-secret-totp");
    // Key rotation: primary key2 with key1 in previousKeys decrypts v1 cleanly.
    expect(decryptVersioned(ct, key2, "admin_users:totp_secret_enc:u1", [key1])).toBe("top-secret-totp");
    // Wrong AAD fails authentication tag check.
    expect(() => decryptVersioned(ct, key1, "admin_users:totp_secret_enc:u2")).toThrow();
    // Relabeling version prefix fails GCM AAD verification.
    expect(() => decryptVersioned(ct.replace(/^v1:/, "v2:"), key1, "admin_users:totp_secret_enc:u1")).toThrow();
  });

  it("matches RFC 6238 SHA1 test vector and blocks step replay", () => {
    const rfcSecret = encodeBase32(Buffer.from("12345678901234567890", "ascii"));
    expect(computeTotpAtStep(rfcSecret, 1)).toBe("287082");
    const uri = buildOtpAuthUri({
      issuer: "MailSwitch",
      accountName: "admin@example.com",
      secret: rfcSecret,
    });
    expect(uri).toContain("otpauth://totp/MailSwitch:admin%40example.com?");
    expect(uri).toContain("digits=6");
    expect(uri).toContain("period=30");

    const nowMs = 59_000; // step 1
    expect(verifyTotpCode(rfcSecret, "287082", { nowMs, windowSteps: 0 })).toEqual({
      valid: true,
      step: 1,
    });
    expect(
      verifyTotpCode(rfcSecret, "287082", { nowMs, windowSteps: 0, lastAcceptedStep: 1 }),
    ).toEqual({ valid: false });
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
  });
});

describe("web-admin full auth, TOTP replay, HTTP guards, and client API keys", () => {
  it("runs login -> pre_auth TOTP enrollment/verify -> rotated session -> HTTP Origin/token guards", async () => {
    const { db, raw } = createSqliteTestDb();
    const masterKey = parseMasterKey("aa".repeat(32));
    const baseMs = Date.parse("2026-12-30T12:00:00.000Z");

    const user = await createAdminUser(db, {
      email: "  Admin@Example.com ",
      displayName: "Admin",
      password: "super-strong-password-123",
      now: baseMs,
    });
    expect(user.email).toBe("admin@example.com");
    await expect(
      createAdminUser(db, {
        email: "admin@example.com",
        displayName: "Dup",
        password: "other-password",
        now: baseMs,
      }),
    ).rejects.toThrow();

    // Failed login rate-limiting.
    for (let i = 0; i < 2; i++) {
      const bad = await loginAdminWithPassword(db, {
        email: "admin@example.com",
        password: "wrong",
        ip: "203.0.113.10",
        rateLimit: { maxAttempts: 2, windowMs: 60_000 },
        now: baseMs + i * 1000,
      });
      expect(bad).toEqual({ ok: false, status: 401, code: "invalid_credentials" });
    }
    const limited = await loginAdminWithPassword(db, {
      email: "admin@example.com",
      password: "super-strong-password-123",
      ip: "203.0.113.10",
      rateLimit: { maxAttempts: 2, windowMs: 60_000 },
      now: baseMs + 5000,
    });
    expect(limited.ok).toBe(false);
    if (!limited.ok) {
      expect(limited.status).toBe(429);
      expect(limited.code).toBe("rate_limited");
      expect(limited.retryAfterSec).toBeGreaterThan(0);
    }

    // After window passes, login succeeds with pre_auth = 1.
    const t1 = baseMs + 65_000;
    const login = await loginAdminWithPassword(db, {
      email: "admin@example.com",
      password: "super-strong-password-123",
      ip: "203.0.113.10",
      userAgent: "TestAgent/1.0",
      rateLimit: { maxAttempts: 2, windowMs: 60_000 },
      now: t1,
    });
    expect(login.ok).toBe(true);
    if (!login.ok) return;
    expect(login.session.preAuth).toBe(true);
    expect(login.requiresTotpSetup).toBe(true);

    // Pre-auth cookie cannot access normal admin routes, only allowPreAuth routes.
    const cookieName = adminSessionCookieName(true);
    expect(cookieName).toBe("__Host-admin_session");
    const preCookie = buildSessionCookie(cookieName, login.token, { maxAgeSec: 600, secure: true });
    expect(preCookie).toContain("HttpOnly");
    expect(preCookie).toContain("SameSite=Strict");
    expect(preCookie).toContain("Secure");
    expect(preCookie).not.toContain("Domain=");

    const blockedPre = await authenticateAdminRequest(
      new Request("https://mail.example.com/admin/v1/clients", {
        method: "GET",
        headers: { cookie: `${cookieName}=${login.token}` },
      }),
      { db, cookieName, now: t1 },
    );
    expect(blockedPre).toEqual({ ok: false, status: 403, code: "totp_required" });

    // Enroll TOTP and verify code; session token rotates and replays are rejected.
    const enrolled = await beginTotpEnrollment(db, {
      sessionId: login.session.id,
      userId: user.id,
      issuer: "MailSwitch",
      encryptionKey: masterKey,
      now: t1,
    });
    expect(enrolled.ok).toBe(true);
    if (!enrolled.ok) return;

    const step = Math.floor(t1 / 1000 / 30);
    const code = computeTotpAtStep(enrolled.secret, step);
    const upgraded = await verifyTotpAndUpgradeSession(db, {
      sessionId: login.session.id,
      userId: user.id,
      code,
      encryptionKey: masterKey,
      ip: "203.0.113.10",
      now: t1,
    });
    expect(upgraded.ok).toBe(true);
    if (!upgraded.ok) return;
    expect(upgraded.token).not.toBe(login.token);
    expect(upgraded.session.preAuth).toBe(false);

    // Old pre-auth cookie is dead; re-enrolling returns 409; replaying same TOTP step fails.
    expect(await validateAdminSessionToken(db, login.token, { now: t1 })).toBeNull();
    expect(
      await beginTotpEnrollment(db, {
        sessionId: login.session.id,
        userId: user.id,
        issuer: "MailSwitch",
        encryptionKey: masterKey,
        now: t1,
      }),
    ).toEqual({ ok: false, status: 409, code: "totp_already_enabled" });

    const login2 = await loginAdminWithPassword(db, {
      email: "admin@example.com",
      password: "super-strong-password-123",
      now: t1 + 1000,
    });
    expect(login2.ok).toBe(true);
    if (!login2.ok) return;
    const replay = await verifyTotpAndUpgradeSession(db, {
      sessionId: login2.session.id,
      userId: user.id,
      code,
      encryptionKey: masterKey,
      now: t1 + 1000,
    });
    expect(replay).toEqual({ ok: false, status: 401, code: "invalid_totp_code" });

    // Strict Origin check on cookie mutations; safe GET allowed without Origin.
    const getOk = await authenticateAdminRequest(
      new Request("https://mail.example.com/admin/v1/clients", {
        method: "GET",
        headers: { cookie: `${cookieName}=${upgraded.token}` },
      }),
      { db, cookieName, now: t1 + 1000 },
    );
    expect(getOk.ok).toBe(true);

    const postNoOrigin = await authenticateAdminRequest(
      new Request("https://mail.example.com/admin/v1/clients", {
        method: "POST",
        headers: { cookie: `${cookieName}=${upgraded.token}` },
      }),
      { db, cookieName, allowedOrigins: ["https://mail.example.com"], now: t1 + 1000 },
    );
    expect(postNoOrigin).toEqual({ ok: false, status: 403, code: "origin_mismatch" });

    const postGoodOrigin = await authenticateAdminRequest(
      new Request("https://mail.example.com/admin/v1/clients", {
        method: "POST",
        headers: {
          cookie: `${cookieName}=${upgraded.token}`,
          origin: "https://mail.example.com",
        },
      }),
      { db, cookieName, allowedOrigins: ["https://mail.example.com"], now: t1 + 1000 },
    );
    expect(postGoodOrigin.ok).toBe(true);

    // Cookie + Bearer together -> 400 ambiguous_auth.
    const both = await authenticateAdminRequest(
      new Request("https://mail.example.com/admin/v1/clients", {
        method: "GET",
        headers: {
          cookie: `${cookieName}=${upgraded.token}`,
          authorization: "Bearer secret-admin-token",
        },
      }),
      { db, cookieName, adminApiToken: "secret-admin-token", now: t1 + 1000 },
    );
    expect(both).toEqual({ ok: false, status: 400, code: "ambiguous_auth" });

    // ADMIN_API_TOKEN works on normal routes and is refused on /admin/v1/auth/*.
    const tokenOk = await authenticateAdminRequest(
      new Request("https://mail.example.com/admin/v1/clients", {
        method: "POST",
        headers: { authorization: "Bearer secret-admin-token" },
      }),
      { db, cookieName, adminApiToken: "secret-admin-token", now: t1 + 1000 },
    );
    expect(tokenOk).toEqual({
      ok: true,
      actor: { kind: "api_token", actorType: "admin_token", actorId: "admin_api_token" },
    });

    const tokenAuthBlocked = await authenticateAdminRequest(
      new Request("https://mail.example.com/admin/v1/auth/totp/setup", {
        method: "POST",
        headers: { authorization: "Bearer secret-admin-token" },
      }),
      { db, cookieName, adminApiToken: "secret-admin-token", now: t1 + 1000 },
    );
    expect(tokenAuthBlocked).toEqual({
      ok: false,
      status: 403,
      code: "admin_token_not_allowed_on_auth_route",
    });

    // Percent-encoded and dot-segment auth paths (including raw auth prefix with ..%2F) refuse ADMIN_API_TOKEN.
    for (const url of [
      "https://mail.example.com/admin/v1/%61uth/totp/setup",
      "https://mail.example.com/admin/v1/clients/../auth/login",
      "https://mail.example.com/admin/v1/auth/..%2Fclients",
    ]) {
      expect(
        await authenticateAdminRequest(
          new Request(url, {
            method: "POST",
            headers: { authorization: "Bearer secret-admin-token" },
          }),
          { db, cookieName, adminApiToken: "secret-admin-token", now: t1 + 1000 },
        ),
      ).toEqual({
        ok: false,
        status: 403,
        code: "admin_token_not_allowed_on_auth_route",
      });
    }

    // Explicit allowApiToken: false refuses ADMIN_API_TOKEN on any route; malformed % encoding fails closed with 400.
    expect(
      await authenticateAdminRequest(
        new Request("https://mail.example.com/admin/v1/clients", {
          method: "POST",
          headers: { authorization: "Bearer secret-admin-token" },
        }),
        { db, cookieName, adminApiToken: "secret-admin-token", allowApiToken: false, now: t1 + 1000 },
      ),
    ).toEqual({
      ok: false,
      status: 403,
      code: "admin_token_not_allowed_on_auth_route",
    });

    expect(
      await authenticateAdminRequest(
        new Request("https://mail.example.com/admin/v1/%E0%A4%A/clients", {
          method: "POST",
          headers: { authorization: "Bearer secret-admin-token" },
        }),
        { db, cookieName, adminApiToken: "secret-admin-token", now: t1 + 1000 },
      ),
    ).toEqual({ ok: false, status: 400, code: "ambiguous_auth" });

    // Sliding idle renewal caps at hardExpiresAt.
    const halfIdleLater = t1 + 5 * 60 * 60 * 1000;
    const slid = await validateAdminSessionToken(db, upgraded.token, { now: halfIdleLater });
    expect(slid).not.toBeNull();
    expect(Date.parse(slid!.session.expiresAt)).toBeGreaterThan(Date.parse(upgraded.session.expiresAt));

    // Resetting password / TOTP / suspending atomically revokes sessions.
    expect(await resetAdminPassword(db, { userId: user.id, newPassword: "new-password-456", now: halfIdleLater })).toBe(true);
    expect(await validateAdminSessionToken(db, upgraded.token, { now: halfIdleLater })).toBeNull();

    const afterReset = await loginAdminWithPassword(db, {
      email: "admin@example.com",
      password: "new-password-456",
      requireTotp: false,
      now: halfIdleLater + 1000,
    });
    expect(afterReset.ok).toBe(true);
    if (!afterReset.ok) return;
    expect(await resetAdminTotp(db, { userId: user.id, now: halfIdleLater + 2000 })).toBe(true);
    expect(await validateAdminSessionToken(db, afterReset.token, { now: halfIdleLater + 2000 })).toBeNull();

    const beforeSuspend = await loginAdminWithPassword(db, {
      email: "admin@example.com",
      password: "new-password-456",
      requireTotp: false,
      now: halfIdleLater + 3000,
    });
    expect(beforeSuspend.ok).toBe(true);
    if (!beforeSuspend.ok) return;
    expect(await suspendAdminUser(db, { userId: user.id, now: halfIdleLater + 4000 })).toBe(true);
    expect(await validateAdminSessionToken(db, beforeSuspend.token, { now: halfIdleLater + 4000 })).toBeNull();
    expect(await logoutAdminSession(db, beforeSuspend.session.id)).toBe(false);

    await pruneExpiredAdminAuthState(db, { now: halfIdleLater + 100_000_000 });
    const remainingCounters = raw.prepare("SELECT COUNT(*) AS c FROM auth_attempt_counters").get() as { c: number };
    expect(remainingCounters.c).toBe(0);

    // HTTP helper edge cases.
    expect(buildClearSessionCookie(cookieName)).toContain("Max-Age=0");
    expect(parseCookieHeader("a=1; b=%E0%A4%A; c=hello%20world").get("c")).toBe("hello world");
    expect(extractBearerToken("Bearer tok_123")).toBe("tok_123");
    expect(extractBearerToken("Bearer a b")).toBeNull();
    expect(verifyMutationOrigin(new Request("https://a.test/x", { method: "POST", headers: { origin: "null" } }))).toBe(false);
  });

  it("issues, verifies, rotates, and revokes 32-byte CSPRNG client API keys without write-on-read", async () => {
    const { db, raw } = createSqliteTestDb();
    const k1 = await createClientApiKey(db, {
      clientId: "chachat-prod",
      label: "Primary",
      prefix: "ms_",
    });
    const k2 = await createClientApiKey(db, {
      clientId: "chachat-prod",
      label: "Rotation",
      prefix: "ms_",
    });

    expect(k1.key.startsWith("ms_")).toBe(true);
    expect(k1.key.length).toBe(3 + 43); // "ms_" + 32 bytes base64url
    expect(k1.record.keyLast4).toBe(k1.key.slice(-4));
    expect(k1.record.keyPrefix).toBe(k1.key.slice(0, 9));

    // Plaintext key is never stored in DB.
    const stored = raw.prepare("SELECT key_hash FROM api_keys WHERE id = ?").get(k1.record.id) as { key_hash: string };
    expect(stored.key_hash).not.toBe(k1.key);
    expect(stored.key_hash).toHaveLength(64);

    // Both overlapping keys verify; wrong prefix and sub-prefix fail fast.
    expect((await verifyClientApiKey(db, k1.key, { expectedPrefix: "ms_" }))?.clientId).toBe("chachat-prod");
    expect((await verifyClientApiKey(db, k2.key, { expectedPrefix: "ms_" }))?.id).toBe(k2.record.id);
    expect(await verifyClientApiKey(db, k1.key, { expectedPrefix: "ts_" })).toBeNull();
    const kSub = await createClientApiKey(db, {
      clientId: "chachat-prod",
      label: "Subprefix",
      prefix: "ms_test_",
    });
    expect(await verifyClientApiKey(db, kSub.key, { expectedPrefix: "ms_" })).toBeNull();
    expect((await verifyClientApiKey(db, kSub.key, { expectedPrefix: "ms_test_" }))?.id).toBe(kSub.record.id);

    // Revoking k1 leaves k2 active.
    expect(await revokeClientApiKey(db, k1.record.id)).toBe(true);
    expect(await revokeClientApiKey(db, k1.record.id)).toBe(false);
    expect(await verifyClientApiKey(db, k1.key)).toBeNull();
    expect((await verifyClientApiKey(db, k2.key))?.id).toBe(k2.record.id);
    expect(await listClientApiKeys(db, "chachat-prod")).toHaveLength(3);
  });

  it("blocks concurrent rate-limit bypass, in-flight login vs reset, and TOTP race vs enrollment/logout", async () => {
    const { db, raw } = createSqliteTestDb();
    const key1 = parseMasterKey("11".repeat(32));
    const key2 = parseMasterKey("22".repeat(32));
    const baseMs = Date.parse("2026-12-30T14:00:00.000Z");

    const user = await createAdminUser(db, {
      email: "race@example.com",
      displayName: "Race",
      password: "old-password-123",
      now: baseMs,
    });

    // 1. Concurrent login attempts cannot exceed maxAttempts.
    const burst = await Promise.all(
      Array.from({ length: 5 }, () =>
        loginAdminWithPassword(db, {
          email: "race@example.com",
          password: "wrong-password",
          ip: "198.51.100.7",
          rateLimit: { maxAttempts: 2, windowMs: 60_000 },
          now: baseMs,
        }),
      ),
    );
    expect(burst.filter((r) => !r.ok && r.code === "invalid_credentials")).toHaveLength(2);
    expect(burst.filter((r) => !r.ok && r.code === "rate_limited")).toHaveLength(3);

    // 2. Interleaved password reset during an in-flight login prevents session creation.
    const t2 = baseMs + 70_000;
    let triggerReset = true;
    const resetRacingDb: WebAdminDb = {
      async query<T extends Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): Promise<T[]> {
        const res = await db.query<T>(sql, params);
        if (triggerReset && sql.includes("FROM admin_users WHERE email = ?")) {
          triggerReset = false;
          await resetAdminPassword(db, {
            userId: user.id,
            newPassword: "brand-new-password-456",
            now: t2 + 10,
          });
        }
        return res;
      },
      execute: (sql, params) => db.execute(sql, params),
      batch: (stmts) => db.batch(stmts),
    };
    const staleLogin = await loginAdminWithPassword(resetRacingDb, {
      email: "race@example.com",
      password: "old-password-123",
      now: t2,
    });
    expect(staleLogin).toEqual({ ok: false, status: 401, code: "invalid_credentials" });
    const sessionCountAfterRace = raw.prepare("SELECT COUNT(*) AS c FROM admin_sessions").get() as { c: number };
    expect(sessionCountAfterRace.c).toBe(0);

    // 3. Interleaved re-enrollment during TOTP verification cannot enable the replacement secret.
    const login = await loginAdminWithPassword(db, {
      email: "race@example.com",
      password: "brand-new-password-456",
      now: t2 + 1000,
    });
    expect(login.ok).toBe(true);
    if (!login.ok) return;

    const enrolledA = await beginTotpEnrollment(db, {
      userId: user.id,
      issuer: "TextSwitch",
      encryptionKey: key1,
      sessionId: login.session.id,
      now: t2 + 1000,
    });
    expect(enrolledA.ok).toBe(true);
    if (!enrolledA.ok) return;

    const stepA = Math.floor((t2 + 1000) / 1000 / 30);
    const codeA = computeTotpAtStep(enrolledA.secret, stepA);
    let enrolledBSecret = "";
    let triggerReenroll = true;
    const totpRacingDb: WebAdminDb = {
      async query<T extends Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): Promise<T[]> {
        const res = await db.query<T>(sql, params);
        if (triggerReenroll && sql.includes("FROM admin_users WHERE id = ?")) {
          triggerReenroll = false;
          const b = await beginTotpEnrollment(db, {
            userId: user.id,
            issuer: "TextSwitch",
            encryptionKey: key1,
            sessionId: login.session.id,
            now: t2 + 1100,
          });
          if (b.ok) enrolledBSecret = b.secret;
        }
        return res;
      },
      execute: (sql, params) => db.execute(sql, params),
      batch: (stmts) => db.batch(stmts),
    };
    const staleVerify = await verifyTotpAndUpgradeSession(totpRacingDb, {
      sessionId: login.session.id,
      userId: user.id,
      code: codeA,
      encryptionKey: key1,
      now: t2 + 1000,
    });
    expect(staleVerify).toEqual({ ok: false, status: 401, code: "invalid_totp_code" });
    const rowAfterStale = raw.prepare("SELECT totp_enabled FROM admin_users WHERE id = ?").get(user.id) as { totp_enabled: number };
    expect(rowAfterStale.totp_enabled).toBe(0);

    // 4. Two concurrent pre-auth sessions submitting the same TOTP step:
    // session A wins and upgrades; session B gets 401 AND keeps its pre_auth=1 cookie intact.
    const loginB = await loginAdminWithPassword(db, {
      email: "race@example.com",
      password: "brand-new-password-456",
      now: t2 + 1150,
    });
    expect(loginB.ok).toBe(true);
    if (!loginB.ok) return;

    const codeB = computeTotpAtStep(enrolledBSecret, stepA);
    const [resA, resB] = await Promise.all([
      verifyTotpAndUpgradeSession(db, {
        sessionId: login.session.id,
        userId: user.id,
        code: codeB,
        encryptionKey: key2,
        previousEncryptionKeys: [key1],
        now: t2 + 1200,
      }),
      verifyTotpAndUpgradeSession(db, {
        sessionId: loginB.session.id,
        userId: user.id,
        code: codeB,
        encryptionKey: key2,
        previousEncryptionKeys: [key1],
        now: t2 + 1200,
      }),
    ]);
    expect([resA.ok, resB.ok].sort()).toEqual([false, true]);
    const loserSession = resA.ok ? loginB : login;
    const loserCheck = await validateAdminSessionToken(db, loserSession.token, { now: t2 + 1250 });
    expect(loserCheck).not.toBeNull();
    expect(loserCheck!.session.preAuth).toBe(true);

    const rotatedRow = raw.prepare("SELECT totp_secret_enc FROM admin_users WHERE id = ?").get(user.id) as { totp_secret_enc: string };
    // Must now decrypt with key2 alone (no previousKeys).
    expect(decryptVersioned(rotatedRow.totp_secret_enc, key2, `admin_users:totp_secret_enc:${user.id}`)).toBe(enrolledBSecret);
  });
});
