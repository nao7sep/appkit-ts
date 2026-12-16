import { Modal, VisuallyHidden } from "@mantine/core";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { installWebkitImeEscapeGuard, isComposingEvent } from "./ime.js";

interface ModalStackEntry {
  readonly id: symbol;
  readonly parentId: symbol | null;
  readonly getContentEl: () => HTMLElement | null;
}

const openModalStack: ModalStackEntry[] = [];
const escapeConsumedByDropdown = new WeakSet<KeyboardEvent>();
const ModalNestingContext = createContext<symbol | null>(null);

function registerModal(entry: ModalStackEntry): void {
  if (openModalStack.some((item) => item.id === entry.id)) return;
  // If a nested child modal registered earlier during the same React commit
  // (bottom-up layout/effect order), insert the parent directly before its
  // earliest child so the child stays on top of the stack.
  const firstChildIndex = openModalStack.findIndex(
    (item) => item.parentId === entry.id,
  );
  if (firstChildIndex >= 0) {
    openModalStack.splice(firstChildIndex, 0, entry);
  } else {
    openModalStack.push(entry);
  }
}

function unregisterModal(id: symbol): void {
  const index = openModalStack.findIndex((item) => item.id === id);
  if (index >= 0) openModalStack.splice(index, 1);
}

function isTopModal(id: symbol): boolean {
  return (
    openModalStack.length > 0 &&
    openModalStack[openModalStack.length - 1]!.id === id
  );
}

function isUsableFocusTarget(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if (el.closest('[aria-hidden="true"], [inert]')) return false;
  if ((el as HTMLButtonElement).disabled) return false;
  return true;
}

function isVisibleDropdownElement(el: Element): boolean {
  if (el.hasAttribute("hidden")) return false;
  if (el.closest('[aria-hidden="true"]')) return false;
  if (el instanceof HTMLElement) {
    if (el.style.display === "none" || el.style.visibility === "hidden") {
      return false;
    }
    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") {
        return false;
      }
    }
  }
  return true;
}

function resolvedZIndex(el: Element | null): number | null {
  let current: Element | null = el;
  while (current && current !== document.body && current !== document.documentElement) {
    if (current instanceof HTMLElement) {
      const inlineZ = current.style.zIndex;
      if (inlineZ && inlineZ !== "auto") {
        const parsed = Number.parseInt(inlineZ, 10);
        if (Number.isFinite(parsed)) return parsed;
      }
      if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
        const computedZ = window.getComputedStyle(current).zIndex;
        if (computedZ && computedZ !== "auto") {
          const parsed = Number.parseInt(computedZ, 10);
          if (Number.isFinite(parsed)) return parsed;
        }
      }
    }
    current = current.parentElement;
  }
  return null;
}

function isOwnedOutsideModal(candidate: Element, contentEl: HTMLElement | null): boolean {
  if (!contentEl) return false;
  if (contentEl.contains(candidate)) return false;

  const candidateIds = new Set<string>();
  const selfId = candidate.getAttribute("id");
  if (selfId) candidateIds.add(selfId);
  for (const nested of candidate.querySelectorAll("[id]")) {
    const id = nested.getAttribute("id");
    if (id) candidateIds.add(id);
  }

  if (candidateIds.size > 0 && typeof document !== "undefined") {
    const triggers = document.querySelectorAll("[aria-controls]");
    let foundAnyTrigger = false;
    let ownedByModal = false;
    for (const trigger of triggers) {
      const controls = trigger.getAttribute("aria-controls")?.split(/\s+/) ?? [];
      if (!controls.some((id) => candidateIds.has(id))) continue;
      foundAnyTrigger = true;
      if (contentEl.contains(trigger)) {
        ownedByModal = true;
        break;
      }
    }
    if (ownedByModal) {
      return false;
    }
    if (foundAnyTrigger) {
      return true;
    }
  }

  const modalZ = resolvedZIndex(contentEl);
  const candidateZ = resolvedZIndex(candidate);
  if (modalZ !== null && candidateZ !== null && candidateZ < modalZ) {
    return true;
  }

  return false;
}

function hasOpenDropdownForModal(contentEl: HTMLElement | null): boolean {
  if (typeof document !== "undefined") {
    const candidates = document.querySelectorAll(
      '.mantine-Popover-dropdown, [data-menu-dropdown], [data-combobox-dropdown], [role="menu"]',
    );
    for (const candidate of candidates) {
      if (isVisibleDropdownElement(candidate) && !isOwnedOutsideModal(candidate, contentEl)) {
        return true;
      }
    }
  }
  if (contentEl) {
    if (contentEl.querySelector('[aria-expanded="true"][aria-haspopup]')) {
      return true;
    }
  }
  return false;
}

function defaultRestoreFocus(
  opener: HTMLElement | null,
  fallbackFocus?: () => HTMLElement | null,
): void {
  if (isUsableFocusTarget(opener)) {
    opener.focus();
    return;
  }

  // Walk the managed modal stack from top down (not arbitrary DOM order) when
  // another AppModal remains open underneath.
  for (let i = openModalStack.length - 1; i >= 0; i -= 1) {
    const contentEl = openModalStack[i]!.getContentEl();
    if (!contentEl || !isUsableFocusTarget(contentEl)) continue;
    const focusable = contentEl.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    if (isUsableFocusTarget(focusable)) {
      focusable.focus();
      return;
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
  borderless = false,
  titleHidden = false,
  closeDisabled = false,
  showCloseButton = true,
  closeButtonLabel = "Close",
  describedById,
  fallbackFocus,
  zIndex,
}: AppModalProps) {
  const reactId = useId();
  const parentStackId = useContext(ModalNestingContext);
  const stackIdRef = useRef<symbol | null>(null);
  if (stackIdRef.current === null) {
    stackIdRef.current = Symbol(`AppModal:${reactId}`);
  }
  const stackId = stackIdRef.current;

  const contentRef = useRef<HTMLElement | null>(null);
  const describedByIdRef = useRef(describedById);
  describedByIdRef.current = describedById;
  const setContentNode = useCallback((node: HTMLElement | null) => {
    contentRef.current = node;
    if (node && describedByIdRef.current) {
      node.setAttribute("aria-describedby", describedByIdRef.current);
    }
  }, []);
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

  useLayoutEffect(() => {
    if (!opened) return;
    registerModal({
      id: stackId,
      parentId: parentStackId,
      getContentEl: () => contentRef.current,
    });
    return () => {
      unregisterModal(stackId);
    };
  }, [opened, stackId, parentStackId]);

  // Mantine's ModalBaseContent hardcodes `aria-describedby` after `{...others}`,
  // so apply custom `describedById` directly on the dialog node while skipping
  // `Modal.Body`'s `useModalBodyId` registration.
  useLayoutEffect(() => {
    const node = contentRef.current;
    if (!node || !describedById) return;
    node.setAttribute("aria-describedby", describedById);
  }, [opened, describedById]);

  useEffect(() => {
    if (!opened) {
      openerRef.current = null;
      return;
    }

    mountedOpenRef.current = true;
    const uninstallImeGuard = installWebkitImeEscapeGuard();

    // Capture-phase snapshot detects open dropdowns BEFORE Mantine's own
    // keydown handler unmounts the dropdown on the same Escape event.
    const handleKeyDownCapture = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (!isTopModal(stackId)) return;
      if (hasOpenDropdownForModal(contentRef.current)) {
        escapeConsumedByDropdown.add(event);
      }
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (event.repeat) return;
      if (event.defaultPrevented) return;
      if (escapeConsumedByDropdown.has(event)) return;
      if (
        event.target instanceof Element &&
        event.target.closest("[data-mantine-stop-propagation]")
      ) {
        return;
      }
      if (!isTopModal(stackId)) return;
      if (closeDisabledRef.current) return;
      if (isComposingEvent(event)) return;

      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };

    if (typeof window !== "undefined") {
      window.addEventListener("keydown", handleKeyDownCapture, true);
      window.addEventListener("keydown", handleKeyDown);
    }

    return () => {
      mountedOpenRef.current = false;
      uninstallImeGuard();
      if (typeof window !== "undefined") {
        window.removeEventListener("keydown", handleKeyDownCapture, true);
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

  const bodyStyle = {
    flex: 1,
    minHeight: 0,
    overflowY: "auto" as const,
    padding: titleHidden ? "0.25rem 1.25rem 1rem" : "1rem 1.25rem",
    display: "flex",
    flexDirection: "column" as const,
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
      styles={{
        // Apply flex-column layout strictly to the `content` slot, never via
        // `Modal.Content`'s `style` prop: Mantine forwards `Modal.Content`'s
        // `style` to both `content` and `inner`, turning `.mantine-Modal-inner`
        // into a centered column container where `container-type: inline-size`
        // collapses the modal width to 0px.
        content: {
          display: "flex",
          flexDirection: "column",
          maxHeight: "85vh",
          overflow: "hidden",
        },
      }}
    >
      <Modal.Overlay />
      <Modal.Content
        ref={setContentNode}
        aria-busy={closeDisabled || undefined}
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
          <Modal.Title style={{ fontWeight: 600 }}>
            {titleHidden ? <VisuallyHidden>{title}</VisuallyHidden> : title}
          </Modal.Title>
          {showCloseButton ? (
            <Modal.CloseButton
              disabled={closeDisabled}
              aria-label={closeButtonLabel}
            />
          ) : null}
        </Modal.Header>

        <ModalNestingContext.Provider value={stackId}>
          {headerBand ? (
            <div style={{ flexShrink: 0 }}>{headerBand}</div>
          ) : null}

          {describedById ? (
            <div className="mantine-Modal-body" style={bodyStyle}>
              {children}
            </div>
          ) : (
            <Modal.Body style={bodyStyle}>{children}</Modal.Body>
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
        </ModalNestingContext.Provider>
      </Modal.Content>
    </Modal.Root>
  );
}
