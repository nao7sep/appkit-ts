// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

describe("react/AppModal", () => {
  it("closes only the topmost modal on Escape, ignores repeated Escape, and respects closeDisabled", () => {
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

  it("blocks Escape repeat and IME Escape even when mounted closed then opened", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <MantineProvider theme={theme}>
        <AppModal opened={false} onClose={onClose} title="Deferred">
          <p>Body</p>
        </AppModal>
      </MantineProvider>,
    );

    rerender(
      <MantineProvider theme={theme}>
        <AppModal opened onClose={onClose} title="Deferred">
          <p>Body</p>
        </AppModal>
      </MantineProvider>,
    );

    fireEvent.keyDown(window, { key: "Escape", repeat: true });
    const imeEvent = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    Object.defineProperty(imeEvent, "keyCode", { value: 229 });
    window.dispatchEvent(imeEvent);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes the most recently opened equal-zIndex sibling modal first regardless of JSX order", () => {
    const closeEarlierInJsx = vi.fn();
    const closeLaterInJsx = vi.fn();

    const { rerender } = render(
      <MantineProvider theme={theme}>
        <AppModal opened={false} onClose={closeEarlierInJsx} title="Earlier JSX">
          <p>A</p>
        </AppModal>
        <AppModal opened onClose={closeLaterInJsx} title="Later JSX">
          <p>B</p>
        </AppModal>
      </MantineProvider>,
    );

    // Now open the earlier-in-JSX modal second: it must win Escape over the first-opened sibling.
    rerender(
      <MantineProvider theme={theme}>
        <AppModal opened onClose={closeEarlierInJsx} title="Earlier JSX">
          <p>A</p>
        </AppModal>
        <AppModal opened onClose={closeLaterInJsx} title="Later JSX">
          <p>B</p>
        </AppModal>
      </MantineProvider>,
    );

    fireEvent.keyDown(window, { key: "Escape" });
    expect(closeEarlierInJsx).toHaveBeenCalledTimes(1);
    expect(closeLaterInJsx).not.toHaveBeenCalled();
  });

  it("restores opener focus on close in React StrictMode and uses fallbackFocus on controlled close and unmount", async () => {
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
    fireEvent.click(trigger);
    await waitFor(() => {
      expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
    });

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });

    // Controlled close (opened: true -> false) with a detached opener falls back to fallbackFocus.
    const fallback = document.createElement("button");
    fallback.textContent = "Fallback";
    document.body.appendChild(fallback);
    const transient = document.createElement("button");
    transient.textContent = "Transient";
    document.body.appendChild(transient);
    transient.focus();

    const controlled = render(
      <MantineProvider theme={theme}>
        <AppModal opened onClose={() => {}} title="Controlled" fallbackFocus={() => fallback}>
          <p>Body</p>
        </AppModal>
      </MantineProvider>,
    );

    transient.remove();
    controlled.rerender(
      <MantineProvider theme={theme}>
        <AppModal opened={false} onClose={() => {}} title="Controlled" fallbackFocus={() => fallback}>
          <p>Body</p>
        </AppModal>
      </MantineProvider>,
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(fallback);
    });

    // Unmounting while open with a detached opener also falls back to fallbackFocus.
    const transient2 = document.createElement("button");
    transient2.textContent = "Transient 2";
    document.body.appendChild(transient2);
    transient2.focus();

    const { unmount } = render(
      <MantineProvider theme={theme}>
        <AppModal opened onClose={() => {}} title="Unmounted" fallbackFocus={() => fallback}>
          <p>Body</p>
        </AppModal>
      </MantineProvider>,
    );

    transient2.remove();
    unmount();
    await waitFor(() => {
      expect(document.activeElement).toBe(fallback);
    });
    fallback.remove();
  });

  it("wires describedById across re-renders and omits close button when showCloseButton=false", () => {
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

    expect(screen.getByRole("dialog").getAttribute("aria-describedby")).toBe("decision-desc");
    expect(screen.queryByRole("button", { name: "Close decision" })).toBeNull();
    expect(document.querySelector("footer")).toBeTruthy();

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
  });

  it("emits valid CSS --modal-size with 85dvh desktop bounds, ignores backdrop clicks, and supports fullScreen", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <MantineProvider theme={theme}>
        <AppModal opened onClose={onClose} title="Sized" widthCap={600}>
          <p>Body</p>
        </AppModal>
      </MantineProvider>,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog.style.maxHeight).toBe("85dvh");
    const modalRoot = dialog.closest(".mantine-Modal-root") as HTMLElement | null;
    expect(modalRoot).toBeTruthy();
    // Regression guard: Mantine's rem() must never corrupt --modal-size into invalid length * length CSS.
    expect(modalRoot!.style.getPropertyValue("--modal-size")).toBe("min(85vw, 600px)");

    const overlay = document.querySelector(".mantine-Modal-overlay");
    expect(overlay).toBeTruthy();
    fireEvent.click(overlay!);
    expect(onClose).not.toHaveBeenCalled();

    rerender(
      <MantineProvider theme={theme}>
        <AppModal opened onClose={onClose} title="Sized" fullScreen>
          <p>Body</p>
        </AppModal>
      </MantineProvider>,
    );
    expect(screen.getByRole("dialog").style.maxHeight).toBe("100dvh");
    expect(screen.getByRole("dialog").style.height).toBe("100dvh");
  });
});

describe("react/AboutModal", () => {
  it("opens external links, reports failures with target, supports copyrightLine and copyright+license, and resets on close", async () => {
    const onOpenExternal = vi
      .fn<(url: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("repo blocked"))
      .mockRejectedValueOnce(new Error("x blocked"));
    const linkError = vi.fn(
      (detail: string, target: "repo" | "profile") =>
        target === "repo" ? `Repo failed: ${detail}` : `Profile failed: ${detail}`,
    );

    const { rerender } = render(
      <MantineProvider theme={theme}>
        <AboutModal
          opened
          onClose={() => {}}
          appName="DemoApp"
          version="2.0.0"
          description="Localized description."
          repoUrl="https://github.com/example/demo"
          developerUrl="https://x.com/example"
          copyright="© 2026 English"
          license="MIT"
          copyrightLine="© 2026 開発者・MITライセンス"
          onOpenExternal={onOpenExternal}
          labels={{
            title: "About DemoApp",
            closeLabel: "Close",
            linkError,
          }}
        />
      </MantineProvider>,
    );

    expect(screen.getByText("© 2026 開発者・MITライセンス")).toBeTruthy();
    expect(screen.getByRole("button", { name: "GitHub" }).querySelector("svg")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "GitHub" }));
    fireEvent.click(screen.getByRole("button", { name: "X" }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(linkError).toHaveBeenNthCalledWith(1, "repo blocked", "repo");
    expect(linkError).toHaveBeenNthCalledWith(2, "x blocked", "profile");
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual([
      "Repo failed: repo blocked",
      "Profile failed: x blocked",
    ]);

    // Closing clears failures; omitting developerUrl and copyrightLine falls back cleanly.
    rerender(
      <MantineProvider theme={theme}>
        <AboutModal
          opened={false}
          onClose={() => {}}
          appName="DemoApp"
          version="2.0.0"
          description="Localized description."
          repoUrl="https://github.com/example/demo"
          copyright="© 2026 Example"
          license="MIT"
          onOpenExternal={onOpenExternal}
          labels={{ title: "About DemoApp", closeLabel: "Close" }}
        />
      </MantineProvider>,
    );
    rerender(
      <MantineProvider theme={theme}>
        <AboutModal
          opened
          onClose={() => {}}
          appName="DemoApp"
          version="2.0.0"
          description="Localized description."
          repoUrl="https://github.com/example/demo"
          copyright="© 2026 Example"
          license="MIT"
          onOpenExternal={onOpenExternal}
          labels={{ title: "About DemoApp", closeLabel: "Close" }}
        />
      </MantineProvider>,
    );

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "X" })).toBeNull();
    expect(screen.getByText("© 2026 Example · MIT")).toBeTruthy();
  });

  it("ignores stale link rejections when superseded by a newer click or modal close", async () => {
    const deferred = () => {
      let resolve!: () => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };

    const calls = [deferred(), deferred(), deferred(), deferred(), deferred()];
    let callIndex = 0;
    const onOpenExternal = vi.fn(() => calls[callIndex++]!.promise);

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
          labels={{ title: "About DemoApp", closeLabel: "Close" }}
        />
      </MantineProvider>,
    );

    const repoButton = screen.getByRole("button", { name: "GitHub" });
    const devButton = screen.getByRole("button", { name: "X" });

    // Older repo click rejecting after a newer repo click succeeds is ignored.
    fireEvent.click(repoButton); // calls[0]
    fireEvent.click(repoButton); // calls[1]
    calls[1]!.resolve();
    await act(async () => {
      await Promise.resolve();
    });
    calls[0]!.reject(new Error("stale repo error"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole("alert")).toBeNull();

    // Older repo click rejecting after a newer repo click fails does not overwrite the newer error.
    fireEvent.click(repoButton); // calls[2]
    fireEvent.click(repoButton); // calls[3]
    calls[3]!.reject(new Error("fresh repo error"));
    await act(async () => {
      await Promise.resolve();
    });
    calls[2]!.reject(new Error("outdated repo error"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual(["fresh repo error"]);

    // Closing invalidates pending link requests while keeping other links independent until close.
    fireEvent.click(devButton); // calls[4]
    rerender(
      <MantineProvider theme={theme}>
        <AboutModal
          opened={false}
          onClose={() => {}}
          appName="DemoApp"
          version="1.0.0"
          description="Summary."
          repoUrl="https://github.com/example/demo"
          developerUrl="https://x.com/example"
          onOpenExternal={onOpenExternal}
          labels={{ title: "About DemoApp", closeLabel: "Close" }}
        />
      </MantineProvider>,
    );
    rerender(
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
          labels={{ title: "About DemoApp", closeLabel: "Close" }}
        />
      </MantineProvider>,
    );
    calls[4]!.reject(new Error("closed dev error"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("copies email via onCopyEmail or navigator.clipboard and shows Copied status or inline error", async () => {
    const origClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    try {
      const { rerender } = render(
        <MantineProvider theme={theme}>
          <AboutModal
            opened
            onClose={() => {}}
            appName="DemoApp"
            version="1.0.0"
            description="Summary."
            repoUrl="https://github.com/example/demo"
            email="  contact@example.com  "
            onOpenExternal={() => {}}
            labels={{
              title: "About DemoApp",
              closeLabel: "Close",
              copyError: (detail) => `Copy failed: ${detail}`,
            }}
          />
        </MantineProvider>,
      );

      fireEvent.click(screen.getByRole("button", { name: "contact@example.com" }));
      await act(async () => {
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledWith("contact@example.com");
      expect(screen.getByRole("status").textContent).toBe("Copied");

      // Changing email while open resets the transient Copied indicator.
      rerender(
        <MantineProvider theme={theme}>
          <AboutModal
            opened
            onClose={() => {}}
            appName="DemoApp"
            version="1.0.0"
            description="Summary."
            repoUrl="https://github.com/example/demo"
            email="other@example.com"
            onOpenExternal={() => {}}
            labels={{
              title: "About DemoApp",
              closeLabel: "Close",
              copyError: (detail) => `Copy failed: ${detail}`,
            }}
          />
        </MantineProvider>,
      );
      expect(screen.getByRole("status").textContent).toBe("");

      // Custom onCopyEmail failure surfaces inline alert and clears status.
      const failingCopy = vi.fn().mockRejectedValue(new Error("Clipboard denied"));
      rerender(
        <MantineProvider theme={theme}>
          <AboutModal
            opened
            onClose={() => {}}
            appName="DemoApp"
            version="1.0.0"
            description="Summary."
            repoUrl="https://github.com/example/demo"
            email="contact@example.com"
            onCopyEmail={failingCopy}
            onOpenExternal={() => {}}
            labels={{
              title: "About DemoApp",
              closeLabel: "Close",
              copyError: (detail) => `Copy failed: ${detail}`,
            }}
          />
        </MantineProvider>,
      );

      fireEvent.click(screen.getByRole("button", { name: "contact@example.com" }));
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.getByRole("status").textContent).toBe("");
      expect(screen.getByRole("alert").textContent).toContain("Copy failed: Clipboard denied");

      // Late-settling copy rejection or resolution after close/reopen is ignored.
      const deferred = () => {
        let resolve!: () => void;
        let reject!: (reason?: unknown) => void;
        const promise = new Promise<void>((res, rej) => {
          resolve = res;
          reject = rej;
        });
        return { promise, resolve, reject };
      };
      const staleErr = deferred();
      const staleOk = deferred();
      const pendingCopy = vi
        .fn<() => Promise<void>>()
        .mockReturnValueOnce(staleErr.promise)
        .mockReturnValueOnce(staleOk.promise);
      const renderCopyModal = (opened: boolean) => (
        <MantineProvider theme={theme}>
          <AboutModal
            opened={opened}
            onClose={() => {}}
            appName="DemoApp"
            version="1.0.0"
            description="Summary."
            repoUrl="https://github.com/example/demo"
            email="contact@example.com"
            onCopyEmail={pendingCopy}
            onOpenExternal={() => {}}
            labels={{
              title: "About DemoApp",
              closeLabel: "Close",
              copyError: (detail) => `Copy failed: ${detail}`,
            }}
          />
        </MantineProvider>
      );
      rerender(renderCopyModal(false));
      rerender(renderCopyModal(true));
      fireEvent.click(screen.getByRole("button", { name: "contact@example.com" }));
      rerender(renderCopyModal(false));
      rerender(renderCopyModal(true));
      staleErr.reject(new Error("late copy error"));
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByRole("status").textContent).toBe("");

      fireEvent.click(screen.getByRole("button", { name: "contact@example.com" }));
      rerender(renderCopyModal(false));
      rerender(renderCopyModal(true));
      staleOk.resolve();
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.getByRole("status").textContent).toBe("");
    } finally {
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
      const unsub = installWebkitImeEscapeGuard(target);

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

      unsub();
      target.dispatchEvent(new Event("compositionstart"));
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

    const fileOnInput = makeDragEvent(input, ["Files"]);
    denyUnhandledExternalDrop(fileOnInput);
    expect(fileOnInput.defaultPrevented).toBe(true);
    expect(fileOnInput.dataTransfer?.dropEffect).toBe("none");

    const textOnInput = makeDragEvent(input, ["text/plain"]);
    denyUnhandledExternalDrop(textOnInput);
    expect(textOnInput.defaultPrevented).toBe(false);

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
