import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type CompositionEventHandler,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";

export type KeyboardEventLike =
  | KeyboardEvent
  | ReactKeyboardEvent<Element>;

function getNativeKeyboardEvent(event: KeyboardEventLike): KeyboardEvent {
  return "nativeEvent" in event ? event.nativeEvent : event;
}

/**
 * Check whether a keyboard event is part of an active IME composition,
 * covering both `isComposing` and the legacy WebKit/Chromium `keyCode === 229` signal.
 */
export function isComposingEvent(event: KeyboardEventLike): boolean {
  const native = getNativeKeyboardEvent(event);
  return native.isComposing || (native as { keyCode?: number }).keyCode === 229;
}

/**
 * Combine a per-input `useComposing()` ref with native keyboard IME checks.
 */
export function isComposingKeyboardEvent(
  composingRef: RefObject<boolean>,
  event: KeyboardEventLike,
): boolean {
  return Boolean(composingRef.current) || isComposingEvent(event);
}

export interface ComposingHandlers {
  readonly onCompositionStart: CompositionEventHandler<HTMLElement>;
  readonly onCompositionEnd: CompositionEventHandler<HTMLElement>;
}

export interface UseComposingResult {
  readonly composingRef: RefObject<boolean>;
  readonly handlers: ComposingHandlers;
}

/**
 * Track IME composition on a text input, keeping `composingRef.current === true`
 * across one `requestAnimationFrame` after `compositionend` so WebKit's trailing
 * keydown (such as Enter/Escape confirming or cancelling IME) is still guarded.
 */
export function useComposing(): UseComposingResult {
  const composingRef = useRef(false);
  const frameRef = useRef<number | null>(null);

  const cancelPendingClear = useCallback(() => {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
  }, []);

  const onCompositionStart = useCallback(() => {
    cancelPendingClear();
    composingRef.current = true;
  }, [cancelPendingClear]);

  const onCompositionEnd = useCallback(() => {
    cancelPendingClear();
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      composingRef.current = false;
    });
  }, [cancelPendingClear]);

  useEffect(() => cancelPendingClear, [cancelPendingClear]);

  const handlers = useMemo<ComposingHandlers>(
    () => ({ onCompositionStart, onCompositionEnd }),
    [onCompositionStart, onCompositionEnd],
  );

  return { composingRef, handlers };
}

/**
 * Install a capture-phase listener on `target` (default `window`) that stops
 * `Escape` keydown propagation while an IME composition is active or during
 * WebKit's 1-rAF post-`compositionend` tail. Returns an idempotent unsubscribe
 * function.
 */
export function installWebkitImeEscapeGuard(
  target: EventTarget = window,
): () => void {
  let composing = false;
  let frameId: number | null = null;
  let released = false;

  const cancelFrame = (): void => {
    if (frameId !== null) {
      cancelAnimationFrame(frameId);
      frameId = null;
    }
  };

  const onStart = (): void => {
    cancelFrame();
    composing = true;
  };

  const onEnd = (): void => {
    cancelFrame();
    frameId = requestAnimationFrame(() => {
      frameId = null;
      composing = false;
    });
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && (composing || isComposingEvent(event))) {
      event.stopImmediatePropagation();
    }
  };

  target.addEventListener("compositionstart", onStart, true);
  target.addEventListener("compositionend", onEnd, true);
  target.addEventListener("keydown", onKeyDown as EventListener, true);

  return () => {
    if (released) return;
    released = true;
    cancelFrame();
    target.removeEventListener("compositionstart", onStart, true);
    target.removeEventListener("compositionend", onEnd, true);
    target.removeEventListener("keydown", onKeyDown as EventListener, true);
  };
}
