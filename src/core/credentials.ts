export const REDACTED = "[REDACTED]" as const;
export const MIN_SECRET_LENGTH = 8;

const NORMALIZED_CREDENTIAL_FIELDS = new Set([
  "authorization",
  "proxyauthorization",
  "xapikey",
  "xgoogapikey",
  "apikey",
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "secret",
  "clientsecret",
  "password",
  "passwd",
  "cookie",
  "setcookie",
]);

const AUTH_SCHEME_FIELDS = new Set(["authorization", "proxyauthorization"]);

const URL_USERINFO_RE = /(https?:\/\/)(?!\[REDACTED\]@)([^/\s@]+):([^/\s@]+)@/gi;
const SIGNED_QUERY_RE =
  /([?&](?:x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|x-goog-credential|signature|sig|api_key|apikey|key|token|access_token)=)(?!\[REDACTED\](?:[&#\s]|$))([^&#\s]+)/gi;
const AUTH_HEADER_RE =
  /((?:proxy-)?authorization\s*[:=]\s*)([A-Za-z][A-Za-z0-9._-]*\s+)?(?!\[REDACTED\])([^\r\n,;"']+)/gi;
const BEARER_OR_BASIC_RE = /\b(Bearer|Basic)\s+(?!\[REDACTED\])([A-Za-z0-9._~+/=-]{6,})/gi;
const COOKIE_HEADER_RE = /((?:set-)?cookie\s*[:=]\s*)(?!\[REDACTED\])([^\r\n]+)/gi;
const QUOTED_SECRET_KV_RE =
  /(["']?(?:x-api-key|x-goog-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|token|secret)["']?\s*[:=]\s*)(["'])(?!\[REDACTED\]\2)((?:\\.|(?!\2)[^\\\r\n])*)\2/gi;
const UNQUOTED_SECRET_KV_RE =
  /(\b(?:x-api-key|x-goog-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd)\s*[:=]\s*)(?!\[REDACTED\])([^\s,;'"`}&]+)/gi;
const KNOWN_TOKEN_PREFIX_RE =
  /\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-proj-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,})\b/g;

function normalizeFieldName(key: string): string {
  return key.toLowerCase().replace(/[-_]/g, "");
}

function maskAuthorizationValue(raw: string): string {
  const trimmed = raw.trim();
  const match = /^([A-Za-z][A-Za-z0-9._-]*)\s+\S/.exec(trimmed);
  return match ? `${match[1]} ${REDACTED}` : REDACTED;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Redact explicit secret values and common credential patterns (API keys,
 * Authorization/Cookie headers, URL userinfo, signed query parameters) in text.
 */
export function maskCredentials(
  text: string,
  extraSecrets: readonly string[] = [],
): string {
  let result = text;

  const uniqueSecrets = [...new Set(extraSecrets.map((s) => s.trim()))]
    .filter((s) => s.length >= MIN_SECRET_LENGTH)
    .sort((a, b) => b.length - a.length);

  for (const secret of uniqueSecrets) {
    result = result.replace(new RegExp(escapeRegExp(secret), "g"), REDACTED);
  }

  result = result.replace(URL_USERINFO_RE, `$1${REDACTED}@`);
  result = result.replace(SIGNED_QUERY_RE, `$1${REDACTED}`);
  result = result.replace(
    AUTH_HEADER_RE,
    (_match, prefix: string, scheme: string | undefined) =>
      `${prefix}${scheme ?? ""}${REDACTED}`,
  );
  result = result.replace(BEARER_OR_BASIC_RE, `$1 ${REDACTED}`);
  result = result.replace(COOKIE_HEADER_RE, `$1${REDACTED}`);
  result = result.replace(
    QUOTED_SECRET_KV_RE,
    (_match, prefix: string, quote: string) => `${prefix}${quote}${REDACTED}${quote}`,
  );
  result = result.replace(UNQUOTED_SECRET_KV_RE, `$1${REDACTED}`);
  result = result.replace(KNOWN_TOKEN_PREFIX_RE, REDACTED);

  return result;
}

/**
 * Convert an unknown thrown value into a plain JSON-friendly object capturing
 * `name`, `message`, `stack`, enumerable own fields, `cause`, and
 * `AggregateError.errors` without cycling.
 */
export function serializeError(
  error: unknown,
  seen: WeakSet<object> = new WeakSet(),
): Record<string, unknown> {
  if (error instanceof Error) {
    if (seen.has(error)) {
      return { name: error.name, message: error.message, circular: true };
    }
    seen.add(error);

    const out: Record<string, unknown> = Object.create(null);
    out.name = error.name;
    out.message = error.message;
    if (error.stack !== undefined) out.stack = error.stack;

    for (const [key, value] of Object.entries(error)) {
      if (key === "name" || key === "message" || key === "stack" || key === "cause" || key === "errors") {
        continue;
      }
      out[key] = value;
    }

    if ("cause" in error && error.cause !== undefined) {
      out.cause = error.cause instanceof Error ? serializeError(error.cause, seen) : error.cause;
    }

    if ("errors" in error && Array.isArray((error as { errors?: unknown }).errors)) {
      out.errors = ((error as { errors: unknown[] }).errors).map((item) =>
        item instanceof Error ? serializeError(item, seen) : item,
      );
    }

    return out;
  }

  if (typeof error === "object" && error !== null) {
    if (seen.has(error)) return { circular: true };
    seen.add(error);
    const out: Record<string, unknown> = Object.create(null);
    for (const [key, value] of Object.entries(error)) {
      out[key] = value;
    }
    return out;
  }

  return { message: String(error) };
}

function sanitizeInner(
  value: unknown,
  extraSecrets: readonly string[],
  seen: WeakSet<object>,
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return maskCredentials(value, extraSecrets);
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "bigint") return `${value.toString()}n`;
  if (typeof value === "symbol" || typeof value === "function") return String(value);

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
  }
  if (value instanceof RegExp) {
    return value.toString();
  }
  if (value instanceof ArrayBuffer) {
    return `[ArrayBuffer bytes=${value.byteLength}]`;
  }
  if (ArrayBuffer.isView(value)) {
    const ctorName = value.constructor?.name || "TypedArray";
    return `[${ctorName} bytes=${value.byteLength}]`;
  }

  if (typeof value !== "object") return String(value);
  if (seen.has(value)) return "[circular]";
  seen.add(value);

  if (value instanceof Error) {
    const serialized = serializeError(value);
    return sanitizeInner(serialized, extraSecrets, seen);
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeInner(item, extraSecrets, seen));
  }

  if (value instanceof Map) {
    const out: Record<string, unknown> = Object.create(null);
    for (const [k, v] of value.entries()) {
      const key = String(k);
      const norm = normalizeFieldName(key);
      if (NORMALIZED_CREDENTIAL_FIELDS.has(norm)) {
        out[key] =
          AUTH_SCHEME_FIELDS.has(norm) && typeof v === "string"
            ? maskAuthorizationValue(v)
            : REDACTED;
      } else {
        out[key] = sanitizeInner(v, extraSecrets, seen);
      }
    }
    return out;
  }

  if (value instanceof Set) {
    return [...value].map((item) => sanitizeInner(item, extraSecrets, seen));
  }

  const out: Record<string, unknown> = Object.create(null);
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    const norm = normalizeFieldName(key);
    if (NORMALIZED_CREDENTIAL_FIELDS.has(norm)) {
      out[key] =
        AUTH_SCHEME_FIELDS.has(norm) && typeof entry === "string"
          ? maskAuthorizationValue(entry)
          : REDACTED;
      continue;
    }
    out[key] = sanitizeInner(entry, extraSecrets, seen);
  }
  return out;
}

/**
 * Recursively sanitize a value before `JSON.stringify`, redacting credential
 * fields and secret strings while safely handling `Error`, `Map`, `Set`,
 * `BigInt`, binary views, and circular references.
 */
export function sanitizeSecrets(
  value: unknown,
  extraSecrets: readonly string[] = [],
): unknown {
  return sanitizeInner(value, extraSecrets, new WeakSet());
}

/**
 * Extract a concise, credential-masked error message from an unknown thrown value.
 */
export function errorDetail(
  error: unknown,
  extraSecrets: readonly string[] = [],
): string {
  let raw: string;
  if (error instanceof Error) {
    raw = error.message || error.name;
  } else if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof (error as { message: unknown }).message === "string"
  ) {
    raw = (error as { message: string }).message;
  } else if (typeof error === "string") {
    raw = error;
  } else {
    raw = String(error);
  }

  // Drop trailing JS stack lines if an upstream library stuffed them into message.
  const withoutStack = raw.split(/\r?\n\s+at\s+/)[0] ?? raw;
  return maskCredentials(withoutStack.trim(), extraSecrets);
}
