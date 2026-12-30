export const REDACTED = "[REDACTED]" as const;
export const MIN_SECRET_LENGTH = 8;

const NORMALIZED_CREDENTIAL_FIELDS = new Set([
  "authorization",
  "proxyauthorization",
  "xapikey",
  "xgoogapikey",
  "xkey",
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
  "cookies",
  "setcookie",
  "xamzsignature",
  "xamzcredential",
  "xamzsecuritytoken",
  "xgoogsignature",
  "xgoogcredential",
  "googleaccessid",
  "awsaccesskeyid",
  "signature",
  "sig",
]);

const AUTH_SCHEME_FIELDS = new Set(["authorization", "proxyauthorization"]);

const ALLOWED_AUTH_SCHEMES = new Set([
  "bearer",
  "basic",
  "digest",
  "token",
  "apikey",
  "hoba",
  "mutual",
  "negotiate",
  "oauth",
  "scram-sha-256",
  "vapid",
  "aws4-hmac-sha256",
]);

const SIGNED_QUERY_RE =
  /([?&](?:x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|x-goog-credential|googleaccessid|awsaccesskeyid|signature|sig|api_key|apikey|key|token|access_token|refresh_token|id_token|pot)=)(?!\[REDACTED\](?:[&#\s"\\]|'(?=[\s,})\];]|$)|$))((?:(?!\\["']|'(?=[\s,})\];]|$))[^&#\s"])+)/gi;
const QUOTED_SECRET_KV_RE =
  /((?:\\?["'])?(?:(?:proxy-)?authorization|x-api-key|x-goog-api-key|x[_-]?key|x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|x-goog-credential|googleaccessid|awsaccesskeyid|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|(?:set-)?cookies?|password|passwd|signature|sig|token|secret)(?:\\?["'])?\s*[:=]\s*)(\\"|\\'|["'])((?:(?!\2)(?:\\.|[^\\\r\n]))*\\?)(\2|(?=\r|\n|$))/gi;
const AUTH_HEADER_RE =
  /((?:proxy-)?authorization\s*[:=]\s*)(?!\[REDACTED\]|["']|\\["'])([^\r\n]+)/gi;
const BEARER_OR_BASIC_RE = /\b(Bearer|Basic)\s+(?!\[REDACTED\])([A-Za-z0-9._~+/=-]{6,})/gi;
const COOKIE_HEADER_RE =
  /((?:set-)?cookies?[ \t]*[:=][ \t]*)([^\s\r\n][^\r\n]*)/gi;
const UNQUOTED_SECRET_KV_RE =
  /(\b(?:x-api-key|x-goog-api-key|x[_-]?key|x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|x-goog-credential|googleaccessid|awsaccesskeyid|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|password|passwd|signature|sig|token|secret)\s*[:=]\s*)(?!\[REDACTED\]|["']|\\["'])([^\s,;'"`}&]+)/gi;
const KNOWN_TOKEN_PREFIX_RE =
  /\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-proj-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,})\b/g;

function normalizeFieldName(key: string): string {
  return key.toLowerCase().replace(/[-_]/g, "");
}

function maskAuthorizationValue(raw: string): string {
  const trimmed = raw.trim();
  const match = /^([A-Za-z][A-Za-z0-9._-]*)\s+\S/.exec(trimmed);
  if (match && ALLOWED_AUTH_SCHEMES.has(match[1]!.toLowerCase())) {
    return `${match[1]} ${REDACTED}`;
  }
  return REDACTED;
}

function isSchemeChar(code: number): boolean {
  return (
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) || // a-z
    (code >= 0x30 && code <= 0x39) || // 0-9
    code === 0x2b || // +
    code === 0x2d || // -
    code === 0x2e // .
  );
}

function isSchemeStartChar(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isAuthorityTerminator(code: number): boolean {
  return (
    code <= 0x20 || // control chars + space
    code === 0x2f || // /
    code === 0x3f || // ?
    code === 0x23 || // #
    code === 0x22 || // "
    code === 0x27 || // '
    code === 0x29 || // )
    code === 0x3e || // >
    code === 0x2c || // ,
    code === 0x3b // ;
  );
}

/**
 * Mask URL userinfo (`scheme://userinfo@host`, including token-only userinfo,
 * non-HTTP schemes like `postgres://`, and passwords containing `@`) in a
 * single O(n) linear pass without regex backtracking.
 */
function maskUrlUserinfo(text: string): string {
  let searchFrom = 0;
  let out = "";
  let copiedUpTo = 0;

  while (searchFrom < text.length) {
    const sep = text.indexOf("://", searchFrom);
    if (sep < 0) break;

    // Verify a valid RFC 3986 scheme immediately precedes `://`.
    let schemeStart = sep;
    while (schemeStart > 0 && isSchemeChar(text.charCodeAt(schemeStart - 1))) {
      schemeStart -= 1;
    }
    const validScheme =
      schemeStart < sep && isSchemeStartChar(text.charCodeAt(schemeStart));

    const authStart = sep + 3;
    let authEnd = authStart;
    let lastAt = -1;
    while (authEnd < text.length && !isAuthorityTerminator(text.charCodeAt(authEnd))) {
      if (text.charCodeAt(authEnd) === 0x40) {
        lastAt = authEnd;
      }
      authEnd += 1;
    }

    if (validScheme && lastAt > authStart && lastAt + 1 < authEnd) {
      const userinfo = text.slice(authStart, lastAt);
      if (userinfo !== REDACTED) {
        out += text.slice(copiedUpTo, authStart) + REDACTED;
        copiedUpTo = lastAt;
      }
    }

    searchFrom = authEnd;
  }

  if (copiedUpTo === 0) return text;
  return out + text.slice(copiedUpTo);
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

  result = maskUrlUserinfo(result);
  result = result.replace(SIGNED_QUERY_RE, `$1${REDACTED}`);
  result = result.replace(
    QUOTED_SECRET_KV_RE,
    (_match, prefix: string, quote: string, inner: string, closeQuote: string) => {
      const isAuthField = /(?:proxy-)?authorization/i.test(prefix);
      const masked = isAuthField ? maskAuthorizationValue(inner) : REDACTED;
      return `${prefix}${quote}${masked}${closeQuote}`;
    },
  );
  result = result.replace(
    AUTH_HEADER_RE,
    (_match, prefix: string, value: string) =>
      `${prefix}${maskAuthorizationValue(value)}`,
  );
  result = result.replace(BEARER_OR_BASIC_RE, `$1 ${REDACTED}`);
  result = result.replace(
    COOKIE_HEADER_RE,
    (match, prefix: string, value: string) => {
      if (
        value.trimEnd() === REDACTED ||
        value.startsWith('"') ||
        value.startsWith("'") ||
        value.startsWith('\\"') ||
        value.startsWith("\\'")
      ) {
        return match;
      }
      return `${prefix}${REDACTED}`;
    },
  );
  result = result.replace(UNQUOTED_SECRET_KV_RE, `$1${REDACTED}`);
  result = result.replace(KNOWN_TOKEN_PREFIX_RE, REDACTED);

  return result;
}

function safeReadProperty(obj: object, key: string): unknown {
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return "[unreadable]";
  }
}

function safeOwnKeys(obj: object): string[] {
  try {
    return Object.keys(obj);
  } catch {
    return [];
  }
}

/**
 * Convert an unknown thrown value into a plain JSON-friendly object capturing
 * `name`, `message`, `stack`, enumerable own fields, `cause`, and
 * `AggregateError.errors` without cycling or throwing on hostile getters.
 */
export function serializeError(
  error: unknown,
  seen: WeakSet<object> = new WeakSet(),
): Record<string, unknown> {
  if (error instanceof Error) {
    const name = safeReadProperty(error, "name");
    const message = safeReadProperty(error, "message");
    if (seen.has(error)) {
      return { name, message, circular: true };
    }
    seen.add(error);

    const out: Record<string, unknown> = Object.create(null);
    out.name = name;
    out.message = message;
    const stack = safeReadProperty(error, "stack");
    if (stack !== undefined) out.stack = stack;

    for (const key of safeOwnKeys(error)) {
      if (key === "name" || key === "message" || key === "stack" || key === "cause" || key === "errors") {
        continue;
      }
      out[key] = safeReadProperty(error, key);
    }

    if ("cause" in error) {
      const cause = safeReadProperty(error, "cause");
      if (cause !== undefined) {
        out.cause = cause instanceof Error ? serializeError(cause, seen) : cause;
      }
    }

    if ("errors" in error) {
      const errors = safeReadProperty(error, "errors");
      if (Array.isArray(errors)) {
        out.errors = errors.map((item) =>
          item instanceof Error ? serializeError(item, seen) : item,
        );
      } else if (errors === "[unreadable]") {
        out.errors = errors;
      }
    }

    return out;
  }

  if (typeof error === "object" && error !== null) {
    if (seen.has(error)) return { circular: true };
    seen.add(error);
    const out: Record<string, unknown> = Object.create(null);
    for (const key of safeOwnKeys(error)) {
      out[key] = safeReadProperty(error, key);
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
    return maskCredentials(value.toString().replace(/\\\//g, "/"), extraSecrets);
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
