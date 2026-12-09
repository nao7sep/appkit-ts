const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/**
 * Return true if `target` is inside a native text-editing element (textarea,
 * text-accepting input, or contenteditable region).
 */
export function isEditableTarget(target: EventTarget | null): boolean {
  let node: HTMLElement | null =
    target instanceof HTMLElement
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;

  while (node) {
    if (node.isContentEditable) return true;
    const tag = node.tagName;
    if (tag === "TEXTAREA") return true;
    if (tag === "INPUT") {
      const type = (node as HTMLInputElement).type.toLowerCase();
      return !NON_TEXT_INPUT_TYPES.has(type);
    }
    node = node.parentElement;
  }

  return false;
}

/**
 * Prevent unhandled external file drops (and non-editable drags) from
 * navigating the webview or replacing the app document.
 */
export function denyUnhandledExternalDrop(event: DragEvent): void {
  if (event.defaultPrevented) return;

  const transfer = event.dataTransfer;
  const hasFiles =
    Array.from(transfer?.types ?? []).includes("Files") ||
    Array.from(transfer?.items ?? []).some((item) => item.kind === "file");

  if (!hasFiles && isEditableTarget(event.target)) return;

  event.preventDefault();
  if (transfer) transfer.dropEffect = "none";
}

/**
 * Attach `dragover` and `drop` boundary guards to `target` (default `window`)
 * and return an idempotent cleanup function.
 */
export function installExternalDropGuard(
  target: EventTarget | undefined = typeof window !== "undefined" ? window : undefined,
): () => void {
  if (!target) return () => {};
  const listener = denyUnhandledExternalDrop as EventListener;
  target.addEventListener("dragover", listener);
  target.addEventListener("drop", listener);
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    target.removeEventListener("dragover", listener);
    target.removeEventListener("drop", listener);
  };
}
