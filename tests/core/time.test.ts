import { describe, expect, it } from "vitest";
import {
  SYSTEM_TIME_ZONE,
  isValidTimeZone,
  systemTimeZone,
  timeZoneOptions,
  utcStamp,
} from "../../src/core/index.js";

describe("core/time", () => {
  it("formats UTC stamps and rejects invalid Dates", () => {
    expect(utcStamp(new Date("2026-12-09T05:06:07.890Z"))).toBe("20261209-050607-utc");
    expect(() => utcStamp(new Date(Number.NaN))).toThrow(RangeError);
  });

  it("validates IANA time zones and resolves systemTimeZone", () => {
    expect(SYSTEM_TIME_ZONE).toBe("system");
    expect(isValidTimeZone("Asia/Tokyo")).toBe(true);
    expect(isValidTimeZone("UTC")).toBe(true);
    expect(isValidTimeZone(" Asia/Tokyo ")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
    expect(isValidTimeZone(null)).toBe(false);

    expect(isValidTimeZone(systemTimeZone())).toBe(true);
  });

  it("builds sorted timeZoneOptions including UTC and valid saved zones", () => {
    const options = timeZoneOptions("Etc/GMT+9");
    expect(options).toContain("UTC");
    expect(options).toContain("Etc/GMT+9");
    expect([...options].sort()).toEqual(options);

    const withSystem = timeZoneOptions(SYSTEM_TIME_ZONE);
    expect(withSystem).not.toContain(SYSTEM_TIME_ZONE);

    const withInvalid = timeZoneOptions("Invalid/Zone");
    expect(withInvalid).not.toContain("Invalid/Zone");
  });
});
