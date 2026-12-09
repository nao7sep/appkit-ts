// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createTranslator, type Catalogues } from "../../src/i18n/index.js";
import {
  AboutModal,
  OperationResult,
  RootErrorBoundary,
  ShortPath,
  WholeNumberInput,
  createAppCssVariablesResolver,
  createAppMantineTheme,
  parseWholeNumber,
  renderRichParts,
  rich,
  splitPath,
} from "../../src/react/index.js";
import { installJsdomPolyfills } from "./setup-dom.js";

beforeAll(() => {
  installJsdomPolyfills();
});

afterEach(() => {
  cleanup();
});

const theme = createAppMantineTheme();
const cssVariablesResolver = createAppCssVariablesResolver();

function wrapMantine(node: React.ReactNode) {
  return (
    <MantineProvider theme={theme} cssVariablesResolver={cssVariablesResolver}>
      {node}
    </MantineProvider>
  );
}

describe("react/mantineTheme", () => {
  it("builds theme baseline and WCAG CSS variables resolver", () => {
    const custom = createAppMantineTheme({ primaryColor: "teal" });
    expect(custom.respectReducedMotion).toBe(true);
    expect(custom.primaryColor).toBe("teal");
    expect(custom.components?.Badge).toBeDefined();
    expect(custom.components?.Menu).toBeDefined();
    expect(custom.components?.Modal).toBeDefined();

    const resolver = createAppCssVariablesResolver({
      light: { "--custom-token": "#123456" },
    });
    const fakeTheme = {
      colors: {
        gray: Array(10).fill("#777"),
        red: Array(10).fill("#d00"),
        teal: Array(10).fill("#088"),
      },
    } as never;
    const resolved = resolver(fakeTheme);
    expect(resolved.light["--mantine-color-dimmed"]).toBe("#777");
    expect(resolved.light["--custom-token"]).toBe("#123456");
    expect(resolved.dark["--mantine-color-error"]).toBe("#d00");
  });
});

describe("react/OperationResult", () => {
  it("maps error to role=alert, others to role=status, and supports dismiss", () => {
    const onDismiss = vi.fn();
    render(
      wrapMantine(
        <>
          <OperationResult severity="error" onDismiss={onDismiss} dismissLabel="Close notice">
            Failed to save
          </OperationResult>
          <OperationResult severity="info">Queued</OperationResult>
          <OperationResult severity="warning" announce={false}>
            Silent warning
          </OperationResult>
        </>,
      ),
    );

    const alert = screen.getByRole("alert");
    expect(alert.getAttribute("aria-atomic")).toBe("true");
    expect(alert.textContent).toContain("Failed to save");

    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-atomic")).toBe("true");
    expect(status.textContent).toContain("Queued");

    expect(screen.getByText("Silent warning").closest("[role]")?.getAttribute("role")).toBe(
      "none",
    );

    fireEvent.click(screen.getByRole("button", { name: "Close notice" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe("react/RootErrorBoundary", () => {
  it("catches render errors, masks secrets in detail, handles throwing onError, and reloads", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const onReload = vi.fn();
    const onError = vi.fn(() => {
      throw new Error("reporting failed");
    });

    function Boom(): never {
      throw new Error("Crash with Bearer secret_token_12345");
    }

    render(
      <RootErrorBoundary onError={onError} onReload={onReload}>
        <Boom />
      </RootErrorBoundary>,
    );

    expect(onError).toHaveBeenCalledTimes(1);
    const alert = screen.getByRole("alert");
    expect(alert.style.overflowY).toBe("auto");
    expect(alert.textContent).toContain("[REDACTED]");
    expect(alert.textContent).not.toContain("secret_token_12345");

    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(onReload).toHaveBeenCalledTimes(1);

    // Dynamic labels callback resolves at crash time (e.g. after language switch)
    cleanup();
    let currentLang = "en";
    currentLang = "ja";
    render(
      <RootErrorBoundary
        labels={() => ({
          heading: currentLang === "ja" ? "エラーが発生しました" : "Error",
          reloadLabel: currentLang === "ja" ? "再読み込み" : "Reload",
        })}
      >
        <Boom />
      </RootErrorBoundary>,
    );
    expect(screen.getByRole("heading").textContent).toBe("エラーが発生しました");
    expect(screen.getByRole("button", { name: "再読み込み" })).toBeTruthy();

    consoleError.mockRestore();
  });
});

describe("react/ShortPath", () => {
  it("splits POSIX and Windows paths preserving final segment and full accessible text", () => {
    expect(splitPath("/Users/nao7sep/code/appkit-ts/README.md")).toEqual({
      head: "/Users/nao7sep/code/appkit-ts/",
      tail: "README.md",
    });
    expect(splitPath("C:\\Users\\demo\\file.txt")).toEqual({
      head: "C:\\Users\\demo\\",
      tail: "file.txt",
    });
    expect(splitPath("/Users/demo/folder/")).toEqual({
      head: "/Users/demo/",
      tail: "folder/",
    });
    expect(splitPath("README.md")).toEqual({ head: "", tail: "README.md" });
    expect(splitPath("/")).toEqual({ head: "", tail: "/" });

    render(<ShortPath path="/a/b/c/file.txt" />);
    const el = screen.getByTitle("/a/b/c/file.txt");
    expect(el.textContent).toBe("/a/b/c/file.txt");
  });
});

describe("react/WholeNumberInput", () => {
  it("parses ASCII and NFKC full-width digits without mutating invalid drafts", () => {
    expect(parseWholeNumber(" 42 ", { min: 1, max: 100 })).toBe(42);
    expect(parseWholeNumber("１２３", { min: 1, max: 200 })).toBe(123);
    expect(parseWholeNumber("12.5", { min: 1, max: 100 })).toBeNull();
    expect(parseWholeNumber("0", { min: 1, max: 100 })).toBeNull();
    expect(parseWholeNumber("101", { min: 1, max: 100 })).toBeNull();

    const onChange = vi.fn();
    const { rerender } = render(
      wrapMantine(
        <WholeNumberInput
          label="Port"
          value="abc"
          error={true}
          aria-describedby="port-hint"
          issueId="port-issue"
          onValueChange={onChange}
        />,
      ),
    );

    const input = screen.getByLabelText("Port") as HTMLInputElement;
    expect(input.type).toBe("text");
    expect(input.inputMode).toBe("numeric");
    expect(input.value).toBe("abc");
    expect(input.getAttribute("aria-describedby")).toBe("port-hint port-issue");

    fireEvent.change(input, { target: { value: "８０８０" } });
    expect(onChange).toHaveBeenCalledWith("８０８０");

    rerender(
      wrapMantine(
        <WholeNumberInput
          label="Port"
          description="TCP port number"
          value="8080"
          error={false}
          aria-describedby="port-hint"
          issueId="port-issue"
          onValueChange={onChange}
        />,
      ),
    );
    const describedAfter = input.getAttribute("aria-describedby") ?? "";
    expect(describedAfter).toContain("port-hint");
    expect(describedAfter).not.toContain("port-issue");
    // Preserves Mantine's own generated description ID alongside consumer aria-describedby
    expect(describedAfter.split(/\s+/).length).toBeGreaterThanOrEqual(2);
  });
});

describe("react/rich", () => {
  it("renders placeholders, preserves missing placeholder literals, and optionally converts newlines", () => {
    const catalogues = {
      en: { msg: "Line 1 {bold}\nLine 2 {missing}" },
      de: {},
      es: {},
      fr: {},
      it: {},
      "pt-BR": {},
      ru: {},
      ja: {},
      ko: {},
      "zh-Hans": {},
    } as const satisfies Catalogues;
    const translator = createTranslator({ catalogues, language: "en" });

    const { container } = render(
      <div>
        {rich(
          translator,
          "msg",
          { bold: <strong>hello</strong> },
          { preserveLineBreaks: true },
        )}
      </div>,
    );

    expect(container.querySelector("strong")?.textContent).toBe("hello");
    expect(container.querySelectorAll("br")).toHaveLength(1);
    expect(container.textContent).toContain("{missing}");
    expect(renderRichParts(["a", "x", "b"], { x: "!" })).toHaveLength(3);
  });
});

describe("react/AboutModal closeButtonLabel", () => {
  it("falls back to closeLabel by default and supports a distinct header closeButtonLabel", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      wrapMantine(
        <AboutModal
          opened
          onClose={onClose}
          appName="DemoApp"
          version="1.0.0"
          description="Demo description."
          repoUrl="https://github.com/example/demo"
          onOpenExternal={() => {}}
          labels={{
            title: "About DemoApp",
            githubLabel: "GitHub",
            closeLabel: "Close",
          }}
        />,
      ),
    );

    const defaultCloseButtons = screen.getAllByRole("button", { name: "Close" });
    expect(defaultCloseButtons).toHaveLength(2);
    expect(defaultCloseButtons[0]!.getAttribute("aria-label")).toBe("Close");
    expect(defaultCloseButtons[1]!.textContent).toBe("Close");

    rerender(
      wrapMantine(
        <AboutModal
          opened
          onClose={onClose}
          appName="DemoApp"
          version="1.0.0"
          description="Demo description."
          repoUrl="https://github.com/example/demo"
          onOpenExternal={() => {}}
          labels={{
            title: "About DemoApp",
            githubLabel: "GitHub",
            closeLabel: "Close",
            closeButtonLabel: "Close modal",
          }}
        />,
      ),
    );

    const headerClose = screen.getByRole("button", { name: "Close modal" });
    const footerClose = screen.getByRole("button", { name: "Close" });
    expect(headerClose.getAttribute("aria-label")).toBe("Close modal");
    expect(footerClose.textContent).toBe("Close");

    fireEvent.click(headerClose);
    fireEvent.click(footerClose);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
