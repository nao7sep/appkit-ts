import { Modal, VisuallyHidden } from "@mantine/core";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { installWebkitImeEscapeGuard } from "./ime.js";

interface OpenModalEntry {
  readonly id: symbol;
  zIndex: number;
}

const openModals: OpenModalEntry[] = [];
let nextStackOffset = 0;

function isTopModal(id: symbol): boolean {
  if (openModals.length <= 1) return true;
  let top = openModals[0]!;
  for (let i = 1; i < openModals.length; i += 1) {
    const candidate = openModals[i]!;
    if (candidate.zIndex >= top.zIndex) {
      top = candidate;
    }
  }
  return top.id === id;
}

function isUsableFocusTarget(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if (el.closest('[aria-hidden="true"], [inert]')) return false;
  if ((el as HTMLButtonElement).disabled) return false;
  return true;
}

export interface AppModalProps {
  readonly opened: boolean;
  readonly onClose: () => void;
  readonly title: ReactNode;
  readonly children: ReactNode;
  /** Optional band pinned between the header and scrolling body. */
  readonly headerBand?: ReactNode;
  /** Optional footer pinned below the scrolling body. */
  readonly footer?: ReactNode;
  /** Maximum width in pixels (`min(85vw, widthCap)`). Ignored when `fullScreen` is true. Default: 600. */
  readonly widthCap?: number;
  /** Fill the viewport edge-to-edge (`100dvh`), for mobile web forms and settings. Default: false. */
  readonly fullScreen?: boolean;
  /** Omit visible header divider chrome. Default: false. */
  readonly borderless?: boolean;
  /** Keep title accessible to screen readers while hiding visible title chrome. Default: false. */
  readonly titleHidden?: boolean;
  /** Disable close button and Escape while a critical action is in progress. Default: false. */
  readonly closeDisabled?: boolean;
  /** Render the header close button. Default: true. */
  readonly showCloseButton?: boolean;
  /** Accessible label for the header close button. */
  readonly closeButtonLabel?: string;
  /** Optional element ID describing the modal body, wired to `aria-describedby` on `Modal.Content`. */
  readonly describedById?: string;
  /** Injectable fallback focus target when the captured opener is gone or inert. */
  readonly fallbackFocus?: () => HTMLElement | null;
  /** Optional base z-index offset. */
  readonly zIndex?: number;
}

export function AppModal({
  opened,
  onClose,
  title,
  children,
  headerBand,
  footer,
  widthCap = 600,
  fullScreen = false,
  borderless = false,
  titleHidden = false,
  closeDisabled = false,
  showCloseButton = true,
  closeButtonLabel = "Close",
  describedById,
  fallbackFocus,
  zIndex,
}: AppModalProps) {
  const modalIdRef = useRef<symbol | null>(null);
  if (modalIdRef.current === null) {
    modalIdRef.current = Symbol("AppModal");
  }
  const modalId = modalIdRef.current;
  const stackZIndexRef = useRef(200);
  const entryRef = useRef<OpenModalEntry | null>(null);

  const contentRef = useRef<HTMLElement | null>(null);
  const describedByIdRef = useRef(describedById);
  describedByIdRef.current = describedById;
  const setContentNode = useCallback((node: HTMLElement | null) => {
    contentRef.current = node;
    if (node && describedByIdRef.current) {
      node.setAttribute("aria-describedby", describedByIdRef.current);
    }
  }, []);

  const openedRef = useRef(opened);
  openedRef.current = opened;
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const restoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fallbackFocusRef = useRef(fallbackFocus);
  fallbackFocusRef.current = fallbackFocus;

  if (opened && !wasOpenRef.current) {
    wasOpenRef.current = true;
    stackZIndexRef.current = 200 + nextStackOffset++;
    const active = typeof document !== "undefined" ? document.activeElement : null;
    openerRef.current =
      active && active instanceof HTMLElement && active !== document.body ? active : null;
  } else if (!opened && wasOpenRef.current) {
    wasOpenRef.current = false;
  }

  const effectiveZIndex = zIndex ?? stackZIndexRef.current;

  // Register capture-phase IME and Escape-repeat guards once on mount in a
  // layout effect so they always run ahead of Mantine ModalBase's capture
  // Escape listener (which Mantine registers once on mount via useEffect).
  useLayoutEffect(() => {
    const uninstallImeGuard = installWebkitImeEscapeGuard();
    const stopRepeatEscape = (event: KeyboardEvent): void => {
      if (openedRef.current && event.key === "Escape" && event.repeat) {
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", stopRepeatEscape, true);
    return () => {
      uninstallImeGuard();
      window.removeEventListener("keydown", stopRepeatEscape, true);
    };
  }, []);

  useLayoutEffect(() => {
    if (!opened) return;
    const entry: OpenModalEntry = { id: modalId, zIndex: effectiveZIndex };
    entryRef.current = entry;
    openModals.push(entry);
    return () => {
      entryRef.current = null;
      const idx = openModals.indexOf(entry);
      if (idx >= 0) openModals.splice(idx, 1);
      if (openModals.length === 0) nextStackOffset = 0;
    };
  }, [opened, modalId]);

  useLayoutEffect(() => {
    if (entryRef.current !== null) {
      entryRef.current.zIndex = effectiveZIndex;
    }
  }, [opened, effectiveZIndex]);

  // Mantine's ModalBaseContent sets `aria-describedby` after `{...others}`, so
  // keep a custom `describedById` applied directly on the dialog node.
  useLayoutEffect(() => {
    const node = contentRef.current;
    if (!node || !describedById) return;
    node.setAttribute("aria-describedby", describedById);
  }, [opened, describedById]);

  // Fallback focus restoration after Mantine's native `returnFocus` (10ms) for
  // unmounted modals or openers that were removed from the DOM while open.
  useEffect(() => {
    if (!opened) return;
    if (restoreTimerRef.current !== null) {
      clearTimeout(restoreTimerRef.current);
      restoreTimerRef.current = null;
    }
    return () => {
      const capturedOpener = openerRef.current;
      restoreTimerRef.current = setTimeout(() => {
        restoreTimerRef.current = null;
        if (typeof document === 'undefined') return;
        if (document.activeElement && document.activeElement !== document.body) return;
        if (isUsableFocusTarget(capturedOpener)) {
          capturedOpener.focus();
          return;
        }
        const fallback = fallbackFocusRef.current?.() ?? null;
        if (isUsableFocusTarget(fallback)) {
          fallback.focus();
        }
      }, 15);
    };
  }, [opened]);

  const handleRequestClose = (): void => {
    if (closeDisabled || !isTopModal(modalId)) return;
    const activeDialog = document.activeElement?.closest('[aria-modal="true"]');
    if (activeDialog && contentRef.current && activeDialog !== contentRef.current) {
      return;
    }
    onClose();
  };

  const bodyPadding = titleHidden ? "0.25rem 1.25rem 1rem" : "1rem 1.25rem";

  return (
    <Modal.Root
      opened={opened}
      onClose={handleRequestClose}
      closeOnClickOutside={false}
      closeOnEscape={!closeDisabled}
      returnFocus
      fullScreen={fullScreen}
      size={fullScreen ? undefined : `min(85vw, ${widthCap}px)`}
      zIndex={effectiveZIndex}
      padding={0}
    >
      <Modal.Overlay />
      <Modal.Content
        ref={setContentNode}
        aria-busy={closeDisabled || undefined}
        style={fullScreen ? { maxHeight: "100dvh", height: "100dvh", borderRadius: 0 } : undefined}
      >
        <Modal.Header
          style={{
            padding: titleHidden ? "0.75rem 0.75rem 0" : "0.875rem 1.25rem",
            ...(borderless || titleHidden ? { borderBottom: "none" } : {}),
          }}
        >
          <Modal.Title>
            {titleHidden ? <VisuallyHidden>{title}</VisuallyHidden> : title}
          </Modal.Title>
          {showCloseButton ? (
            <Modal.CloseButton
              disabled={closeDisabled}
              aria-label={closeButtonLabel}
            />
          ) : null}
        </Modal.Header>

        {headerBand ? <div style={{ flexShrink: 0 }}>{headerBand}</div> : null}

        {describedById ? (
          <div
            className="mantine-Modal-body"
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              padding: bodyPadding,
            }}
          >
            {children}
          </div>
        ) : (
          <Modal.Body style={{ padding: bodyPadding }}>{children}</Modal.Body>
        )}

        {footer ? (
          <footer
            style={{
              flexShrink: 0,
              padding: "0.75rem 1.25rem",
              borderTop: borderless
                ? "none"
                : "1px solid var(--mantine-color-default-border)",
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: "0.5rem",
            }}
          >
            {footer}
          </footer>
        ) : null}
      </Modal.Content>
    </Modal.Root>
  );
}
