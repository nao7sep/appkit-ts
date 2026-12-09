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
  if (native.isComposing) return true;
  return (native as { keyCode?: number }).keyCode === 229;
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
    if (frameRef.current !== null && typeof cancelAnimationFrame === "function") {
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
    if (typeof requestAnimationFrame === "function") {
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = null;
        composingRef.current = false;
      });
    } else {
      composingRef.current = false;
    }
  }, [cancelPendingClear]);

  useEffect(() => cancelPendingClear, [cancelPendingClear]);

  const handlers = useMemo<ComposingHandlers>(
    () => ({ onCompositionStart, onCompositionEnd }),
    [onCompositionStart, onCompositionEnd],
  );

  return { composingRef, handlers };
}

interface GuardState {
  users: number;
  composing: boolean;
  frameId: number | null;
  onStart: () => void;
  onEnd: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
}

const guardStates = new WeakMap<EventTarget, GuardState>();

/**
 * Install a ref-counted capture-phase listener on `target` (default `window`)
 * that stops `Escape` keydown propagation while an IME composition is active or
 * during WebKit's 1-rAF post-`compositionend` tail. Returns an idempotent
 * unsubscribe function.
 */
export function installWebkitImeEscapeGuard(
  target: EventTarget | undefined = typeof window !== "undefined" ? window : undefined,
): () => void {
  if (!target) return () => {};

  let state = guardStates.get(target);
  if (!state) {
    const cancelFrame = (s: GuardState): void => {
      if (s.frameId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(s.frameId);
        s.frameId = null;
      }
    };

    state = {
      users: 0,
      composing: false,
      frameId: null,
      onStart: () => {
        cancelFrame(state!);
        state!.composing = true;
      },
      onEnd: () => {
        cancelFrame(state!);
        if (typeof requestAnimationFrame === "function") {
          state!.frameId = requestAnimationFrame(() => {
            state!.frameId = null;
            state!.composing = false;
          });
        } else {
          state!.composing = false;
        }
      },
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key === "Escape" && (state!.composing || isComposingEvent(event))) {
          event.stopImmediatePropagation();
        }
      },
    };

    target.addEventListener("compositionstart", state.onStart, true);
    target.addEventListener("compositionend", state.onEnd, true);
    target.addEventListener("keydown", state.onKeyDown as EventListener, true);
    guardStates.set(target, state);
  }

  state.users += 1;
  let released = false;

  return () => {
    if (released) return;
    released = true;
    const current = guardStates.get(target);
    if (!current) return;
    current.users -= 1;
    if (current.users <= 0) {
      if (current.frameId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(current.frameId);
      }
      target.removeEventListener("compositionstart", current.onStart, true);
      target.removeEventListener("compositionend", current.onEnd, true);
      target.removeEventListener("keydown", current.onKeyDown as EventListener, true);
      guardStates.delete(target);
    }
  };
}
