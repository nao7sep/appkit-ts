import { TextInput, type TextInputProps } from "@mantine/core";
import { useLayoutEffect, useRef } from "react";
import { singleLine } from "../core/text-cleanup.js";

export interface WholeNumberRange {
  readonly min: number;
  readonly max: number;
}

/**
 * Parse a whole-number string (including NFKC full-width IME digits `０-９`)
 * within the inclusive `range`. Returns `null` for blank, non-digit, non-safe,
 * or out-of-range inputs without mutating the draft text.
 */
export function parseWholeNumber(
  text: string,
  range: WholeNumberRange,
): number | null {
  const normalized = singleLine(text.normalize("NFKC"), { flattenLineBreaks: false });
  if (!/^[0-9]+$/.test(normalized)) return null;
  const value = Number(normalized);
  if (!Number.isSafeInteger(value)) return null;
  if (value < range.min || value > range.max) return null;
  return value;
}

export interface WholeNumberInputProps
  extends Omit<TextInputProps, "type" | "value" | "onChange" | "inputMode"> {
  readonly value: string;
  readonly onValueChange: (nextText: string) => void;
  /** Optional ID of an external issue/error element attached via `aria-describedby` only while invalid. */
  readonly issueId?: string;
}

function splitTokens(value: string | null | undefined): string[] {
  if (!value) return [];
  return value.trim().split(/\s+/).filter(Boolean);
}

/**
 * Text-preserving numeric input (`inputMode="numeric"` instead of `<input type="number">`)
 * so invalid or IME drafts are never silently clamped, rounded, or cleared.
 */
export function WholeNumberInput({
  value,
  onValueChange,
  error,
  issueId,
  "aria-describedby": ariaDescribedBy,
  ...rest
}: WholeNumberInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const managedTokensRef = useRef<string[]>([]);
  const invalid = Boolean(error);

  // Mantine's Input spreads its internal `aria-describedby: ctx?.describedBy`
  // AFTER user props, which overwrites consumer-supplied `aria-describedby` on
  // `<TextInput>`. Merge consumer tokens + `issueId` while preserving any
  // description/error IDs rendered by Mantine itself.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;

    const prevManaged = new Set(managedTokensRef.current);
    const mantineTokens = splitTokens(el.getAttribute("aria-describedby")).filter(
      (token) => !prevManaged.has(token),
    );
    const nextManaged = [
      ...splitTokens(ariaDescribedBy),
      ...(invalid ? splitTokens(issueId) : []),
    ];
    managedTokensRef.current = nextManaged;

    const merged = [...new Set([...mantineTokens, ...nextManaged])];
    if (merged.length > 0) {
      el.setAttribute("aria-describedby", merged.join(" "));
    } else {
      el.removeAttribute("aria-describedby");
    }
  }, [ariaDescribedBy, invalid, issueId, rest.description, error]);

  return (
    <TextInput
      ref={inputRef}
      type="text"
      inputMode="numeric"
      spellCheck={false}
      value={value}
      error={error}
      onChange={(event) => onValueChange(event.currentTarget.value)}
      {...rest}
    />
  );
}
