import { describe, expect, it } from "vitest";
import {
  REDACTED,
  errorDetail,
  maskCredentials,
  sanitizeSecrets,
  serializeError,
} from "../../src/core/index.js";

describe("core/credentials", () => {
  it("masks explicit secrets (longest-first, min length 8) and common credential patterns", () => {
    expect(
      maskCredentials("secret=my-super-secret-value-123 and short=abc", [
        "my-super",
        "my-super-secret-value-123",
        "abc",
      ]),
    ).toBe(`secret=${REDACTED} and short=abc`);

    expect(maskCredentials("https://alice:hunter2@example.com/path")).toBe(
      `https://${REDACTED}@example.com/path`,
    );
    const maskedUrl = maskCredentials(
      "https://api.test/v1?api_key=XYZ123456&ok=1&X-Amz-Signature=deadbeef&GoogleAccessId=svc@proj.iam&AWSAccessKeyId=AKIAEXAMPLE123",
    );
    expect(maskedUrl).toBe(
      `https://api.test/v1?api_key=${REDACTED}&ok=1&X-Amz-Signature=${REDACTED}&GoogleAccessId=${REDACTED}&AWSAccessKeyId=${REDACTED}`,
    );
    expect(maskCredentials(maskedUrl)).toBe(maskedUrl);
    expect(maskCredentials("Authorization: Bearer tok_1234567890")).toBe(
      `Authorization: Bearer ${REDACTED}`,
    );
    expect(
      maskCredentials(
        "Authorization: AWS4-HMAC-SHA256 Credential=AKIA123/20261209/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-date, Signature=deadbeefcafebabe",
      ),
    ).toBe(`Authorization: AWS4-HMAC-SHA256 ${REDACTED}`);
    expect(
      maskCredentials(
        'Authorization: Digest username="Mufasa", realm="test", response="dcd98b7102dd2f0e8b11d0f600bfb0c093"',
      ),
    ).toBe(`Authorization: Digest ${REDACTED}`);
    // Quoted JSON authorization does not swallow sibling keys
    expect(
      maskCredentials('{"authorization": "Bearer tok_1234567890", "status": "ok"}'),
    ).toBe(`{"authorization": "Bearer ${REDACTED}", "status": "ok"}`);
    // Bare token/secret/sig/signature, escaped-quote values, and quoted cookies
    expect(
      maskCredentials("token=tok123 secret=sec456 sig=aaa signature=bbb"),
    ).toBe(
      `token=${REDACTED} secret=${REDACTED} sig=${REDACTED} signature=${REDACTED}`,
    );
    expect(maskCredentials('password=\\"secret with spaces\\" ok=1')).toBe(
      `password=\\"${REDACTED}\\" ok=1`,
    );
    expect(
      maskCredentials('{"cookie": "sid=abc", "set-cookie": "sid=def", "ok": true}'),
    ).toBe(`{"cookie": "${REDACTED}", "set-cookie": "${REDACTED}", "ok": true}`);
    // Scheme-less authorization values must redact completely (never leak first token).
    expect(maskCredentials("authorization: sk_live_abc123 expired")).toBe(
      `authorization: ${REDACTED}`,
    );
    // Token-only userinfo, non-HTTP schemes, and passwords containing `@`.
    expect(maskCredentials("https://ghp_secret123@github.com/org/repo")).toBe(
      `https://${REDACTED}@github.com/org/repo`,
    );
    expect(maskCredentials("postgres://admin:p@ss:word@db.internal:5432/app")).toBe(
      `postgres://${REDACTED}@db.internal:5432/app`,
    );
    // Linear time on colon-heavy input without backtracking.
    const colonHeavy = `https://${":".repeat(20_000)}not-a-user`;
    expect(maskCredentials(colonHeavy)).toBe(colonHeavy);

    expect(maskCredentials('{"x-api-key": "sk-ant-api03-abcdef123456"}')).toBe(
      `{"x-api-key": "${REDACTED}"}`,
    );
    expect(maskCredentials("Cookie: session=secretvalue; theme=dark")).toBe(
      `Cookie: ${REDACTED}`,
    );
    expect(maskCredentials("Cookie: [REDACTED]")).toBe(`Cookie: ${REDACTED}`);
    expect(maskCredentials("Cookie:   [REDACTED]")).toBe(`Cookie:   ${REDACTED}`);
    expect(maskCredentials("Set-Cookie: [REDACTED]")).toBe(`Set-Cookie: ${REDACTED}`);
    expect(maskCredentials("Cookies: a=1; b=2")).toBe(`Cookies: ${REDACTED}`);
    expect(maskCredentials("cookie: [REDACTED]; session=leak")).toBe(
      `cookie: ${REDACTED}`,
    );
    expect(maskCredentials(`cookie${" ".repeat(20_000)}: `)).toBe(
      `cookie${" ".repeat(20_000)}: `,
    );
    expect(maskCredentials(`cookie: ${" ".repeat(20_000)}`)).toBe(
      `cookie: ${" ".repeat(20_000)}`,
    );
    expect(maskCredentials('{"cookies": "sid=abc", "x-key": "flux_secret_99"}')).toBe(
      `{"cookies": "${REDACTED}", "x-key": "${REDACTED}"}`,
    );
    expect(maskCredentials('{"cookies":"session=sentinel')).toBe(
      `{"cookies":"${REDACTED}`,
    );
    expect(maskCredentials('{"cookies":"session=sentinel\\')).toBe(
      `{"cookies":"${REDACTED}`,
    );
    expect(maskCredentials('{"authorization":"raw-unclosed\nnext')).toBe(
      `{"authorization":"${REDACTED}\nnext`,
    );
    expect(maskCredentials("x-key: flux_secret_99 x_key=flux_secret_88")).toBe(
      `x-key: ${REDACTED} x_key=${REDACTED}`,
    );
    const maskedPotUrl = maskCredentials(
      "https://media.example/videoplayback?pot=secret_po_token&itag=140&ok=1",
    );
    expect(maskedPotUrl).toBe(
      `https://media.example/videoplayback?pot=${REDACTED}&itag=140&ok=1`,
    );
    expect(maskCredentials(maskedPotUrl)).toBe(maskedPotUrl);
    expect(maskCredentials("https://media.example/v?itag=140&pot=secret_po_token")).toBe(
      `https://media.example/v?itag=140&pot=${REDACTED}`,
    );
    expect(
      maskCredentials(
        "https://auth.example/cb?id_token=jwt_id_123&refresh_token=ref_456&ok=1",
      ),
    ).toBe(`https://auth.example/cb?id_token=${REDACTED}&refresh_token=${REDACTED}&ok=1`);
    expect(
      maskCredentials(
        '{"url":"https://example.test/cb?refresh_token=sentinel","password":"secret with spaces"}',
      ),
    ).toBe(`{"url":"https://example.test/cb?refresh_token=${REDACTED}","password":"${REDACTED}"}`);
    expect(
      maskCredentials(
        '{\\"url\\":\\"https://example.test/cb?refresh_token=sentinel\\",\\"password\\":\\"secret with spaces\\"}',
      ),
    ).toBe(`{\\"url\\":\\"https://example.test/cb?refresh_token=${REDACTED}\\",\\"password\\":\\"${REDACTED}\\"}`);
    expect(
      maskCredentials("https://example.test/cb?refresh_token=sentinel'private_suffix&ok=1"),
    ).toBe(`https://example.test/cb?refresh_token=${REDACTED}&ok=1`);
    expect(maskCredentials("https://example.test/cb?key='abc")).toBe(
      `https://example.test/cb?key=${REDACTED}`,
    );
    expect(
      maskCredentials("'https://example.test/cb?refresh_token=sentinel', 'password': 'secret with spaces'"),
    ).toBe(`'https://example.test/cb?refresh_token=${REDACTED}', 'password': '${REDACTED}'`);
    expect(
      maskCredentials('{"id_token":"jwt_id_123","id-token":"jwt_id_456","idToken":"jwt_id_789"}'),
    ).toBe(`{"id_token":"${REDACTED}","id-token":"${REDACTED}","idToken":"${REDACTED}"}`);
    expect(maskCredentials("id_token=jwt_id_123 id-token=jwt_id_456 idtoken=jwt_id_789")).toBe(
      `id_token=${REDACTED} id-token=${REDACTED} idtoken=${REDACTED}`,
    );
  });

  it("recursively sanitizes objects, headers, Maps, Sets, BigInt, binary views, and cycles", () => {
    const cyclic: Record<string, unknown> = {
      authorization: "Bearer raw-token-999999",
      api_key: "top-secret-key-999",
      cookies: ["sid=123"],
      "x-key": "flux-secret-key-123",
      "x-amz-signature": "aws-sig-123",
      "x-goog-signature": "goog-sig-456",
      signature: "raw-sig-789",
      sig: "short-sig",
      nested: { note: "uses my-secret-token-42" },
      big: 42n,
      bytes: new Uint8Array([1, 2, 3]),
      map: new Map([["x-api-key", "hidden"], ["x-key", "flux-hidden"], ["cookies", "a=1"], ["safe", "ok"]]),
      set: new Set(["my-secret-token-42"]),
    };
    cyclic.self = cyclic;

    const sanitized = sanitizeSecrets(cyclic, ["my-secret-token-42"]) as Record<string, unknown>;
    const json = JSON.stringify(sanitized);
    expect(json).not.toContain("raw-token-999999");
    expect(json).not.toContain("top-secret-key-999");
    expect(json).not.toContain("flux-secret-key-123");
    expect(json).not.toContain("sid=123");
    expect(json).not.toContain("my-secret-token-42");
    expect(sanitized.authorization).toBe(`Bearer ${REDACTED}`);
    expect(sanitized.api_key).toBe(REDACTED);
    expect(sanitized.cookies).toBe(REDACTED);
    expect(sanitized["x-key"]).toBe(REDACTED);
    expect(sanitized["x-amz-signature"]).toBe(REDACTED);
    expect(sanitized["x-goog-signature"]).toBe(REDACTED);
    expect(sanitized.signature).toBe(REDACTED);
    expect(sanitized.sig).toBe(REDACTED);
    expect(sanitized.self).toBe("[circular]");
    expect(sanitized.big).toBe("42n");
    expect(sanitized.bytes).toBe("[Uint8Array bytes=3]");
    expect((sanitized.map as Record<string, unknown>)["x-api-key"]).toBe(REDACTED);
    expect((sanitized.map as Record<string, unknown>)["x-key"]).toBe(REDACTED);
    expect((sanitized.map as Record<string, unknown>).cookies).toBe(REDACTED);
  });

  it("serializes Error, cause, AggregateError, and circular Error causes", () => {
    const inner = new Error("inner failure");
    const outer = new Error("outer failure", { cause: inner });
    const serialized = serializeError(outer);
    expect(serialized.name).toBe("Error");
    expect(serialized.message).toBe("outer failure");
    expect((serialized.cause as Record<string, unknown>).message).toBe("inner failure");

    const agg = new AggregateError([inner], "multi");
    const aggSerialized = serializeError(agg);
    expect(Array.isArray(aggSerialized.errors)).toBe(true);
    expect((aggSerialized.errors as Array<Record<string, unknown>>)[0]?.message).toBe(
      "inner failure",
    );

    const a = new Error("loop") as Error & { cause?: unknown };
    a.cause = a;
    expect((serializeError(a).cause as Record<string, unknown>).circular).toBe(true);

    // Error with throwing enumerable getter must never throw out of serializeError.
    const hostile = new Error("hostile error") as Error & { code?: string };
    hostile.code = "E_HOSTILE";
    Object.defineProperty(hostile, "badProp", {
      enumerable: true,
      get() {
        throw new Error("getter exploded");
      },
    });
    const safeSerialized = serializeError(hostile);
    expect(safeSerialized.name).toBe("Error");
    expect(safeSerialized.message).toBe("hostile error");
    expect(safeSerialized.code).toBe("E_HOSTILE");
    expect(safeSerialized.badProp).toBe("[unreadable]");
  });

  it("extracts masked concise errorDetail stripping trailing stack lines", () => {
    const err = new Error("Failed with Bearer secret_token_12345\n    at foo (bar.ts:1:1)");
    expect(errorDetail(err)).toBe(`Failed with Bearer ${REDACTED}`);
    expect(errorDetail({ message: "api_key=topsecret123" })).toBe(`api_key=${REDACTED}`);
  });
});
