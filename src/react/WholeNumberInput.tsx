import { TextInput, type TextInputProps } from "@mantine/core";
import { useLayoutEffect, useRef } from "react";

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
  const normalized = text.normalize("NFKC").trim();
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

/**
 * Text-preserving numeric input (`inputMode="numeric"` instead of `<input type="number">`)
 * so invalid or IME drafts are never silently clamped, rounded, or cleared.
 */
export function WholeNumberInput({
  value,
  onValueChange,
  error,
  issueId,
  ...rest
}: WholeNumberInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const invalid = Boolean(error);

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el || !issueId) return;
    if (invalid) {
      el.setAttribute("aria-describedby", issueId);
    } else if (el.getAttribute("aria-describedby") === issueId) {
      el.removeAttribute("aria-describedby");
    }
  }, [invalid, issueId]);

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
