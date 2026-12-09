import { Component, type ErrorInfo, type ReactNode } from "react";
import { errorDetail } from "../core/credentials.js";

export interface RootErrorBoundaryLabels {
  readonly heading: string;
  readonly message?: string;
  readonly reloadLabel: string;
}

export interface RootErrorBoundaryProps {
  readonly children: ReactNode;
  readonly onError?: (error: Error, info: ErrorInfo) => void;
  readonly onReload?: () => void;
  /** Show a reload button in the fallback screen. Default: true. */
  readonly showReload?: boolean;
  /** Static labels or a callback resolved at crash time (e.g. after a mid-session language switch). */
  readonly labels?: RootErrorBoundaryLabels | (() => RootErrorBoundaryLabels);
  readonly formatError?: (error: Error) => string;
}

interface RootErrorBoundaryState {
  readonly error: Error | null;
}

const DEFAULT_LABELS: RootErrorBoundaryLabels = {
  heading: "Something went wrong",
  message: "An unexpected error prevented the interface from rendering.",
  reloadLabel: "Reload",
};

/**
 * Top-level error boundary designed to sit outside `MantineProvider` and
 * `I18nProvider`. Uses self-contained inline styles with safe hex fallbacks so
 * it stays readable even if stylesheets or theme providers failed to load.
 */
export class RootErrorBoundary extends Component<
  RootErrorBoundaryProps,
  RootErrorBoundaryState
> {
  override state: RootErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): RootErrorBoundaryState {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    try {
      this.props.onError?.(error, info);
    } catch {
      // Never let error reporting crash the fallback UI.
    }
  }

  private readonly handleReload = (): void => {
    if (this.props.onReload) {
      this.props.onReload();
      return;
    }
    if (typeof window !== "undefined" && typeof window.location?.reload === "function") {
      window.location.reload();
    }
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    let labels: RootErrorBoundaryLabels = DEFAULT_LABELS;
    if (typeof this.props.labels === "function") {
      try {
        labels = this.props.labels();
      } catch {
        labels = DEFAULT_LABELS;
      }
    } else if (this.props.labels) {
      labels = this.props.labels;
    }
    const showReload = this.props.showReload ?? true;
    const detail = this.props.formatError
      ? this.props.formatError(error)
      : errorDetail(error);

    return (
      <div
        role="alert"
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 2147483647,
          display: "flex",
          justifyContent: "center",
          overflowY: "auto",
          padding: "2rem",
          backgroundColor: "var(--mantine-color-body, #ffffff)",
          color: "var(--mantine-color-text, #1a1a1a)",
          fontFamily:
            'var(--font-ui, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif)',
        }}
      >
        <div
          style={{
            maxWidth: "34rem",
            width: "100%",
            margin: "auto",
            padding: "1.5rem",
            borderRadius: "8px",
            border: "1px solid var(--mantine-color-default-border, #d0d5dd)",
            backgroundColor: "var(--mantine-color-body, #ffffff)",
          }}
        >
          <h1 style={{ margin: "0 0 0.75rem", fontSize: "1.125rem", fontWeight: 600 }}>
            {labels.heading}
          </h1>
          {labels.message ? (
            <p style={{ margin: "0 0 0.75rem", fontSize: "0.9375rem", lineHeight: 1.5 }}>
              {labels.message}
            </p>
          ) : null}
          {detail ? (
            <p
              style={{
                margin: "0 0 1.25rem",
                fontSize: "0.875rem",
                lineHeight: 1.5,
                whiteSpace: "pre-line",
                overflowWrap: "anywhere",
                color: "var(--mantine-color-dimmed, #555555)",
              }}
            >
              {detail}
            </p>
          ) : null}
          {showReload ? (
            <button
              type="button"
              onClick={this.handleReload}
              style={{
                padding: "0.5rem 1rem",
                fontSize: "0.875rem",
                fontWeight: 500,
                borderRadius: "6px",
                border: "1px solid var(--mantine-color-default-border, #c0c6cf)",
                backgroundColor: "transparent",
                color: "inherit",
                cursor: "pointer",
              }}
            >
              {labels.reloadLabel}
            </button>
          ) : null}
        </div>
      </div>
    );
  }
}
