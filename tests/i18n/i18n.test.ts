import { describe, expect, it } from "vitest";
import {
  LANGUAGES,
  LANGUAGE_NAMES,
  PLURAL_KEY_SEP,
  createTranslator,
  effectiveLanguage,
  flattenCatalogue,
  formattingLocale,
  isIdentifier,
  isLanguage,
  isMessage,
  languageNameIn,
  message,
  nameValue,
  normalizeLanguagePreference,
  pathValue,
  systemLanguage,
  withValuesBelow,
  type Catalogues,
} from "../../src/i18n/index.js";

const SAMPLE_CATALOGUES = {
  en: {
    "app.greeting": "Hello, {name}!",
    "app.items": { one: "{count} item", other: "{count} items" },
    "app.onlyEnglish": "Fallback {value}",
    "app.win": "Press Ctrl+S",
    "app.mac": "Press Cmd+S",
    "app.reserved": "lng={lng} ns={ns} context={context} keyPrefix={keyPrefix} ordinal={ordinal} postProcess={postProcess}",
    "app.nesting": "Literal $t(app.win) and {value}",
    "common.lines": "{first}\n{rest}",
  },
  de: {
    "app.greeting": "Hallo, {name}!",
    "app.items": { one: "{count} Element", other: "{count} Elemente" },
    "app.reserved": "DE lng={lng} ns={ns} context={context} keyPrefix={keyPrefix} ordinal={ordinal} postProcess={postProcess}",
  },
  es: {},
  fr: {},
  it: {},
  "pt-BR": {},
  ru: {
    "app.items": {
      one: "{count} элемент",
      few: "{count} элемента",
      many: "{count} элементов",
      other: "{count} элемента",
    },
  },
  ja: {
    "app.greeting": "こんにちは、{name}さん",
    "app.items": { other: "{count}件" },
  },
  ko: {},
  "zh-Hans": {},
} as const satisfies Catalogues;

describe("i18n", () => {
  it("exposes all 10 supported languages with autonyms", () => {
    expect(LANGUAGES).toHaveLength(10);
    for (const lang of LANGUAGES) {
      expect(isLanguage(lang)).toBe(true);
      expect(LANGUAGE_NAMES[lang].length).toBeGreaterThan(0);
    }
    expect(isLanguage("en-US")).toBe(false);
    expect(isLanguage(null)).toBe(false);
  });

  it("normalizes preferences and resolves effective/system languages", () => {
    expect(normalizeLanguagePreference("ja")).toBe("ja");
    expect(normalizeLanguagePreference("unknown")).toBe("system");
    expect(effectiveLanguage("system", "fr")).toBe("fr");
    expect(effectiveLanguage("de", "fr")).toBe("de");

    expect(systemLanguage(["zh-TW", "en-US"])).toBe("zh-Hans");
    expect(systemLanguage(["pt_PT"])).toBe("pt-BR");
    expect(systemLanguage(["ja-JP.UTF-8"])).toBe("ja");
    expect(systemLanguage(["sv-SE", "nl-NL"])).toBe("en");
  });

  it("picks formattingLocale only when language and script match", () => {
    expect(formattingLocale("en", "en-GB")).toBe("en-GB");
    expect(formattingLocale("en", "ja-JP")).toBe("en");
    expect(formattingLocale("zh-Hans", "zh-TW")).toBe("zh-Hans");
    expect(formattingLocale("zh-Hans", "zh-CN")).toBe("zh-CN");
    expect(formattingLocale("en", null)).toBe("en");
    expect(formattingLocale("en", "not a locale!!!")).toBe("en");
  });

  it("formats languageNameIn with safe fallback", () => {
    expect(languageNameIn("en", "ja").toLowerCase()).toContain("japanese");
    expect(languageNameIn("!!!invalid!!!", "ja")).toBe("日本語");
  });

  it("flattens string and plural entries using NUL separator", () => {
    const flat = flattenCatalogue(SAMPLE_CATALOGUES.en);
    expect(flat["app.greeting"]).toBe("Hello, {name}!");
    expect(flat[`app.items${PLURAL_KEY_SEP}one`]).toBe("{count} item");
    expect(flat[`app.items${PLURAL_KEY_SEP}other`]).toBe("{count} items");
  });

  it("builds Message, Identifier, and withValuesBelow structures", () => {
    const n = nameValue("report.txt");
    const p = pathValue("/tmp/report.txt");
    expect(isIdentifier(n)).toBe(true);
    expect(isIdentifier(p)).toBe(true);
    expect(isIdentifier({ identifier: "other", value: "x" })).toBe(false);

    const base = message("app.greeting", { name: n });
    expect(isMessage(base)).toBe(true);
    expect(isMessage(null)).toBe(false);

    const stacked = withValuesBelow(base, [p, "extra"]);
    const tr = createTranslator({ catalogues: SAMPLE_CATALOGUES, language: "en" });
    expect(tr.format(stacked)).toBe("Hello, report.txt!\n/tmp/report.txt\nextra");
    expect(withValuesBelow(base, [])).toBe(base);
  });

  it("translates strings, plurals across locales, fallbacks, and skipOnVariables", () => {
    const en = createTranslator({ catalogues: SAMPLE_CATALOGUES, language: "en" });
    expect(en.t("app.greeting", { name: "{evil}" })).toBe("Hello, {evil}!");
    expect(en.t("app.items", { count: 1 })).toBe("1 item");
    expect(en.t("app.items", { count: 2 })).toBe("2 items");
    expect(() => en.t("app.items")).toThrow(RangeError);

    const ru = createTranslator({ catalogues: SAMPLE_CATALOGUES, language: "ru" });
    expect(ru.t("app.items", { count: 1 })).toBe("1 элемент");
    expect(ru.t("app.items", { count: 2 })).toBe("2 элемента");
    expect(ru.t("app.items", { count: 5 })).toBe("5 элементов");
    expect(ru.t("app.onlyEnglish", { value: "ok" })).toBe("Fallback ok");

    const ja = createTranslator({
      catalogues: SAMPLE_CATALOGUES,
      language: "ja",
      resolveKey: (key) => (key === "app.mac" ? "app.win" : key),
    });
    expect(ja.t("app.items", { count: 3 })).toBe("3件");
    expect(ja.t("app.mac")).toBe("Press Ctrl+S");
  });

  it("isolates reserved i18next option names and disables $t() nesting", () => {
    const de = createTranslator({ catalogues: SAMPLE_CATALOGUES, language: "de" });
    expect(
      de.t("app.reserved", {
        lng: "en",
        ns: "other",
        context: "alt",
        keyPrefix: "bad",
        ordinal: "true",
        postProcess: "missing",
      }),
    ).toBe("DE lng=en ns=other context=alt keyPrefix=bad ordinal=true postProcess=missing");

    const en = createTranslator({ catalogues: SAMPLE_CATALOGUES, language: "en" });
    expect(en.t("app.nesting", { value: "$t(app.mac)" })).toBe(
      "Literal $t(app.win) and $t(app.mac)",
    );
  });

  it("exposes parts, segments, and Intl formatters", () => {
    const en = createTranslator({
      catalogues: SAMPLE_CATALOGUES,
      language: "en",
      formattingLocale: "en-US",
    });

    expect(en.parts("app.greeting")).toEqual(["Hello, ", "name", "!"]);
    expect(en.segments("app.greeting")).toEqual([
      { text: "Hello, " },
      { placeholder: "name" },
      { text: "!" },
    ]);
    expect(en.parts("app.items", { count: 1 })).toEqual(["", "count", " item"]);
    expect(en.number(12345)).toBe("12,345");
    expect(en.percent(0.5)).toBe("50%");
    expect(en.list(["a", "b", "c"])).toBe("a, b, and c");
    expect(en.listParts(["a", "b"]).some((p) => p.type === "literal")).toBe(true);
  });

  it("locale-formats numeric interpolation values (including count) in t() and format()", () => {
    const en = createTranslator({
      catalogues: SAMPLE_CATALOGUES,
      language: "en",
      formattingLocale: "en-US",
    });
    expect(en.t("app.items", { count: 1234 })).toBe("1,234 items");
    expect(en.format(message("app.items", { count: 1234 }))).toBe("1,234 items");
    expect(en.t("app.onlyEnglish", { value: 1234 })).toBe("Fallback 1,234");
    // Explicit string values (such as year strings or identifiers) stay unformatted.
    expect(en.t("app.onlyEnglish", { value: "2026" })).toBe("Fallback 2026");

    const de = createTranslator({
      catalogues: SAMPLE_CATALOGUES,
      language: "de",
      formattingLocale: "de-DE",
    });
    expect(de.t("app.items", { count: 1234 })).toBe("1.234 Elemente");
    expect(de.format(message("app.items", { count: 1234 }))).toBe("1.234 Elemente");
  });
});
