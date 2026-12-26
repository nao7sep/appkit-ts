import {
  Badge,
  Kbd,
  Menu,
  Modal,
  createTheme,
  type CSSVariablesResolver,
  type MantineColorsTuple,
  type MantineThemeOverride,
} from "@mantine/core";

const DEFAULT_UI_FONT_FAMILY =
  'var(--font-ui, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif)';
const DEFAULT_MONO_FONT_FAMILY =
  'var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace)';

export const MODAL_X_OFFSET = "clamp(0.75rem, 4vw, 3rem)";
export const MODAL_Y_OFFSET = "clamp(0.75rem, 7.5dvh, 4.5rem)";
const MODAL_MAX_HEIGHT = `calc(100dvh - 2 * ${MODAL_Y_OFFSET})`;

const MODAL_DEFAULT_PROPS = {
  centered: true,
  closeOnClickOutside: false,
  transitionProps: { duration: 0 },
  xOffset: MODAL_X_OFFSET,
  yOffset: MODAL_Y_OFFSET,
} as const;

/**
 * High-contrast dark-mode neutral scale (`dark[0..9]`) replacing Mantine's
 * low-contrast gray-on-gray defaults (`#c9c9c9` on `#242424`) with near-white
 * ink (`#f5f5f7`) on a crisp near-black body (`#161618`) and clear control
 * surfaces (`#222226`) and borders (`#595966`).
 */
export const APP_DARK_COLORS: MantineColorsTuple = [
  "#f5f5f7",
  "#d4d4dc",
  "#b8b8c2",
  "#9a9aa6",
  "#595966",
  "#2c2c32",
  "#222226",
  "#161618",
  "#111113",
  "#0a0a0c",
];

/**
 * Create a Mantine v9 theme baseline encoding shared desktop/web invariants:
 * reduced motion, high-contrast dark neutrals, UI/mono font variables,
 * natural-case badges, instant zero-duration menus and modals, non-dismissing
 * modal backdrop clicks by default, and a dynamic-viewport (`dvh`) flex-column
 * modal frame with scrollable body that stays clear of mobile address bars and
 * soft keyboards.
 */
export function createAppMantineTheme(
  overrides: MantineThemeOverride = {},
): MantineThemeOverride {
  const { components: overrideComponents, colors: overrideColors, ...restOverrides } = overrides;

  return createTheme({
    respectReducedMotion: true,
    fontFamily: DEFAULT_UI_FONT_FAMILY,
    fontFamilyMonospace: DEFAULT_MONO_FONT_FAMILY,
    ...restOverrides,
    colors: {
      dark: APP_DARK_COLORS,
      ...overrideColors,
    },
    components: {
      Badge: Badge.extend({
        defaultProps: {
          tt: "none",
        },
      }),
      Kbd: Kbd.extend({
        styles: {
          root: {
            borderBottomWidth: 1,
          },
        },
      }),
      Menu: Menu.extend({
        defaultProps: {
          transitionProps: { duration: 0 },
        },
      }),
      Modal: Modal.extend({
        defaultProps: MODAL_DEFAULT_PROPS,
        styles: {
          content: {
            display: "flex",
            flexDirection: "column",
            maxHeight: MODAL_MAX_HEIGHT,
            overflow: "hidden",
            containerType: "inline-size",
          },
          header: {
            flexShrink: 0,
            borderBottom: "1px solid var(--mantine-color-default-border)",
          },
          title: {
            fontWeight: 600,
          },
          body: {
            flex: 1,
            minHeight: 0,
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
          },
        },
      }),
      ModalRoot: Modal.Root.extend({
        defaultProps: MODAL_DEFAULT_PROPS,
      }),
      ...overrideComponents,
    },
  });
}

export interface CssVariablesOverrides {
  readonly variables?: Readonly<Record<string, string>>;
  readonly light?: Readonly<Record<string, string>>;
  readonly dark?: Readonly<Record<string, string>>;
}

/**
 * Create a Mantine `CSSVariablesResolver` with WCAG AA (>= 4.5:1) light/dark
 * semantic colors for dimmed text, placeholders, errors, links/anchors, and
 * blue/red/teal/yellow/orange/green text/outline-label and filled-control
 * tokens, while keeping border tokens tuned for crisp visual separation, merged
 * with optional app-specific overrides.
 */
export function createAppCssVariablesResolver(
  overrides: CssVariablesOverrides = {},
): CSSVariablesResolver {
  return (theme) => ({
    variables: {
      ...overrides.variables,
    },
    light: {
      "--mantine-color-dimmed": theme.colors.gray[7],
      "--mantine-color-placeholder": "#5c636a",
      "--mantine-color-disabled-color": "#6c757d",
      "--mantine-color-default-border": "#949ea8",
      "--mantine-color-error": "#c92a2a",
      "--mantine-color-red-filled": "#c92a2a",
      "--mantine-color-red-filled-hover": "#a61e1e",
      "--mantine-color-red-light-color": "#a61e1e",
      "--mantine-color-red-outline": "#c92a2a",
      "--mantine-color-red-text": "#c92a2a",
      "--mantine-color-teal-filled": "#087f5b",
      "--mantine-color-teal-filled-hover": "#066b4c",
      "--mantine-color-teal-light-color": "#066b4c",
      "--mantine-color-teal-text": "#087f5b",
      "--mantine-color-blue-filled": "#1971c2",
      "--mantine-color-blue-filled-hover": "#1864ab",
      "--mantine-color-blue-outline": "var(--mantine-color-blue-8)",
      "--mantine-color-blue-text": "#1971c2",
      "--mantine-color-anchor": "var(--mantine-color-blue-8)",
      "--mantine-color-yellow-light-color": "#7c4800",
      "--mantine-color-orange-light-color": "#9c3208",
      "--mantine-color-orange-text": "#9c3208",
      "--mantine-color-green-text": "#1f6f31",
      ...overrides.light,
    },
    dark: {
      "--mantine-color-dimmed": "#b8b8c2",
      "--mantine-color-placeholder": "#9a9aa6",
      "--mantine-color-disabled-color": "#787882",
      "--mantine-color-default-border": "#595966",
      "--mantine-color-error": "#ff6b6b",
      "--mantine-color-red-filled": "#c92a2a",
      "--mantine-color-red-filled-hover": "#a61e1e",
      "--mantine-color-red-light-color": "#ffa8a8",
      "--mantine-color-teal-filled": "#087f5b",
      "--mantine-color-teal-filled-hover": "#066b4c",
      "--mantine-color-teal-light-color": "#63e6be",
      "--mantine-color-blue-filled": "#1971c2",
      "--mantine-color-blue-filled-hover": "#1864ab",
      "--mantine-color-blue-text": "#74c0fc",
      "--mantine-color-orange-text": "#ffa94d",
      ...overrides.dark,
    },
  });
}
