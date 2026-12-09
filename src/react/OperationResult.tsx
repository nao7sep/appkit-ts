import { Alert } from "@mantine/core";
import type { ReactNode } from "react";

export type OperationResultSeverity = "error" | "warning" | "info" | "success";

const SEVERITY_COLORS: Readonly<Record<OperationResultSeverity, string>> = {
  error: "red",
  warning: "yellow",
  info: "blue",
  success: "teal",
};

export interface OperationResultProps {
  readonly severity: OperationResultSeverity;
  readonly children: ReactNode;
  readonly title?: ReactNode;
  /** Announce via live region (`role="alert"` for errors, `role="status"` otherwise). Default: true. */
  readonly announce?: boolean;
  readonly onDismiss?: () => void;
  readonly dismissLabel?: string;
  readonly className?: string;
}

export function OperationResult({
  severity,
  children,
  title,
  announce = true,
  onDismiss,
  dismissLabel = "Dismiss",
  className,
}: OperationResultProps) {
  const role = announce ? (severity === "error" ? "alert" : "status") : "none";

  return (
    <Alert
      className={className}
      variant="light"
      radius="sm"
      color={SEVERITY_COLORS[severity]}
      title={title}
      icon={null}
      role={role}
      aria-atomic={announce ? "true" : undefined}
      withCloseButton={Boolean(onDismiss)}
      closeButtonLabel={dismissLabel}
      onClose={onDismiss}
      styles={{
        root: { padding: "0.5rem 0.75rem" },
        message: { whiteSpace: "pre-line", overflowWrap: "anywhere" },
      }}
    >
      {children}
    </Alert>
  );
}
