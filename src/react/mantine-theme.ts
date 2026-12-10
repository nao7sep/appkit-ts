import {
  Badge,
  Menu,
  Modal,
  createTheme,
  type CSSVariablesResolver,
  type MantineThemeOverride,
} from "@mantine/core";

export const DEFAULT_UI_FONT_FAMILY =
  'var(--font-ui, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif)';
export const DEFAULT_MONO_FONT_FAMILY =
  'var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace)';

/**
 * Create a Mantine v9 theme baseline encoding shared desktop/web invariants:
 * reduced motion, UI/mono font variables, natural-case badges, instant
 * zero-duration menus and modals, non-dismissing modal backdrop clicks, and a
 * flex-column `85vh` modal frame with scrollable body.
 */
export function createAppMantineTheme(
  overrides: MantineThemeOverride = {},
): MantineThemeOverride {
  const { components: overrideComponents, ...restOverrides } = overrides;

  return createTheme({
    respectReducedMotion: true,
    fontFamily: DEFAULT_UI_FONT_FAMILY,
    fontFamilyMonospace: DEFAULT_MONO_FONT_FAMILY,
    ...restOverrides,
    components: {
      Badge: Badge.extend({
        defaultProps: {
          tt: "none",
        },
      }),
      Menu: Menu.extend({
        defaultProps: {
          transitionProps: { duration: 0 },
        },
      }),
      Modal: Modal.extend({
        defaultProps: {
          centered: true,
          closeOnClickOutside: false,
          returnFocus: false,
          transitionProps: { duration: 0 },
          xOffset: "7.5vw",
          yOffset: "7.5vh",
        },
        styles: {
          content: {
            display: "flex",
            flexDirection: "column",
            maxHeight: "85vh",
            containerType: "inline-size",
          },
          header: {
            flexShrink: 0,
            borderBottom: "1px solid var(--mantine-color-default-border)",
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
 * Create a Mantine `CSSVariablesResolver` with WCAG-adjusted light/dark colors
 * for dimmed text, errors, and red/teal status controls, merged with optional
 * app-specific overrides.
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
      "--mantine-color-error": theme.colors.red[8],
      "--mantine-color-red-filled": theme.colors.red[8],
      "--mantine-color-red-filled-hover": theme.colors.red[9],
      "--mantine-color-red-light-color": theme.colors.red[8],
      "--mantine-color-teal-filled": theme.colors.teal[8],
      "--mantine-color-teal-filled-hover": theme.colors.teal[9],
      "--mantine-color-teal-light-color": theme.colors.teal[8],
      ...overrides.light,
    },
    dark: {
      "--mantine-color-dimmed": theme.colors.gray[5],
      "--mantine-color-error": theme.colors.red[4],
      "--mantine-color-red-filled": theme.colors.red[8],
      "--mantine-color-red-filled-hover": theme.colors.red[9],
      "--mantine-color-red-light-color": theme.colors.red[3],
      "--mantine-color-teal-filled": theme.colors.teal[8],
      "--mantine-color-teal-filled-hover": theme.colors.teal[9],
      "--mantine-color-teal-light-color": theme.colors.teal[3],
      ...overrides.dark,
    },
  });
}
