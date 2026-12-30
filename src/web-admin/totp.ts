import { createHmac, randomBytes } from "node:crypto";
import { constantTimeEqual } from "./crypto.js";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TOTP_PERIOD_SEC = 30;
const TOTP_DIGITS = 6;

export function encodeBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      output += BASE32_ALPHABET[(value >>> bits) & 0x1f]!;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 0x1f]!;
  }
  return output;
}

export function decodeBase32(encoded: string): Buffer {
  const cleaned = encoded.toUpperCase().replace(/[\s=-]+/g, "");
  if (cleaned.length === 0) {
    throw new RangeError("Base32 secret must not be empty.");
  }
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) {
      throw new RangeError(`Invalid Base32 character: ${ch}`);
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  return Buffer.from(out);
}

/** Generate a 160-bit (20-byte) RFC 6238 TOTP secret encoded in RFC 4648 Base32. */
export function generateTotpSecret(bytes = 20): string {
  if (!Number.isInteger(bytes) || bytes < 16 || bytes > 64) {
    throw new RangeError("TOTP secret byte length must be between 16 and 64.");
  }
  return encodeBase32(randomBytes(bytes));
}

export function buildOtpAuthUri(options: {
  readonly issuer: string;
  readonly accountName: string;
  readonly secret: string;
}): string {
  const issuer = options.issuer.trim();
  const account = options.accountName.trim();
  if (issuer.length === 0 || account.length === 0) {
    throw new RangeError("issuer and accountName must be non-empty.");
  }
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  const params = new URLSearchParams({
    secret: options.secret.replace(/[\s=-]+/g, "").toUpperCase(),
    issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SEC),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/** Compute the 6-digit RFC 6238 TOTP code for a specific 30-second time step. */
export function computeTotpAtStep(secretBase32: string, step: number): string {
  if (!Number.isInteger(step) || step < 0) {
    throw new RangeError("TOTP step must be a non-negative integer.");
  }
  const key = decodeBase32(secretBase32);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

export interface VerifyTotpOptions {
  readonly nowMs?: number;
  /** Number of 30-second steps allowed on either side of `nowMs`. Default: 1. */
  readonly windowSteps?: number;
  /** Last accepted step; any matching step `<= lastAcceptedStep` is rejected as a replay. */
  readonly lastAcceptedStep?: number | null;
}

export type VerifyTotpResult =
  | { readonly valid: true; readonly step: number }
  | { readonly valid: false };

/**
 * Verify a 6-digit RFC 6238 TOTP code with optional clock-skew tolerance and
 * monotonic `lastAcceptedStep` replay prevention.
 */
export function verifyTotpCode(
  secretBase32: string,
  rawCode: string,
  options: VerifyTotpOptions = {},
): VerifyTotpResult {
  const code = rawCode.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(code)) {
    return { valid: false };
  }
  const nowMs = options.nowMs ?? Date.now();
  const windowSteps = options.windowSteps ?? 1;
  if (!Number.isInteger(windowSteps) || windowSteps < 0 || windowSteps > 5) {
    throw new RangeError("windowSteps must be an integer between 0 and 5.");
  }
  const currentStep = Math.floor(nowMs / 1000 / TOTP_PERIOD_SEC);
  const lastAccepted = options.lastAcceptedStep ?? null;

  let matchedStep: number | null = null;
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const candidateStep = currentStep + delta;
    if (candidateStep < 0) continue;
    const expected = computeTotpAtStep(secretBase32, candidateStep);
    if (constantTimeEqual(code, expected)) {
      if (lastAccepted === null || candidateStep > lastAccepted) {
        matchedStep = candidateStep;
      }
    }
  }
  return matchedStep === null ? { valid: false } : { valid: true, step: matchedStep };
}
