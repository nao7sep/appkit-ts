// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ShortcutsModal,
  createAppMantineTheme,
} from "../../src/react/index.js";
import { installJsdomPolyfills } from "./setup-dom.js";

beforeAll(() => {
  installJsdomPolyfills();
});

afterEach(() => {
  cleanup();
});

const theme = createAppMantineTheme();

describe("react/ShortcutsModal", () => {
  it("renders intro, titled groups with notes, item details, keycap chips, and closes via button or Escape", () => {
    const onClose = vi.fn();

    render(
      <MantineProvider theme={theme}>
        <ShortcutsModal
          opened
          onClose={onClose}
          title="Keyboard shortcuts"
          closeLabel="Close"
          intro="Single-key shortcuts pause while typing."
          widthCap={720}
          groups={[
            {
              title: "Navigation",
              note: "Available in list views.",
              items: [
                {
                  description: "Move selection",
                  detail: "Wraps nowhere at boundaries.",
                  keys: "Up / Down",
                },
              ],
            },
            {
              items: [
                {
                  description: "Show shortcuts",
                  keys: "Cmd+Slash",
                },
              ],
            },
          ]}
        />
      </MantineProvider>,
    );

    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
    expect(screen.getByText("Single-key shortcuts pause while typing.")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "Navigation" })).toBeTruthy();
    expect(screen.getByText("Available in list views.")).toBeTruthy();
    expect(screen.getByText("Move selection")).toBeTruthy();
    expect(screen.getByText("Wraps nowhere at boundaries.")).toBeTruthy();
    expect(screen.getByText("Up / Down").tagName).toBe("KBD");
    expect(screen.getByText("Show shortcuts")).toBeTruthy();
    expect(screen.getByText("Cmd+Slash").tagName).toBe("KBD");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    const footerClose = screen
      .getAllByRole("button", { name: "Close" })
      .find((button) => button.textContent === "Close");
    expect(footerClose).toBeTruthy();
    fireEvent.click(footerClose!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
