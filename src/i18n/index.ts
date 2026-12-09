import i18next, { type i18n as I18nInstance } from "i18next";

export const LANGUAGES = [
  "en",
  "de",
  "es",
  "fr",
  "it",
  "pt-BR",
  "ru",
  "ja",
  "ko",
  "zh-Hans",
] as const;

export type Language = (typeof LANGUAGES)[number];
export type LanguagePreference = "system" | Language;

export const LANGUAGE_NAMES: Readonly<Record<Language, string>> = {
  en: "English",
  de: "Deutsch",
  es: "Español",
  fr: "Français",
  it: "Italiano",
  "pt-BR": "Português",
  ru: "Русский",
  ja: "日本語",
  ko: "한국어",
  "zh-Hans": "中文",
};

export function isLanguage(value: unknown): value is Language {
  return typeof value === "string" && (LANGUAGES as readonly string[]).includes(value);
}

export function normalizeLanguagePreference(value: unknown): LanguagePreference {
  return isLanguage(value) ? value : "system";
}

export function effectiveLanguage(
  preference: LanguagePreference,
  system: Language,
): Language {
  return preference === "system" ? system : preference;
}

/**
 * Map an ordered list of OS/browser BCP-47 locale tags to the best matching
 * supported `Language`, falling back to `"en"`.
 */
export function systemLanguage(preferredLocales: readonly string[]): Language {
  for (const tag of preferredLocales) {
    const primary = tag.trim().split(/[-_.@]/)[0]?.toLowerCase();
    if (!primary) continue;
    if (primary === "zh") return "zh-Hans";
    if (primary === "pt") return "pt-BR";
    if (isLanguage(primary)) return primary;
  }
  return "en";
}

/**
 * Pick the formatting locale for numbers, dates, and lists. Preserves the
 * user's regional system locale (e.g. `en-GB` or `fr-CA`) when its maximized
 * language and script match the active UI language; otherwise uses `language`.
 */
export function formattingLocale(
  language: Language,
  systemLocale: string | null,
): string {
  if (!systemLocale) return language;
  try {
    const target = new Intl.Locale(language).maximize();
    const system = new Intl.Locale(systemLocale).maximize();
    if (
      system.language === target.language &&
      system.script === target.script &&
      Intl.DateTimeFormat.supportedLocalesOf([systemLocale]).length > 0
    ) {
      return systemLocale;
    }
  } catch {
    // Ignore malformed system locale strings and fall back to UI language.
  }
  return language;
}

/**
 * Return the localized display name of `language` in `locale`, falling back to
 * its autonym in `LANGUAGE_NAMES` if `Intl.DisplayNames` is unavailable or fails.
 */
export function languageNameIn(locale: string, language: Language): string {
  try {
    const display = new Intl.DisplayNames([locale], { type: "language" }).of(language);
    if (display && display.length > 0) return display;
  } catch {
    // Fall back to autonym.
  }
  return LANGUAGE_NAMES[language];
}

export type PluralCategory = Intl.LDMLPluralRule;
export type PluralForms = { readonly other: string } & {
  readonly [K in Exclude<PluralCategory, "other">]?: string;
};
export type CatalogueEntry = string | PluralForms;
export type Catalogue = Readonly<Record<string, CatalogueEntry>>;
export type TranslatedEntry<V> = [V] extends [string]
  ? string
  : [V] extends [PluralForms]
    ? PluralForms
    : CatalogueEntry;
export type TranslatedCatalogue<C extends Catalogue> = {
  readonly [K in keyof C]?: TranslatedEntry<C[K]>;
};
export type Catalogues<C extends Catalogue = Catalogue> = Readonly<
  Record<Language, TranslatedCatalogue<C>>
> & { readonly en: C };

export const PLURAL_KEY_SEP = "\u0000";

function isPluralForms(entry: unknown): entry is PluralForms {
  return (
    typeof entry === "object" &&
    entry !== null &&
    !Array.isArray(entry) &&
    typeof (entry as { other?: unknown }).other === "string"
  );
}

/**
 * Flatten a catalogue containing string and plural-form entries into flat
 * `i18next` key/value pairs using `\u0000` between key and CLDR plural category.
 */
export function flattenCatalogue(
  catalogue: Readonly<Record<string, CatalogueEntry | undefined>>,
): Record<string, string> {
  const flat: Record<string, string> = Object.create(null);
  for (const [key, entry] of Object.entries(catalogue)) {
    if (typeof entry === "string") {
      flat[key] = entry;
    } else if (isPluralForms(entry)) {
      for (const [category, template] of Object.entries(entry)) {
        if (typeof template === "string") {
          flat[`${key}${PLURAL_KEY_SEP}${category}`] = template;
        }
      }
    }
  }
  return flat;
}

export interface Identifier {
  readonly identifier: "name" | "path";
  readonly value: string;
}

export function nameValue(value: string): Identifier {
  return { identifier: "name", value };
}

export function pathValue(value: string): Identifier {
  return { identifier: "path", value };
}

export function isIdentifier(value: unknown): value is Identifier {
  return (
    typeof value === "object" &&
    value !== null &&
    ((value as { identifier?: unknown }).identifier === "name" ||
      (value as { identifier?: unknown }).identifier === "path") &&
    typeof (value as { value?: unknown }).value === "string"
  );
}

export type MessageValue<K extends string = string> =
  | string
  | number
  | Identifier
  | Message<K>
  | readonly MessageValue<K>[];

export type MessageValues<K extends string = string> = Readonly<
  Record<string, MessageValue<K>>
>;

export interface Message<K extends string = string> {
  readonly key: K;
  readonly values?: MessageValues<K>;
}

export function message<K extends string>(
  key: K,
  values?: MessageValues<K>,
): Message<K> {
  return values === undefined ? { key } : { key, values };
}

export function isMessage(value: unknown): value is Message {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { key?: unknown }).key === "string" &&
    ((value as { values?: unknown }).values === undefined ||
      (typeof (value as { values?: unknown }).values === "object" &&
        (value as { values?: unknown }).values !== null))
  );
}

/**
 * Append one or more values on subsequent lines below `sentence` by right-folding
 * through `linesKey` (default `"common.lines"` with `{ first, rest }` placeholders).
 */
export function withValuesBelow<K extends string>(
  sentence: Message<K>,
  values: readonly MessageValue<K>[],
  linesKey: K = "common.lines" as K,
): Message<K> {
  if (values.length === 0) return sentence;
  let tail: MessageValue<K> = values[values.length - 1]!;
  for (let i = values.length - 2; i >= 0; i -= 1) {
    tail = message(linesKey, { first: values[i]!, rest: tail });
  }
  return message(linesKey, { first: sentence, rest: tail });
}

export type TextSegment =
  | { readonly text: string }
  | { readonly placeholder: string };

const PLACEHOLDER_RE = /\{(\w+)\}/g;

export type CatalogueKey<C extends Catalogue> = keyof C & string;

export interface TranslatorOptions<C extends Catalogue> {
  readonly catalogues: Catalogues<C>;
  readonly language: Language;
  readonly formattingLocale?: string;
  /** Optional key remap (e.g. swapping platform-specific keys on Windows). */
  readonly resolveKey?: (key: CatalogueKey<C>) => CatalogueKey<C>;
}

export type ListFormatPart = ReturnType<Intl.ListFormat["formatToParts"]>[number];

export interface Translator<C extends Catalogue = Catalogue> {
  readonly language: Language;
  readonly locale: string;
  t(
    key: CatalogueKey<C>,
    values?: Readonly<Record<string, string | number>>,
  ): string;
  format(msg: Message<CatalogueKey<C>>): string;
  parts(
    key: CatalogueKey<C>,
    values?: Readonly<{ readonly count?: number }>,
  ): string[];
  segments(
    key: CatalogueKey<C>,
    values?: Readonly<{ readonly count?: number }>,
  ): TextSegment[];
  number(value: number, options?: Intl.NumberFormatOptions): string;
  percent(fraction: number, options?: Intl.NumberFormatOptions): string;
  list(items: readonly string[], options?: Intl.ListFormatOptions): string;
  listParts(
    items: readonly string[],
    options?: Intl.ListFormatOptions,
  ): ListFormatPart[];
}

/**
 * Create a pure TypeScript translator backed by an isolated `i18next` instance
 * (`keySeparator: false`, `nsSeparator: false`, `skipOnVariables: true`,
 * disabled `$t()` nesting, and `replace`-isolated interpolation values) plus
 * `Intl.PluralRules`, `Intl.NumberFormat`, and `Intl.ListFormat`.
 */
export function createTranslator<C extends Catalogue>(
  options: TranslatorOptions<C>,
): Translator<C> {
  const { catalogues, language, resolveKey } = options;
  const locale = options.formattingLocale ?? language;

  const activeCatalogue = catalogues[language] ?? {};
  const englishCatalogue = catalogues.en;

  const resources: Record<string, { translation: Record<string, string> }> = {
    en: { translation: flattenCatalogue(englishCatalogue) },
  };
  if (language !== "en") {
    resources[language] = { translation: flattenCatalogue(activeCatalogue) };
  }

  const instance: I18nInstance = i18next.createInstance();
  void instance.init({
    initAsync: false,
    lng: language,
    fallbackLng: "en",
    resources,
    keySeparator: false,
    nsSeparator: false,
    returnNull: false,
    returnEmptyString: false,
    interpolation: {
      prefix: "{",
      suffix: "}",
      escapeValue: false,
      skipOnVariables: true,
      // Disable $t(...) nesting so user text or translations cannot trigger recursive lookups.
      nestingPrefix: "\u0000",
      nestingSuffix: "\u0000",
    },
    missingInterpolationHandler: (_text, match) => match[0] ?? "",
  });

  const activePluralRules = new Intl.PluralRules(language);
  const englishPluralRules = new Intl.PluralRules("en");
  const defaultNumberFormat = new Intl.NumberFormat(locale);
  const defaultPercentFormat = new Intl.NumberFormat(locale, { style: "percent" });
  const defaultListFormat = new Intl.ListFormat(locale, {
    style: "long",
    type: "conjunction",
  });

  function resolveEntryKey(
    rawKey: CatalogueKey<C>,
    count?: number,
  ): { flatKey: string; template: string } {
    const key = resolveKey ? resolveKey(rawKey) : rawKey;
    const hasActive = Object.hasOwn(activeCatalogue, key) && activeCatalogue[key] !== undefined;
    const entry = hasActive ? activeCatalogue[key] : englishCatalogue[key];
    const rules = hasActive ? activePluralRules : englishPluralRules;

    if (typeof entry === "string") {
      return { flatKey: key, template: entry };
    }

    if (isPluralForms(entry)) {
      if (typeof count !== "number" || !Number.isFinite(count)) {
        throw new RangeError(
          `Plural translation key "${key}" requires a finite numeric "count" value.`,
        );
      }
      const category = rules.select(count);
      const chosen = Object.hasOwn(entry, category) ? category : "other";
      const template = entry[chosen] ?? entry.other;
      return { flatKey: `${key}${PLURAL_KEY_SEP}${chosen}`, template };
    }

    return { flatKey: key, template: key };
  }

  function t(
    key: CatalogueKey<C>,
    values?: Readonly<Record<string, string | number>>,
  ): string {
    const { flatKey } = resolveEntryKey(
      key,
      typeof values?.count === "number" ? values.count : undefined,
    );
    // Pass values through `replace` so placeholders named `lng`, `ns`, `context`,
    // `keyPrefix`, `ordinal`, or `postProcess` never collide with i18next options.
    if (!values) return instance.t(flatKey);
    const replace: Record<string, string> = {};
    for (const [k, v] of Object.entries(values)) {
      replace[k] = typeof v === "number" ? defaultNumberFormat.format(v) : v;
    }
    return instance.t(flatKey, { replace });
  }

  function formatValue(value: MessageValue<CatalogueKey<C>>): string {
    if (typeof value === "string") return value;
    if (typeof value === "number") return defaultNumberFormat.format(value);
    if (isIdentifier(value)) return value.value;
    if (Array.isArray(value)) {
      return defaultListFormat.format(value.map((item) => formatValue(item)));
    }
    return format(value as Message<CatalogueKey<C>>);
  }

  function format(msg: Message<CatalogueKey<C>>): string {
    if (!msg.values) return t(msg.key);
    const flatValues: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(msg.values)) {
      if (k === "count" && typeof v === "number") {
        flatValues[k] = v;
      } else {
        flatValues[k] = formatValue(v);
      }
    }
    return t(msg.key, flatValues);
  }

  function parts(
    key: CatalogueKey<C>,
    values?: Readonly<{ readonly count?: number }>,
  ): string[] {
    const { template } = resolveEntryKey(key, values?.count);
    return template.split(PLACEHOLDER_RE);
  }

  function segments(
    key: CatalogueKey<C>,
    values?: Readonly<{ readonly count?: number }>,
  ): TextSegment[] {
    const rawParts = parts(key, values);
    const out: TextSegment[] = [];
    for (let i = 0; i < rawParts.length; i += 1) {
      const part = rawParts[i]!;
      if (i % 2 === 0) {
        if (part.length > 0) out.push({ text: part });
      } else {
        out.push({ placeholder: part });
      }
    }
    return out;
  }

  function number(value: number, formatOptions?: Intl.NumberFormatOptions): string {
    if (!formatOptions) return defaultNumberFormat.format(value);
    return new Intl.NumberFormat(locale, formatOptions).format(value);
  }

  function percent(fraction: number, formatOptions?: Intl.NumberFormatOptions): string {
    if (!formatOptions) return defaultPercentFormat.format(fraction);
    return new Intl.NumberFormat(locale, {
      style: "percent",
      ...formatOptions,
    }).format(fraction);
  }

  function list(
    items: readonly string[],
    formatOptions?: Intl.ListFormatOptions,
  ): string {
    if (!formatOptions) return defaultListFormat.format(items);
    return new Intl.ListFormat(locale, {
      style: "long",
      type: "conjunction",
      ...formatOptions,
    }).format(items);
  }

  function listParts(
    items: readonly string[],
    formatOptions?: Intl.ListFormatOptions,
  ): ListFormatPart[] {
    const formatter = formatOptions
      ? new Intl.ListFormat(locale, {
          style: "long",
          type: "conjunction",
          ...formatOptions,
        })
      : defaultListFormat;
    return formatter.formatToParts(items);
  }

  return {
    language,
    locale,
    t,
    format,
    parts,
    segments,
    number,
    percent,
    list,
    listParts,
  };
}
