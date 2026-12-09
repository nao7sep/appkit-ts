import { Modal, VisuallyHidden } from "@mantine/core";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { installWebkitImeEscapeGuard, isComposingEvent } from "./ime.js";

const openModalStack: symbol[] = [];

function registerModal(id: symbol): void {
  if (!openModalStack.includes(id)) {
    openModalStack.push(id);
  }
}

function unregisterModal(id: symbol): void {
  const index = openModalStack.indexOf(id);
  if (index >= 0) openModalStack.splice(index, 1);
}

function isTopModal(id: symbol): boolean {
  return openModalStack.length > 0 && openModalStack[openModalStack.length - 1] === id;
}

function isUsableFocusTarget(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if (el.closest('[aria-hidden="true"], [inert]')) return false;
  if ((el as HTMLButtonElement).disabled) return false;
  return true;
}

function defaultRestoreFocus(
  opener: HTMLElement | null,
  fallbackFocus?: () => HTMLElement | null,
): void {
  if (isUsableFocusTarget(opener)) {
    opener.focus();
    return;
  }

  // If another dialog remains open underneath, focus inside the topmost one.
  if (typeof document !== "undefined") {
    const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"]');
    const topDialog = dialogs[dialogs.length - 1] ?? null;
    if (topDialog && isUsableFocusTarget(topDialog)) {
      const focusable = topDialog.querySelector<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (isUsableFocusTarget(focusable)) {
        focusable.focus();
        return;
      }
    }
  }

  const fallback = fallbackFocus?.() ?? null;
  if (isUsableFocusTarget(fallback)) {
    fallback.focus();
  }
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
  /** Maximum width in pixels (`min(85vw, widthCap)`). Default: 600. */
  readonly widthCap?: number;
  /** Omit visible header divider chrome. Default: false. */
  readonly borderless?: boolean;
  /** Keep title accessible to screen readers while hiding visible title chrome. Default: false. */
  readonly titleHidden?: boolean;
  /** Disable close button and Escape while a critical action is in progress. Default: false. */
  readonly closeDisabled?: boolean;
  /** Accessible label for the header close button. */
  readonly closeButtonLabel?: string;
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
  borderless = false,
  titleHidden = false,
  closeDisabled = false,
  closeButtonLabel = "Close",
  fallbackFocus,
  zIndex,
}: AppModalProps) {
  const reactId = useId();
  const stackIdRef = useRef<symbol | null>(null);
  if (stackIdRef.current === null) {
    stackIdRef.current = Symbol(`AppModal:${reactId}`);
  }
  const stackId = stackIdRef.current;

  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const mountedOpenRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const closeDisabledRef = useRef(closeDisabled);
  const fallbackFocusRef = useRef(fallbackFocus);

  onCloseRef.current = onClose;
  closeDisabledRef.current = closeDisabled;
  fallbackFocusRef.current = fallbackFocus;

  // Capture opener synchronously on the closed -> open transition before
  // Mantine's FocusTrap moves focus into the dialog.
  if (opened && !wasOpenRef.current) {
    wasOpenRef.current = true;
    const active = typeof document !== "undefined" ? document.activeElement : null;
    openerRef.current = active instanceof HTMLElement ? active : null;
  } else if (!opened && wasOpenRef.current) {
    wasOpenRef.current = false;
  }

  useEffect(() => {
    if (!opened) {
      openerRef.current = null;
      return;
    }

    mountedOpenRef.current = true;
    registerModal(stackId);
    const uninstallImeGuard = installWebkitImeEscapeGuard();

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (!isTopModal(stackId)) return;
      if (closeDisabledRef.current) return;
      if (isComposingEvent(event)) return;
      if (
        typeof document !== "undefined" &&
        document.querySelector("[data-menu-dropdown], .mantine-Popover-dropdown")
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };

    if (typeof window !== "undefined") {
      window.addEventListener("keydown", handleKeyDown);
    }

    return () => {
      mountedOpenRef.current = false;
      unregisterModal(stackId);
      uninstallImeGuard();
      if (typeof window !== "undefined") {
        window.removeEventListener("keydown", handleKeyDown);
      }

      // Defer restoration to a microtask so React StrictMode's immediate
      // simulated remount sees `mountedOpenRef.current === true` and skips
      // focus theft, while genuine closes and unmounts restore focus cleanly.
      const capturedOpener = openerRef.current;
      queueMicrotask(() => {
        if (mountedOpenRef.current) return;
        defaultRestoreFocus(capturedOpener, fallbackFocusRef.current);
      });
    };
  }, [opened, stackId]);

  const handleRequestClose = (): void => {
    if (closeDisabledRef.current) return;
    onCloseRef.current();
  };

  return (
    <Modal.Root
      opened={opened}
      onClose={handleRequestClose}
      centered
      closeOnClickOutside={false}
      closeOnEscape={false}
      returnFocus={false}
      transitionProps={{ duration: 0 }}
      size={`min(85vw, ${widthCap}px)`}
      xOffset="7.5vw"
      yOffset="7.5vh"
      zIndex={zIndex}
      padding={0}
    >
      <Modal.Overlay />
      <Modal.Content
        aria-busy={closeDisabled || undefined}
        style={{
          display: "flex",
          flexDirection: "column",
          maxHeight: "85vh",
          overflow: "hidden",
        }}
      >
        <Modal.Header
          style={{
            flexShrink: 0,
            padding: titleHidden ? "0.75rem 0.75rem 0" : "0.875rem 1.25rem",
            borderBottom:
              borderless || titleHidden
                ? "none"
                : "1px solid var(--mantine-color-default-border)",
          }}
        >
          <Modal.Title>
            {titleHidden ? <VisuallyHidden>{title}</VisuallyHidden> : title}
          </Modal.Title>
          <Modal.CloseButton
            disabled={closeDisabled}
            aria-label={closeButtonLabel}
          />
        </Modal.Header>

        {headerBand ? (
          <div style={{ flexShrink: 0 }}>{headerBand}</div>
        ) : null}

        <Modal.Body
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: "auto",
            padding: "1rem 1.25rem",
            display: "flex",
            flexDirection: "column",
          }}
        >
          {children}
        </Modal.Body>

        {footer ? (
          <div
            style={{
              flexShrink: 0,
              padding: "0.75rem 1.25rem",
              borderTop: borderless
                ? "none"
                : "1px solid var(--mantine-color-default-border)",
              display: "flex",
              justifyContent: "flex-end",
              gap: "0.5rem",
            }}
          >
            {footer}
          </div>
        ) : null}
      </Modal.Content>
    </Modal.Root>
  );
}
