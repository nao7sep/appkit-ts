export const SYSTEM_TIME_ZONE = "system" as const;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function pad3(value: number): string {
  return String(value).padStart(3, "0");
}

/**
 * Format a UTC timestamp suitable for file names and session identifiers:
 * `yyyymmdd-hhmmss-utc`.
 */
export function utcStamp(date: Date = new Date()): string {
  if (Number.isNaN(date.getTime())) {
    throw new RangeError("Invalid Date passed to utcStamp.");
  }
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = pad2(date.getUTCMonth() + 1);
  const day = pad2(date.getUTCDate());
  const hours = pad2(date.getUTCHours());
  const minutes = pad2(date.getUTCMinutes());
  const seconds = pad2(date.getUTCSeconds());
  return `${year}${month}${day}-${hours}${minutes}${seconds}-utc`;
}

/**
 * Format a millisecond-precision UTC timestamp suitable for file names where
 * subsecond distinction is needed: `yyyymmdd-hhmmss-fff-utc`.
 */
export function utcStampMillis(date: Date | string = new Date()): string {
  const resolved = typeof date === "string" ? new Date(date) : date;
  if (Number.isNaN(resolved.getTime())) {
    throw new RangeError("Invalid Date passed to utcStampMillis.");
  }
  const year = String(resolved.getUTCFullYear()).padStart(4, "0");
  const month = pad2(resolved.getUTCMonth() + 1);
  const day = pad2(resolved.getUTCDate());
  const hours = pad2(resolved.getUTCHours());
  const minutes = pad2(resolved.getUTCMinutes());
  const seconds = pad2(resolved.getUTCSeconds());
  const millis = pad3(resolved.getUTCMilliseconds());
  return `${year}${month}${day}-${hours}${minutes}${seconds}-${millis}-utc`;
}

/**
 * Verify that `zone` is a non-empty IANA time zone identifier accepted by `Intl`.
 */
export function isValidTimeZone(zone: unknown): zone is string {
  if (typeof zone !== "string") return false;
  if (zone.length === 0 || zone.trim() !== zone) return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the host's current IANA time zone, falling back to `"UTC"` if the
 * runtime does not report a valid zone.
 */
export function systemTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidTimeZone(zone) ? zone : "UTC";
  } catch {
    return "UTC";
  }
}

/**
 * Return sorted IANA time zone identifiers supported by the runtime, always
 * including `"UTC"` and preserving a valid non-`"system"` saved value.
 */
export function timeZoneOptions(saved?: string): string[] {
  const zones = new Set<string>();
  const supportedValuesOf = (
    Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] }
  ).supportedValuesOf;
  if (typeof supportedValuesOf === "function") {
    for (const zone of supportedValuesOf("timeZone")) {
      zones.add(zone);
    }
  }
  zones.add("UTC");
  if (saved !== undefined && saved !== SYSTEM_TIME_ZONE && isValidTimeZone(saved)) {
    zones.add(saved);
  }
  return [...zones].sort();
}
