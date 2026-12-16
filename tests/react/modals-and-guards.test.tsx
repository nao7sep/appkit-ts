// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  AboutModal,
  AppModal,
  createAppMantineTheme,
  denyUnhandledExternalDrop,
  installExternalDropGuard,
  installWebkitImeEscapeGuard,
  isComposingEvent,
  useComposing,
} from "../../src/react/index.js";
import { installJsdomPolyfills } from "./setup-dom.js";

beforeAll(() => {
  installJsdomPolyfills();
});

afterEach(() => {
  cleanup();
});

const theme = createAppMantineTheme();

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("react/AppModal", () => {
  it("closes only the topmost modal on Escape and respects closeDisabled", () => {
    const closeFirst = vi.fn();
    const closeSecond = vi.fn();

    const { rerender } = render(
      <MantineProvider theme={theme}>
        <AppModal opened onClose={closeFirst} title="First">
          <p>First body</p>
        </AppModal>
        <AppModal opened onClose={closeSecond} title="Second">
          <p>Second body</p>
        </AppModal>
      </MantineProvider>,
    );

    // Repeated Escape from holding the key does not close the modal.
    fireEvent.keyDown(window, { key: "Escape", repeat: true });
    expect(closeSecond).not.toHaveBeenCalled();
    expect(closeFirst).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(closeSecond).toHaveBeenCalledTimes(1);
    expect(closeFirst).not.toHaveBeenCalled();

    // When top modal has closeDisabled, Escape does not close either modal.
    rerender(
      <MantineProvider theme={theme}>
        <AppModal opened onClose={closeFirst} title="First">
          <p>First body</p>
        </AppModal>
        <AppModal opened onClose={closeSecond} title="Second" closeDisabled>
          <p>Second body</p>
        </AppModal>
      </MantineProvider>,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(closeSecond).toHaveBeenCalledTimes(1);
    expect(closeFirst).not.toHaveBeenCalled();
  });

  it("keeps nested same-commit child modal on top and respects defaultPrevented, stopPropagation, and capture-phase dropdowns", () => {
    const closeParent = vi.fn();
    const closeChild = vi.fn();

    render(
      <MantineProvider theme={theme}>
        <AppModal opened onClose={closeParent} title="Parent" footer={<button type="button">Parent Footer</button>}>
          <AppModal opened onClose={closeChild} title="Child" footer={<button type="button">Child Footer</button>}>
            <div data-mantine-stop-propagation>
              <button type="button">Stop target</button>
            </div>
          </AppModal>
        </AppModal>
      </MantineProvider>,
    );

    // Modal footer uses semantic <footer> landmark
    expect(document.querySelectorAll("footer").length).toBeGreaterThanOrEqual(2);

    // Target inside [data-mantine-stop-propagation] does not close modal
    const stopBtn = screen.getByRole("button", { name: "Stop target" });
    fireEvent.keyDown(stopBtn, { key: "Escape" });
    expect(closeChild).not.toHaveBeenCalled();
    expect(closeParent).not.toHaveBeenCalled();

    // Already defaultPrevented Escape does not close modal
    const prevented = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    prevented.preventDefault();
    window.dispatchEvent(prevented);
    expect(closeChild).not.toHaveBeenCalled();

    // Visible Mantine Popover dropdown removed by another capture listener on the
    // same Escape press still blocks modal close (no capture/bubble race).
    const dropdown = document.createElement("div");
    dropdown.className = "mantine-Popover-dropdown";
    document.body.appendChild(dropdown);
    const removeOnCapture = (): void => {
      dropdown.remove();
    };
    window.addEventListener("keydown", removeOnCapture, true);
    fireEvent.keyDown(window, { key: "Escape" });
    window.removeEventListener("keydown", removeOnCapture, true);
    expect(closeChild).not.toHaveBeenCalled();

    // Hidden keepMounted dropdown (display: none) does NOT block modal Escape
    const hiddenDropdown = document.createElement("div");
    hiddenDropdown.className = "mantine-Popover-dropdown";
    hiddenDropdown.style.display = "none";
    document.body.appendChild(hiddenDropdown);

    // Normal Escape closes child first (not parent!), even when opened in same commit.
    fireEvent.keyDown(window, { key: "Escape" });
    hiddenDropdown.remove();
    expect(closeChild).toHaveBeenCalledTimes(1);
    expect(closeParent).not.toHaveBeenCalled();
  });

  it("captures and restores opener focus on close, unmount, and in React StrictMode", async () => {
    function Harness() {
      const [opened, setOpened] = useState(false);
      return (
        <MantineProvider theme={theme}>
          <button type="button" onClick={() => setOpened(true)}>
            Open dialog
          </button>
          <AppModal opened={opened} onClose={() => setOpened(false)} title="Demo">
            <button type="button" onClick={() => setOpened(false)}>
              Done
            </button>
          </AppModal>
        </MantineProvider>
      );
    }

    render(
      <StrictMode>
        <Harness />
      </StrictMode>,
    );

    const trigger = screen.getByRole("button", { name: "Open dialog" });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    await flushMicrotasks();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await flushMicrotasks();
    expect(document.activeElement).toBe(trigger);
  });

  it("uses fallbackFocus when opener is removed before modal unmounts", async () => {
    const fallback = document.createElement("button");
    fallback.textContent = "Fallback";
    document.body.appendChild(fallback);

    const transient = document.createElement("button");
    transient.textContent = "Transient";
    document.body.appendChild(transient);
    transient.focus();

    const { unmount } = render(
      <MantineProvider theme={theme}>
        <AppModal
          opened
          onClose={() => {}}
          title="Unmounted open"
          fallbackFocus={() => fallback}
        >
          <p>Body</p>
        </AppModal>
      </MantineProvider>,
    );

    transient.remove();
    unmount();
    await flushMicrotasks();
    expect(document.activeElement).toBe(fallback);

    fallback.remove();
  });

  it("wires describedById, omits close button when showCloseButton=false, and wraps footer items", () => {
    const { rerender } = render(
      <MantineProvider theme={theme}>
        <AppModal
          opened
          onClose={() => {}}
          title="Decision"
          describedById="decision-desc"
          showCloseButton={false}
          closeButtonLabel="Close decision"
          footer={<button type="button">Confirm</button>}
        >
          <p id="decision-desc">Choose how to continue.</p>
        </AppModal>
      </MantineProvider>,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-describedby")).toBe("decision-desc");
    expect(screen.queryByRole("button", { name: "Close decision" })).toBeNull();

    // Preserves custom describedById across prop re-renders.
    rerender(
      <MantineProvider theme={theme}>
        <AppModal
          opened
          onClose={() => {}}
          title="Decision"
          describedById="decision-desc"
          closeDisabled
          showCloseButton={false}
          closeButtonLabel="Close decision"
          footer={<button type="button">Confirm</button>}
        >
          <p id="decision-desc">Choose how to continue.</p>
        </AppModal>
      </MantineProvider>,
    );
    expect(screen.getByRole("dialog").getAttribute("aria-describedby")).toBe("decision-desc");

    const footer = document.querySelector("footer") as HTMLElement;
    expect(footer).toBeTruthy();
    expect(footer.style.flexWrap).toBe("wrap");
    expect(footer.style.alignItems).toBe("center");
  });

  it("scopes flex-column modal styles to Modal.Content without leaking onto Modal.inner", () => {
    render(
      <MantineProvider theme={theme}>
        <AppModal opened onClose={() => {}} title="Sizing guard">
          <p>Visible content</p>
        </AppModal>
      </MantineProvider>,
    );

    const inner = document.querySelector(".mantine-Modal-inner") as HTMLElement;
    const content = document.querySelector(".mantine-Modal-content") as HTMLElement;
    expect(inner).toBeTruthy();
    expect(content).toBeTruthy();
    // Modal.inner must remain a horizontal centering container so Modal.Content's
    // `flex: 0 0 var(--modal-size)` sets a definite width for `container-type: inline-size`.
    expect(inner.style.flexDirection).toBe("");
    expect(inner.style.maxHeight).toBe("");
    expect(inner.style.overflow).toBe("");
    expect(content.style.display).toBe("flex");
    expect(content.style.flexDirection).toBe("column");
    expect(content.style.maxHeight).toBe("85vh");
    expect(content.style.overflow).toBe("hidden");
  });
});

describe("react/AboutModal", () => {
  it("handles race-safe per-link errors without letting stale failures overwrite newer successes", async () => {
    let rejectFirst!: (err: Error) => void;
    const onOpenExternal = vi
      .fn<(url: string) => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockResolvedValueOnce(undefined);

    const { rerender } = render(
      <MantineProvider theme={theme}>
        <AboutModal
          opened
          onClose={() => {}}
          appName="DemoApp"
          version="1.2.3"
          description="Short summary."
          repoUrl="https://github.com/example/demo"
          developerUrl="https://example.com/dev"
          copyright="© 2026 Example"
          license="MIT"
          onOpenExternal={onOpenExternal}
          labels={{
            title: "About DemoApp",
            githubLabel: "GitHub",
            developerLabel: "Developer",
            closeLabel: "Close",
            linkError: (detail) => `Could not open link: ${detail}`,
          }}
        />
      </MantineProvider>,
    );

    const githubBtn = screen.getByRole("button", { name: "GitHub" });
    fireEvent.click(githubBtn);
    fireEvent.click(githubBtn);

    await act(async () => {
      await Promise.resolve();
      rejectFirst(new Error("stale failure"));
      await Promise.resolve();
    });

    expect(screen.queryByRole("alert")).toBeNull();

    // Now test a real failure followed by clearing on close.
    onOpenExternal.mockRejectedValueOnce(new Error("blocked"));
    fireEvent.click(screen.getByRole("button", { name: "Developer" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole("alert").textContent).toContain("blocked");

    rerender(
      <MantineProvider theme={theme}>
        <AboutModal
          opened={false}
          onClose={() => {}}
          appName="DemoApp"
          version="1.2.3"
          description="Short summary."
          repoUrl="https://github.com/example/demo"
          onOpenExternal={onOpenExternal}
          labels={{
            title: "About DemoApp",
            githubLabel: "GitHub",
            closeLabel: "Close",
            linkError: (detail) => `Could not open link: ${detail}`,
          }}
        />
      </MantineProvider>,
    );
  });

  it("omits optional developer button and copyright line when not provided", () => {
    render(
      <MantineProvider theme={theme}>
        <AboutModal
          opened
          onClose={() => {}}
          appName="NeutralApp"
          version="0.1.0"
          description="Neutral description."
          repoUrl="https://github.com/example/neutral"
          onOpenExternal={() => {}}
          labels={{
            title: "About NeutralApp",
            githubLabel: "GitHub",
            closeLabel: "Close",
            linkError: (detail) => detail,
          }}
        />
      </MantineProvider>,
    );

    expect(screen.getByRole("button", { name: "GitHub" })).toBeTruthy();
    expect(screen.queryByText(/Yoshinao/)).toBeNull();
    // Default inline SVG icon rendered without lucide-react
    expect(screen.getByRole("button", { name: "GitHub" }).querySelector("svg")).toBeTruthy();
  });

  it("passes link target (repo/profile) to linkError and supports localized copyrightLine", async () => {
    const onOpenExternal = vi
      .fn<(url: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("repo blocked"))
      .mockRejectedValueOnce(new Error("x blocked"));
    const linkError = vi.fn(
      (detail: string, target: "repo" | "profile") =>
        target === "repo" ? `Repo failed: ${detail}` : `Profile failed: ${detail}`,
    );

    render(
      <MantineProvider theme={theme}>
        <AboutModal
          opened
          onClose={() => {}}
          appName="LocalizedApp"
          version="2.0.0"
          description="Localized description."
          repoUrl="https://github.com/example/localized"
          developerUrl="https://x.com/example"
          copyright="© 2026 English"
          license="MIT"
          copyrightLine="© 2026 開発者・MITライセンス"
          onOpenExternal={onOpenExternal}
          labels={{
            title: "About LocalizedApp",
            githubLabel: "GitHub",
            developerLabel: "X",
            closeLabel: "Close",
            linkError,
          }}
        />
      </MantineProvider>,
    );

    expect(screen.getByText("© 2026 開発者・MITライセンス")).toBeTruthy();
    expect(screen.queryByText(/English/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "GitHub" }));
    fireEvent.click(screen.getByRole("button", { name: "X" }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(linkError).toHaveBeenNthCalledWith(1, "repo blocked", "repo");
    expect(linkError).toHaveBeenNthCalledWith(2, "x blocked", "profile");
    const alerts = screen.getAllByRole("alert");
    expect(alerts.map((a) => a.textContent)).toEqual([
      "Repo failed: repo blocked",
      "Profile failed: x blocked",
    ]);
  });

  it("defaults githubLabel to GitHub and developerLabel to X when omitted", () => {
    const onOpenExternal = vi.fn();
    const { rerender } = render(
      <MantineProvider theme={theme}>
        <AboutModal
          opened
          onClose={() => {}}
          appName="DemoApp"
          version="1.0.0"
          description="Summary."
          repoUrl="https://github.com/example/demo"
          developerUrl="https://x.com/example"
          onOpenExternal={onOpenExternal}
          labels={{
            title: "About DemoApp",
            closeLabel: "Close",
          }}
        />
      </MantineProvider>,
    );

    const githubBtn = screen.getByRole("button", { name: "GitHub" });
    const xBtn = screen.getByRole("button", { name: "X" });
    expect(githubBtn.parentElement).toBe(xBtn.parentElement);
    const rowButtons = Array.from(githubBtn.parentElement!.querySelectorAll("button"));
    expect(rowButtons.map((btn) => btn.textContent)).toEqual(["GitHub", "X"]);

    fireEvent.click(githubBtn);
    fireEvent.click(xBtn);
    expect(onOpenExternal).toHaveBeenNthCalledWith(1, "https://github.com/example/demo");
    expect(onOpenExternal).toHaveBeenNthCalledWith(2, "https://x.com/example");

    rerender(
      <MantineProvider theme={theme}>
        <AboutModal
          opened
          onClose={() => {}}
          appName="DemoApp"
          version="1.0.0"
          description="Summary."
          repoUrl="https://github.com/example/demo"
          onOpenExternal={onOpenExternal}
          labels={{
            title: "About DemoApp",
            closeLabel: "Close",
          }}
        />
      </MantineProvider>,
    );
    expect(screen.getByRole("button", { name: "GitHub" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "X" })).toBeNull();
  });

  it("renders email on a second row as a copy-icon button with transient Copied status and error handling", async () => {
    const origClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    vi.useFakeTimers();

    try {
      let rejectFirst!: (err: Error) => void;
      const onCopyEmail = vi
        .fn<(email: string) => Promise<void>>()
        .mockResolvedValueOnce(undefined)
        .mockImplementationOnce(
          () =>
            new Promise<void>((_resolve, reject) => {
              rejectFirst = reject;
            }),
        )
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error("Clipboard denied"))
        .mockResolvedValueOnce(undefined);

      const { rerender, unmount } = render(
        <MantineProvider theme={theme}>
          <AboutModal
            opened
            onClose={() => {}}
            appName="DemoApp"
            version="1.0.0"
            description="Summary."
            repoUrl="https://github.com/example/demo"
            developerUrl="https://x.com/example"
            email="  contact@example.com  "
            onCopyEmail={onCopyEmail}
            onOpenExternal={() => {}}
            labels={{
              title: "About DemoApp",
              closeLabel: "Close",
              emailCopiedLabel: "Copied!",
              copyError: (detail) => `Copy failed: ${detail}`,
            }}
          />
        </MantineProvider>,
      );

      const githubBtn = screen.getByRole("button", { name: "GitHub" });
      const xBtn = screen.getByRole("button", { name: "X" });
      const emailBtn = screen.getByRole("button", { name: "contact@example.com" });
      expect(githubBtn.parentElement).toBe(xBtn.parentElement);
      expect(emailBtn.parentElement).not.toBe(githubBtn.parentElement);
      expect(screen.getByRole("status").textContent).toBe("");

      fireEvent.click(emailBtn);
      await flushMicrotasks();
      expect(onCopyEmail).toHaveBeenCalledWith("contact@example.com");
      expect(screen.getByRole("status").textContent).toBe("Copied!");
      expect(screen.getByRole("button", { name: "contact@example.com" })).toBeTruthy();

      await act(async () => {
        vi.advanceTimersByTime(2000);
      });
      expect(screen.getByRole("status").textContent).toBe("");

      // Stale rejection after a newer copy succeeds does not overwrite status or raise an error.
      fireEvent.click(emailBtn);
      fireEvent.click(emailBtn);
      await act(async () => {
        await Promise.resolve();
        rejectFirst(new Error("stale copy failure"));
        await Promise.resolve();
      });
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByRole("status").textContent).toBe("Copied!");

      // Genuine failure clears Copied status and shows inline error; recovery clears it.
      fireEvent.click(emailBtn);
      await flushMicrotasks();
      expect(screen.getByRole("status").textContent).toBe("");
      expect(screen.getByRole("alert").textContent).toContain("Copy failed: Clipboard denied");

      fireEvent.click(emailBtn);
      await flushMicrotasks();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByRole("status").textContent).toBe("Copied!");

      // Unmount cleans up any active reset timer.
      const timersBeforeUnmount = vi.getTimerCount();
      expect(timersBeforeUnmount).toBeGreaterThan(0);
      unmount();
      expect(vi.getTimerCount()).toBeLessThan(timersBeforeUnmount);

      // Default navigator.clipboard path works without onCopyEmail and omits whitespace-only emails.
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText },
      });

      const rendered2 = render(
        <MantineProvider theme={theme}>
          <AboutModal
            opened
            onClose={() => {}}
            appName="DemoApp"
            version="1.0.0"
            description="Summary."
            repoUrl="https://github.com/example/demo"
            email="contact@example.com"
            onOpenExternal={() => {}}
            labels={{
              title: "About DemoApp",
              closeLabel: "Close",
            }}
          />
        </MantineProvider>,
      );
      fireEvent.click(screen.getByRole("button", { name: "contact@example.com" }));
      await flushMicrotasks();
      expect(writeText).toHaveBeenCalledWith("contact@example.com");
      expect(screen.getByRole("status").textContent).toBe("Copied");

      rendered2.rerender(
        <MantineProvider theme={theme}>
          <AboutModal
            opened
            onClose={() => {}}
            appName="DemoApp"
            version="1.0.0"
            description="Summary."
            repoUrl="https://github.com/example/demo"
            email="   "
            onOpenExternal={() => {}}
            labels={{
              title: "About DemoApp",
              closeLabel: "Close",
            }}
          />
        </MantineProvider>,
      );
      expect(screen.queryByRole("button", { name: "contact@example.com" })).toBeNull();
      void rerender;
    } finally {
      vi.useRealTimers();
      if (origClipboard) {
        Object.defineProperty(navigator, "clipboard", origClipboard);
      } else {
        Reflect.deleteProperty(navigator, "clipboard");
      }
    }
  });
});

describe("react/ime", () => {
  it("detects isComposing & keyCode 229 and stops Escape during WebKit IME window", () => {
    expect(isComposingEvent(new KeyboardEvent("keydown", { isComposing: true }))).toBe(true);
    const legacy = new KeyboardEvent("keydown", { key: "Process" });
    Object.defineProperty(legacy, "keyCode", { value: 229 });
    expect(isComposingEvent(legacy)).toBe(true);

    const frames: FrameRequestCallback[] = [];
    const origRaf = globalThis.requestAnimationFrame;
    const origCancel = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = (cb) => {
      frames.push(cb);
      return frames.length;
    };
    globalThis.cancelAnimationFrame = () => {};

    try {
      const target = new EventTarget();
      const unsub1 = installWebkitImeEscapeGuard(target);
      const unsub2 = installWebkitImeEscapeGuard(target);

      const seenEscapes: string[] = [];
      target.addEventListener("keydown", (e) => {
        seenEscapes.push((e as KeyboardEvent).key);
      });

      target.dispatchEvent(new Event("compositionstart"));
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(seenEscapes).toHaveLength(0);

      // Post-compositionend trailing Escape before rAF is still stopped.
      target.dispatchEvent(new Event("compositionend"));
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(seenEscapes).toHaveLength(0);

      // After rAF completes, Escape propagates normally.
      frames.forEach((cb) => cb(0));
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(seenEscapes).toEqual(["Escape"]);

      // Guard stays active until all refcounted callers unsubscribe.
      unsub1();
      target.dispatchEvent(new Event("compositionstart"));
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(seenEscapes).toEqual(["Escape"]);

      unsub2();
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(seenEscapes).toEqual(["Escape", "Escape"]);
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancel;
    }
  });

  it("tracks composition state via useComposing hook", () => {
    let refValue = false;
    function InputHarness() {
      const { composingRef, handlers } = useComposing();
      return (
        <input
          aria-label="ime-input"
          {...handlers}
          onKeyDown={() => {
            refValue = Boolean(composingRef.current);
          }}
        />
      );
    }

    render(<InputHarness />);
    const input = screen.getByLabelText("ime-input");
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(refValue).toBe(true);
  });
});

describe("react/externalDrop", () => {
  it("denies file drops everywhere, allows non-file drops in editable inputs, and cleans up", () => {
    const input = document.createElement("input");
    input.type = "text";
    document.body.appendChild(input);

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    document.body.appendChild(checkbox);

    const makeDragEvent = (target: EventTarget, types: string[]) => {
      const event = new Event("dragover", { cancelable: true }) as DragEvent;
      Object.defineProperty(event, "target", { value: target });
      Object.defineProperty(event, "dataTransfer", {
        value: { types, items: [], dropEffect: "copy" },
      });
      return event;
    };

    // File drop on text input -> prevented
    const fileOnInput = makeDragEvent(input, ["Files"]);
    denyUnhandledExternalDrop(fileOnInput);
    expect(fileOnInput.defaultPrevented).toBe(true);
    expect(fileOnInput.dataTransfer?.dropEffect).toBe("none");

    // Plain text drop on text input -> allowed
    const textOnInput = makeDragEvent(input, ["text/plain"]);
    denyUnhandledExternalDrop(textOnInput);
    expect(textOnInput.defaultPrevented).toBe(false);

    // Plain text drop on checkbox -> prevented
    const textOnCheckbox = makeDragEvent(checkbox, ["text/plain"]);
    denyUnhandledExternalDrop(textOnCheckbox);
    expect(textOnCheckbox.defaultPrevented).toBe(true);

    const target = new EventTarget();
    const unsub = installExternalDropGuard(target);
    const ev = new Event("drop", { cancelable: true });
    target.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    unsub();
    const evAfter = new Event("drop", { cancelable: true });
    target.dispatchEvent(evAfter);
    expect(evAfter.defaultPrevented).toBe(false);

    input.remove();
    checkbox.remove();
  });
});
