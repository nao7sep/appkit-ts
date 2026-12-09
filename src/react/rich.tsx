import { Fragment, createElement, type ReactNode } from "react";
import type { Catalogue, CatalogueKey, Translator } from "../i18n/index.js";

export interface RichRenderOptions {
  /** Convert `\n` characters in literal text segments into `<br />` elements. Default: false. */
  readonly preserveLineBreaks?: boolean;
}

function renderLiteral(text: string, keyPrefix: number, preserveLineBreaks: boolean): ReactNode {
  if (!preserveLineBreaks || !text.includes("\n")) return text;
  const lines = text.split("\n");
  const nodes: ReactNode[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (i > 0) nodes.push(createElement("br", { key: `${keyPrefix}-br-${i}` }));
    if (lines[i]!.length > 0) nodes.push(lines[i]!);
  }
  return createElement(Fragment, { key: keyPrefix }, ...nodes);
}

/**
 * Render alternating `[literal, placeholder, literal, ...]` tokens (as produced
 * by `translator.parts(...)`) into keyed React nodes. Missing placeholder keys
 * fall back to literal `{name}` text.
 */
export function renderRichParts(
  parts: readonly string[],
  values: Readonly<Record<string, ReactNode>>,
  options: RichRenderOptions = {},
): ReactNode[] {
  const { preserveLineBreaks = false } = options;
  return parts.map((part, index) => {
    if (index % 2 === 0) {
      return renderLiteral(part, index, preserveLineBreaks);
    }
    const content = Object.hasOwn(values, part) ? values[part] : `{${part}}`;
    return createElement(Fragment, { key: index }, content);
  });
}

/**
 * Render a localized message containing React node placeholders via
 * `translator.parts(...)`.
 */
export function rich<C extends Catalogue>(
  translator: Translator<C>,
  key: CatalogueKey<C>,
  values: Readonly<Record<string, ReactNode>>,
  options?: RichRenderOptions & { readonly count?: number },
): ReactNode[] {
  const tokens = translator.parts(
    key,
    options?.count !== undefined ? { count: options.count } : undefined,
  );
  return renderRichParts(tokens, values, options);
}
