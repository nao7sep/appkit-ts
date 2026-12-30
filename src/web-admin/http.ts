import { validateAdminSessionToken } from "./admin-auth.js";
import { constantTimeEqual } from "./crypto.js";
import type {
  AdminSessionRecord,
  AdminUserRecord,
  SessionPolicy,
  WebAdminDb,
} from "./types.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Default host-only session cookie name. Uses the `__Host-` prefix whenever
 * `secure` is true (production HTTPS) and a plain name for local HTTP dev.
 */
export function adminSessionCookieName(secure = true): string {
  return secure ? "__Host-admin_session" : "admin_session";
}

export function isSafeHttpMethod(method: string): boolean {
  return SAFE_METHODS.has(method.toUpperCase());
}

/**
 * Parse a `Cookie` request header into a map without throwing on malformed
 * percent-encoding.
 */
export function parseCookieHeader(cookieHeader: string | null | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const rawValue = part.slice(eq + 1).trim();
    if (name.length === 0) continue;
    try {
      out.set(name, decodeURIComponent(rawValue));
    } catch {
      out.set(name, rawValue);
    }
  }
  return out;
}

/**
 * Build a host-only `Set-Cookie` header (`HttpOnly; SameSite=Strict; Path=/`;
 * omits `Domain` by construction).
 */
export function buildSessionCookie(
  name: string,
  token: string,
  options: {
    readonly maxAgeSec: number;
    readonly secure?: boolean;
    readonly path?: string;
  },
): string {
  const secure = options.secure ?? true;
  const path = options.path ?? "/";
  if (!Number.isFinite(options.maxAgeSec) || options.maxAgeSec < 0) {
    throw new RangeError("maxAgeSec must be a non-negative finite number.");
  }
  const parts = [
    `${name}=${encodeURIComponent(token)}`,
    `Path=${path}`,
    `Max-Age=${Math.floor(options.maxAgeSec)}`,
    "HttpOnly",
    "SameSite=Strict",
  ];
  if (secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

/** Build a host-only `Set-Cookie` header that clears the session cookie immediately. */
export function buildClearSessionCookie(
  name: string,
  options: { readonly secure?: boolean; readonly path?: string } = {},
): string {
  return buildSessionCookie(name, "", {
    maxAgeSec: 0,
    secure: options.secure ?? true,
    path: options.path ?? "/",
  });
}

/**
 * Extract a Bearer token from an `Authorization` header. Returns `null` when
 * absent or malformed (including extra whitespace or empty tokens).
 */
export function extractBearerToken(authorizationHeader: string | null | undefined): string | null {
  if (!authorizationHeader) return null;
  const match = /^Bearer[ \t]+([^\s]+)$/i.exec(authorizationHeader.trim());
  return match ? match[1]! : null;
}

function normalizeOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.toLowerCase() === "null") {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Enforce strict `Origin` matching on cookie-authenticated state-changing
 * requests. Safe methods (`GET`, `HEAD`, `OPTIONS`) always pass.
 */
export function verifyMutationOrigin(
  request: Request,
  allowedOrigins?: readonly string[],
): boolean {
  if (isSafeHttpMethod(request.method)) {
    return true;
  }
  const originHeader = request.headers.get("origin");
  if (!originHeader) {
    return false;
  }
  const normalized = normalizeOrigin(originHeader);
  if (!normalized) {
    return false;
  }
  const allowed =
    allowedOrigins && allowedOrigins.length > 0
      ? allowedOrigins
          .map(normalizeOrigin)
          .filter((entry): entry is string => entry !== null)
      : [new URL(request.url).origin];
  return allowed.includes(normalized);
}

export type AdminActor =
  | {
      readonly kind: "session";
      readonly actorType: "admin_user";
      readonly actorId: string;
      readonly user: AdminUserRecord;
      readonly session: AdminSessionRecord;
    }
  | {
      readonly kind: "api_token";
      readonly actorType: "admin_token";
      readonly actorId: "admin_api_token";
    };

export type AuthenticateAdminResult =
  | { readonly ok: true; readonly actor: AdminActor }
  | {
      readonly ok: false;
      readonly status: 400 | 401 | 403;
      readonly code:
        | "ambiguous_auth"
        | "unauthorized"
        | "admin_token_not_allowed_on_auth_route"
        | "origin_mismatch"
        | "totp_required";
    };

function decodeNormalizedPathname(rawPathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return null;
  }
  const segments: string[] = [];
  for (const part of decoded.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      segments.pop();
    } else {
      segments.push(part);
    }
  }
  return `/${segments.join("/")}`;
}

function isAdminAuthPathname(pathname: string): boolean {
  const lower = pathname.toLowerCase();
  return lower === "/admin/v1/auth" || lower.startsWith("/admin/v1/auth/");
}

function isAuthRouteBlockedByPath(rawPathname: string): boolean | "malformed" {
  if (isAdminAuthPathname(rawPathname)) {
    return true;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return "malformed";
  }
  if (isAdminAuthPathname(decoded)) {
    return true;
  }
  const normalized = decodeNormalizedPathname(rawPathname);
  if (normalized === null) {
    return "malformed";
  }
  return isAdminAuthPathname(normalized);
}

export interface AuthenticateAdminOptions {
  readonly db: WebAdminDb;
  readonly cookieName?: string;
  /** Optional `ADMIN_API_TOKEN` (disabled when undefined or blank). */
  readonly adminApiToken?: string | null;
  /** Explicit allowlist of origins permitted for cookie-authenticated mutations. */
  readonly allowedOrigins?: readonly string[];
  /**
   * Explicit route policy for whether `ADMIN_API_TOKEN` is allowed on this route.
   * When omitted, `/admin/v1/auth` and `/admin/v1/auth/*` (after percent-decoding
   * and path-segment normalization) are always refused.
   */
  readonly allowApiToken?: boolean;
  /**
   * Explicit override marking an auth route (where `ADMIN_API_TOKEN` is refused).
   * Combined fail-closed with `allowApiToken` and normalized pathname matching.
   */
  readonly isAuthRoute?: boolean;
  /** Whether a `pre_auth = 1` session is permitted (TOTP setup/verify, logout, `/me`). */
  readonly allowPreAuth?: boolean;
  readonly sessionPolicy?: SessionPolicy;
  readonly now?: Date | number;
}

/**
 * Authenticate an `/admin/v1/*` request using either the host-only session
 * cookie (with strict `Origin` validation on mutations) OR optional
 * `Authorization: Bearer <ADMIN_API_TOKEN>`.
 *
 * Rejects requests carrying both cookie and Bearer auth (`400 ambiguous_auth`)
 * and refuses `ADMIN_API_TOKEN` on `/admin/v1/auth/*` routes (`403`).
 */
export async function authenticateAdminRequest(
  request: Request,
  options: AuthenticateAdminOptions,
): Promise<AuthenticateAdminResult> {
  const cookieName = options.cookieName ?? adminSessionCookieName(true);
  const cookies = parseCookieHeader(request.headers.get("cookie"));
  const cookieToken = cookies.get(cookieName) ?? null;
  const authHeader = request.headers.get("authorization");
  const hasAuthorization = authHeader !== null && authHeader.trim().length > 0;

  if (cookieToken !== null && hasAuthorization) {
    return { ok: false, status: 400, code: "ambiguous_auth" };
  }

  if (hasAuthorization) {
    const rawPathname = new URL(request.url).pathname;
    const pathCheck = isAuthRouteBlockedByPath(rawPathname);
    if (pathCheck === "malformed") {
      return { ok: false, status: 400, code: "ambiguous_auth" };
    }
    const authRouteBlocked =
      options.isAuthRoute === true ||
      options.allowApiToken === false ||
      pathCheck;
    if (authRouteBlocked) {
      return {
        ok: false,
        status: 403,
        code: "admin_token_not_allowed_on_auth_route",
      };
    }
    const configuredToken = options.adminApiToken?.trim() ?? "";
    const providedToken = extractBearerToken(authHeader);
    if (
      configuredToken.length === 0 ||
      providedToken === null ||
      !constantTimeEqual(providedToken, configuredToken)
    ) {
      return { ok: false, status: 401, code: "unauthorized" };
    }
    return {
      ok: true,
      actor: {
        kind: "api_token",
        actorType: "admin_token",
        actorId: "admin_api_token",
      },
    };
  }

  if (cookieToken === null) {
    return { ok: false, status: 401, code: "unauthorized" };
  }

  if (!verifyMutationOrigin(request, options.allowedOrigins)) {
    return { ok: false, status: 403, code: "origin_mismatch" };
  }

  const validated = await validateAdminSessionToken(options.db, cookieToken, {
    sessionPolicy: options.sessionPolicy,
    now: options.now,
  });
  if (!validated) {
    return { ok: false, status: 401, code: "unauthorized" };
  }

  if (validated.session.preAuth && !options.allowPreAuth) {
    return { ok: false, status: 403, code: "totp_required" };
  }

  return {
    ok: true,
    actor: {
      kind: "session",
      actorType: "admin_user",
      actorId: validated.user.id,
      user: validated.user,
      session: validated.session,
    },
  };
}
