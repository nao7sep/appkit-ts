const HEADER_PATTERN = /^([a-z0-9]+)\/([a-z0-9]+(?:-[a-z0-9]+)*)@([1-9][0-9]*)$/;
const OWNER_PATTERN = /^[a-z0-9]+$/;
const KIND_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface ParsedFileHeader {
  readonly owner: string;
  readonly kind: string;
  readonly version: number;
}

export interface ExpectedFileHeader {
  readonly owner: string;
  readonly kind: string;
  readonly supportedVersion: number;
}

export type FileHeaderCheck =
  | { readonly status: "ok"; readonly version: number }
  | { readonly status: "newer"; readonly version: number }
  | { readonly status: "invalid" };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseHeader(tag: unknown): ParsedFileHeader | null {
  if (typeof tag !== "string") return null;
  const match = HEADER_PATTERN.exec(tag);
  if (!match) return null;
  const version = Number(match[3]);
  if (!Number.isSafeInteger(version) || version < 1) return null;
  return {
    owner: match[1]!,
    kind: match[2]!,
    version,
  };
}

export function formatHeader(owner: string, kind: string, version: number): string {
  if (!OWNER_PATTERN.test(owner)) {
    throw new RangeError(`Invalid file header owner "${owner}".`);
  }
  if (!KIND_PATTERN.test(kind)) {
    throw new RangeError(`Invalid file header kind "${kind}".`);
  }
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new RangeError(`Invalid file header version "${String(version)}".`);
  }
  return `${owner}/${kind}@${version}`;
}

/**
 * Validate a persisted document's `"format": "<owner>/<kind>@<version>"` header.
 * Owner and kind are matched before checking version so foreign files never
 * masquerade as a newer version of the expected store.
 */
export function checkFileHeader(
  document: unknown,
  expected: ExpectedFileHeader,
): FileHeaderCheck {
  if (!isRecord(document)) return { status: "invalid" };
  const parsed = parseHeader(document.format);
  if (!parsed) return { status: "invalid" };
  if (parsed.owner !== expected.owner || parsed.kind !== expected.kind) {
    return { status: "invalid" };
  }
  if (parsed.version > expected.supportedVersion) {
    return { status: "newer", version: parsed.version };
  }
  return { status: "ok", version: parsed.version };
}

/**
 * Return a shallow copy of `document` with `"format"` placed first, replacing
 * any existing `"format"` property on the input object.
 */
export function withFileHeader<T extends Record<string, unknown>>(
  document: T,
  header: string | ParsedFileHeader,
): { readonly format: string } & Omit<T, "format"> {
  const tag =
    typeof header === "string"
      ? header
      : formatHeader(header.owner, header.kind, header.version);
  if (!parseHeader(tag)) {
    throw new RangeError(`Invalid file header "${tag}".`);
  }
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(document)) {
    if (key === "format") continue;
    rest[key] = value;
  }
  return { format: tag, ...rest } as { readonly format: string } & Omit<T, "format">;
}

export function withoutFileHeader<T extends Record<string, unknown>>(
  document: T,
): Omit<T, "format"> {
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(document)) {
    if (key === "format") continue;
    rest[key] = value;
  }
  return rest as Omit<T, "format">;
}
