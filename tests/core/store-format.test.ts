import { describe, expect, it } from "vitest";
import {
  checkFileHeader,
  formatHeader,
  isRecord,
  parseHeader,
  withFileHeader,
  withoutFileHeader,
} from "../../src/core/index.js";

describe("core/store-format", () => {
  it("detects plain records", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord("str")).toBe(false);
  });

  it("parses and formats valid headers while rejecting malformed ones", () => {
    expect(formatHeader("bigmouth", "api-keys", 1)).toBe("bigmouth/api-keys@1");
    expect(parseHeader("bigmouth/api-keys@12")).toEqual({
      owner: "bigmouth",
      kind: "api-keys",
      version: 12,
    });
    expect(parseHeader("bigmouth/api-keys@0")).toBeNull();
    expect(parseHeader("BigMouth/api-keys@1")).toBeNull();
    expect(parseHeader("bigmouth/api--keys@1")).toBeNull();
    expect(parseHeader(`bigmouth/api-keys@${"9".repeat(400)}`)).toBeNull();
    expect(() => formatHeader("Bad", "settings", 1)).toThrow(RangeError);
    expect(() => formatHeader("app", "settings", 0)).toThrow(RangeError);
  });

  it("checks owner and kind before version so foreign future files are invalid, not newer", () => {
    const expected = { owner: "mumbler", kind: "settings", supportedVersion: 2 };
    expect(checkFileHeader({ format: "mumbler/settings@1" }, expected)).toEqual({
      status: "ok",
      version: 1,
    });
    expect(checkFileHeader({ format: "mumbler/settings@2" }, expected)).toEqual({
      status: "ok",
      version: 2,
    });
    expect(checkFileHeader({ format: "mumbler/settings@3" }, expected)).toEqual({
      status: "newer",
      version: 3,
    });
    expect(checkFileHeader({ format: "other/settings@999" }, expected)).toEqual({
      status: "invalid",
    });
    expect(checkFileHeader({ format: "mumbler/other@999" }, expected)).toEqual({
      status: "invalid",
    });
    expect(checkFileHeader(null, expected)).toEqual({ status: "invalid" });
  });

  it("places format first and strips stale format in withFileHeader / withoutFileHeader", () => {
    const doc = { alpha: 1, format: "stale/kind@1", beta: 2 };
    const stamped = withFileHeader(doc, { owner: "app", kind: "settings", version: 1 });
    expect(Object.keys(stamped)).toEqual(["format", "alpha", "beta"]);
    expect(stamped.format).toBe("app/settings@1");
    expect(withoutFileHeader(stamped)).toEqual({ alpha: 1, beta: 2 });
  });
});
