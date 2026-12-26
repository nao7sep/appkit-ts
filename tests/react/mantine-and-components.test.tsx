// @vitest-environment jsdom
import { DEFAULT_THEME, DirectionProvider, MantineProvider, defaultCssVariablesResolver } from "@mantine/core";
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
  function contrastRatio(a: string, b: string): number {
    const lum = (hex: string): number => {
      const clean = hex.replace("#", "");
      const [r, g, bl] = [0, 2, 4].map((i) => {
        const c = parseInt(clean.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
    };
    const la = lum(a);
    const lb = lum(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  it("builds high-contrast dark scale and WCAG AA CSS variables resolver", () => {
    const custom = createAppMantineTheme({ primaryColor: "teal" });
    expect(custom.respectReducedMotion).toBe(true);
    expect(custom.primaryColor).toBe("teal");
    expect(contrastRatio(custom.colors!.dark![0]!, custom.colors!.dark![7]!)).toBeGreaterThan(15);

    const resolver = createAppCssVariablesResolver({
      light: { "--custom-token": "#123456" },
    });
    const fakeTheme = {
      colors: {
        gray: [
          "#f8f9fa", "#f1f3f5", "#e9ecef", "#dee2e6", "#ced4da",
          "#adb5bd", "#868e96", "#495057", "#343a40", "#212529",
        ],
      },
    } as never;
    const resolved = resolver(fakeTheme);
    expect(resolved.light["--mantine-color-dimmed"]).toBe("#495057");
    expect(resolved.light["--custom-token"]).toBe("#123456");

    const baseResolved = defaultCssVariablesResolver(DEFAULT_THEME);
    const resolvedLight = resolved.light as Readonly<Record<string, string | undefined>>;
    const resolvedVariables = resolved.variables as Readonly<Record<string, string | undefined>>;
    const baseLight = baseResolved.light as Readonly<Record<string, string | undefined>>;
    const baseVariables = baseResolved.variables as Readonly<Record<string, string | undefined>>;
    const resolveVarHex = (value: string): string => {
      let current = value;
      for (let depth = 0; depth < 4; depth += 1) {
        const match = /^var\((--[^)]+)\)$/.exec(current);
        if (!match) return current;
        const name = match[1]!;
        const next =
          resolvedLight[name] ??
          resolvedVariables[name] ??
          baseLight[name] ??
          baseVariables[name];
        if (!next) throw new Error(`Unresolved CSS variable: ${current}`);
        current = next;
      }
      return current;
    };

    // Verify key light and dark pairs clear WCAG AA (4.5:1)
    expect(contrastRatio(resolved.light["--mantine-color-dimmed"]!, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(resolved.light["--mantine-color-placeholder"]!, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(resolved.light["--mantine-color-error"]!, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#ffffff", resolved.light["--mantine-color-blue-filled"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(resolveVarHex(resolved.light["--mantine-color-blue-outline"]!), "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(resolveVarHex(resolved.light["--mantine-color-anchor"]!), "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(resolved.light["--mantine-color-blue-text"]!, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#ffffff", resolved.light["--mantine-color-red-filled"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#ffffff", resolved.light["--mantine-color-teal-filled"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(resolved.light["--mantine-color-red-light-color"]!, "#ffe3e3")).toBeGreaterThanOrEqual(4.5);
    expect(resolved.light["--mantine-color-red-outline"]).toBe("#c92a2a");
    expect(contrastRatio(resolved.light["--mantine-color-red-outline"]!, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(resolved.light["--mantine-color-teal-light-color"]!, "#c3fae8")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(resolved.light["--mantine-color-yellow-light-color"]!, "#fff3bf")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(resolved.light["--mantine-color-orange-light-color"]!, "#ffe8cc")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(resolved.light["--mantine-color-orange-text"]!, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(resolved.light["--mantine-color-green-text"]!, "#ffffff")).toBeGreaterThanOrEqual(4.5);

    const darkBody = custom.colors!.dark![7]!;
    const darkSurface = custom.colors!.dark![6]!;
    expect(contrastRatio(resolved.dark["--mantine-color-dimmed"]!, darkBody)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(resolved.dark["--mantine-color-dimmed"]!, darkSurface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(resolved.dark["--mantine-color-placeholder"]!, darkSurface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(resolved.dark["--mantine-color-error"]!, darkSurface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(resolved.dark["--mantine-color-blue-text"]!, darkBody)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(resolved.dark["--mantine-color-orange-text"]!, darkBody)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(resolved.dark["--mantine-color-orange-text"]!, darkSurface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#ffffff", resolved.dark["--mantine-color-teal-filled"]!)).toBeGreaterThanOrEqual(4.5);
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
  it("catches render errors, formats detail, handles throwing onError, and reloads", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const onReload = vi.fn();
    const onError = vi.fn(() => {
      throw new Error("reporting failed");
    });

    function Boom(): never {
      throw new Error("Crash boom");
    }

    render(
      <RootErrorBoundary
        onError={onError}
        onReload={onReload}
        labels={{ heading: "Something went wrong", reloadLabel: "Reload" }}
        formatError={(err) => `Formatted: ${err.message}`}
      >
        <Boom />
      </RootErrorBoundary>,
    );

    expect(onError).toHaveBeenCalledTimes(1);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Formatted: Crash boom");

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
        formatError={(err) => err.message}
      >
        <Boom />
      </RootErrorBoundary>,
    );
    expect(screen.getByRole("heading").textContent).toBe("エラーが発生しました");
    expect(screen.getByRole("button", { name: "再読み込み" })).toBeTruthy();

    // Throwing formatError falls back to masked errorDetail instead of blanking the boundary.
    cleanup();
    function SecretBoom(): never {
      throw new Error("Bearer secret_crash_token_999");
    }
    render(
      <RootErrorBoundary
        labels={{ heading: "Crash", reloadLabel: "Reload" }}
        formatError={() => {
          throw new Error("broken formatter");
        }}
      >
        <SecretBoom />
      </RootErrorBoundary>,
    );
    const fallbackAlert = screen.getByRole("alert");
    expect(fallbackAlert.textContent).toContain("[REDACTED]");
    expect(fallbackAlert.textContent).not.toContain("secret_crash_token_999");

    consoleError.mockRestore();
  });
});

describe("react/ShortPath", () => {
  it("splits POSIX and Windows paths preserving final segment and full accessible text", () => {
    expect(splitPath("/Users/demo/projects/appkit-ts/README.md")).toEqual({
      head: "/Users/demo/projects/appkit-ts/",
      tail: "README.md",
    });
    expect(splitPath("C:\\Projects\\demo\\file.txt")).toEqual({
      head: "C:\\Projects\\demo\\",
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
    expect(el.getAttribute("dir")).toBe("ltr");
    expect(el.textContent).toBe("/a/b/c/file.txt");
    const spans = el.querySelectorAll("span");
    expect(spans).toHaveLength(2);
    expect(spans[0]!.textContent).toBe("/a/b/c");
    expect(spans[1]!.textContent).toBe("/file.txt");

    cleanup();
    render(<ShortPath path={"C:\\Projects\\demo\\photo.jpg"} />);
    const winEl = screen.getByTitle("C:\\Projects\\demo\\photo.jpg");
    expect(winEl.textContent).toBe("C:\\Projects\\demo\\photo.jpg");
    const winSpans = winEl.querySelectorAll("span");
    expect(winSpans).toHaveLength(2);
    expect(winSpans[0]!.textContent).toBe("C:\\Projects\\demo");
    expect(winSpans[1]!.textContent).toBe("\\photo.jpg");

    cleanup();
    render(<ShortPath path="/root.txt" />);
    const rootEl = screen.getByTitle("/root.txt");
    expect(rootEl.textContent).toBe("/root.txt");
    const rootSpans = rootEl.querySelectorAll("span");
    expect(rootSpans).toHaveLength(2);
    expect(rootSpans[0]!.textContent).toBe("/");
    expect(rootSpans[1]!.textContent).toBe("root.txt");
  });
});

describe("react/WholeNumberInput", () => {
  it("parses ASCII and NFKC full-width digits using Unicode White_Space without mutating invalid drafts", () => {
    expect(parseWholeNumber(" 42 ", { min: 1, max: 100 })).toBe(42);
    expect(parseWholeNumber("\u3000\u0085 42 \u00A0", { min: 1, max: 100 })).toBe(42);
    expect(parseWholeNumber("１２３", { min: 1, max: 200 })).toBe(123);
    // U+FEFF (BOM) is not Unicode White_Space and is rejected.
    expect(parseWholeNumber("\uFEFF42", { min: 1, max: 100 })).toBeNull();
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

  it("renders native target=_blank anchors when onOpenExternal is omitted and flips the icon in RTL", () => {
    render(
      <DirectionProvider initialDirection="rtl">
        <MantineProvider theme={theme} cssVariablesResolver={cssVariablesResolver}>
          <AboutModal
            opened
            onClose={() => {}}
            appName="WebApp"
            version="1.0.0"
            description="Browser app."
            repoUrl="https://github.com/example/webapp"
            developerUrl="https://x.com/example"
            labels={{ title: "About WebApp", closeLabel: "Close" }}
          />
        </MantineProvider>
      </DirectionProvider>,
    );

    const repoLink = screen.getByRole("link", { name: "GitHub" }) as HTMLAnchorElement;
    expect(repoLink.getAttribute("href")).toBe("https://github.com/example/webapp");
    expect(repoLink.getAttribute("target")).toBe("_blank");
    expect(repoLink.getAttribute("rel")).toBe("noopener noreferrer");
    expect(repoLink.querySelector("svg")?.style.transform).toBe("scaleX(-1)");

    const devLink = screen.getByRole("link", { name: "X" }) as HTMLAnchorElement;
    expect(devLink.getAttribute("href")).toBe("https://x.com/example");
    expect(devLink.getAttribute("target")).toBe("_blank");
    expect(devLink.getAttribute("rel")).toBe("noopener noreferrer");

    // Also flips when only <html dir="rtl"> is set without Mantine DirectionProvider.
    cleanup();
    const prevDir = document.documentElement.dir;
    document.documentElement.dir = "rtl";
    try {
      render(
        <MantineProvider theme={theme} cssVariablesResolver={cssVariablesResolver}>
          <AboutModal
            opened
            onClose={() => {}}
            appName="WebApp"
            version="1.0.0"
            description="Browser app."
            repoUrl="https://github.com/example/webapp"
            labels={{ title: "About WebApp", closeLabel: "Close" }}
          />
        </MantineProvider>,
      );
      expect(screen.getByRole("link", { name: "GitHub" }).querySelector("svg")?.style.transform).toBe(
        "scaleX(-1)",
      );
    } finally {
      document.documentElement.dir = prevDir;
    }
  });
});
