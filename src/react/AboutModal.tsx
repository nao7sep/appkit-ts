import { Button, Group, Stack, Text, Title, useDirection } from "@mantine/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { errorDetail } from "../core/credentials.js";
import { AppModal } from "./AppModal.js";
import { OperationResult } from "./OperationResult.js";

type LinkKey = "repo" | "developer";
type FailureKey = LinkKey | "copy";

export type AboutLinkTarget = "repo" | "profile";

const EMAIL_COPIED_RESET_MS = 2000;

function DefaultExternalLinkIcon() {
  const { dir } = useDirection();
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={dir === "rtl" ? { transform: "scaleX(-1)" } : undefined}
    >
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </svg>
  );
}

function DefaultCopyIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </svg>
  );
}

function DefaultCheckIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

export interface AboutModalLabels {
  readonly title: string;
  readonly versionText?: string;
  /** Label for the project repository button (defaults to `"GitHub"`). */
  readonly githubLabel?: string;
  /** Label for the optional developer profile button (defaults to `"X"` when `developerUrl` is provided). */
  readonly developerLabel?: string;
  /** Temporary confirmation shown beside the email button after copying (defaults to `"Copied"`). */
  readonly emailCopiedLabel?: string;
  readonly closeLabel: string;
  /** Optional accessible label for the header close button (defaults to `closeLabel`). */
  readonly closeButtonLabel?: string;
  /** Optional formatter for link open errors; receives masked error detail and target (`"repo"` or `"profile"`). */
  readonly linkError?: (detail: string, target: AboutLinkTarget) => string;
  /** Optional formatter for email copy errors; receives masked error detail. */
  readonly copyError?: (detail: string) => string;
  readonly dismissLabel?: string;
}

export interface AboutModalProps {
  readonly opened: boolean;
  readonly onClose: () => void;
  readonly appName: string;
  readonly version: string;
  readonly description: string;
  readonly repoUrl: string;
  /** Optional developer profile URL (for example X). Uses `labels.developerLabel` or `"X"` by default. */
  readonly developerUrl?: string;
  /** Optional public contact email shown on the second row as a copy button using the address as its label. */
  readonly email?: string;
  /** Optional custom copy handler for `email` (defaults to `navigator.clipboard.writeText`). */
  readonly onCopyEmail?: (email: string) => Promise<void> | void;
  /** Optional localized full copyright/license line. Overrides `copyright` + `license` when provided. */
  readonly copyrightLine?: string;
  /** Optional copyright notice (e.g. `"© 2026 Author"`). */
  readonly copyright?: string;
  /** Optional license label (e.g. `"MIT"`). */
  readonly license?: string;
  /** Optional custom icon for external link buttons (defaults to an inline 14px SVG). */
  readonly externalIcon?: ReactNode;
  /** Optional custom trailing icon for the email copy button (defaults to an inline 14px copy SVG). */
  readonly copyIcon?: ReactNode;
  /** Optional custom trailing icon shown briefly after copying the email (defaults to an inline 14px check SVG). */
  readonly copiedIcon?: ReactNode;
  /**
   * Optional desktop handler for opening external URLs (e.g. Electron `shell.openExternal`
   * or Tauri opener). When omitted, external links render as standard browser anchors
   * (`<a target="_blank" rel="noopener noreferrer">`).
   */
  readonly onOpenExternal?: (url: string) => Promise<void> | void;
  readonly labels: AboutModalLabels;
  readonly fallbackFocus?: () => HTMLElement | null;
}

export function AboutModal({
  opened,
  onClose,
  appName,
  version,
  description,
  repoUrl,
  developerUrl,
  email,
  onCopyEmail,
  copyrightLine,
  copyright,
  license,
  externalIcon,
  copyIcon,
  copiedIcon,
  onOpenExternal,
  labels,
  fallbackFocus,
}: AboutModalProps) {
  const [failures, setFailures] = useState<Partial<Record<FailureKey, string>>>({});
  const [emailCopied, setEmailCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const linkRequestRef = useRef<Record<LinkKey, number>>({ repo: 0, developer: 0 });

  const resolvedEmail = email?.trim() || null;

  const clearCopyTimer = (): void => {
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  };

  const invalidateLinkRequests = (): void => {
    linkRequestRef.current.repo += 1;
    linkRequestRef.current.developer += 1;
  };

  const clearFailure = (key: FailureKey): void => {
    setFailures((prev) => {
      if (prev[key] === undefined) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  useEffect(() => {
    if (!opened) {
      clearCopyTimer();
      invalidateLinkRequests();
      setEmailCopied(false);
      setFailures({});
    }
    return () => {
      clearCopyTimer();
      invalidateLinkRequests();
    };
  }, [opened]);

  useEffect(() => {
    clearCopyTimer();
    setEmailCopied(false);
    clearFailure("copy");
  }, [resolvedEmail]);

  const handleOpenLink = async (key: LinkKey, url: string): Promise<void> => {
    if (!onOpenExternal) return;
    const requestId = ++linkRequestRef.current[key];
    clearFailure(key);
    try {
      await onOpenExternal(url);
    } catch (error: unknown) {
      if (linkRequestRef.current[key] !== requestId) return;
      const detail = errorDetail(error);
      const target: AboutLinkTarget = key === "repo" ? "repo" : "profile";
      const message = labels.linkError ? labels.linkError(detail, target) : detail;
      setFailures((prev) => ({ ...prev, [key]: message }));
    }
  };

  const handleCopyEmail = async (value: string): Promise<void> => {
    clearFailure("copy");
    try {
      if (onCopyEmail) {
        await onCopyEmail(value);
      } else {
        if (typeof navigator.clipboard?.writeText !== "function") {
          throw new Error("Clipboard is unavailable");
        }
        await navigator.clipboard.writeText(value);
      }
      clearCopyTimer();
      setEmailCopied(true);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setEmailCopied(false);
      }, EMAIL_COPIED_RESET_MS);
    } catch (error: unknown) {
      clearCopyTimer();
      setEmailCopied(false);
      const detail = errorDetail(error);
      const message = labels.copyError
        ? labels.copyError(detail)
        : detail || "Could not copy email";
      setFailures((prev) => ({ ...prev, copy: message }));
    }
  };

  const legalParts = [copyright, license].filter(
    (part): part is string => typeof part === "string" && part.length > 0,
  );
  const resolvedLegalLine =
    copyrightLine ?? (legalParts.length > 0 ? legalParts.join(" · ") : null);
  const resolvedExternalIcon = externalIcon ?? <DefaultExternalLinkIcon />;
  const resolvedCopyIcon = copyIcon ?? <DefaultCopyIcon />;
  const resolvedCopiedIcon = copiedIcon ?? <DefaultCheckIcon />;

  return (
    <AppModal
      opened={opened}
      onClose={onClose}
      title={labels.title}
      titleHidden
      borderless
      widthCap={460}
      closeButtonLabel={labels.closeButtonLabel ?? labels.closeLabel}
      fallbackFocus={fallbackFocus}
      footer={
        <Button variant="default" size="sm" data-autofocus onClick={onClose}>
          {labels.closeLabel}
        </Button>
      }
    >
      <Stack gap="md">
        <div>
          <Title order={2} size="h3">
            {appName}
          </Title>
          <Text size="sm" c="dimmed">
            {labels.versionText ?? version}
          </Text>
        </div>

        <Text size="sm">{description}</Text>

        <Stack gap="xs">
          <Group gap="xs">
            {onOpenExternal ? (
              <Button
                variant="default"
                size="sm"
                rightSection={resolvedExternalIcon}
                onClick={() => void handleOpenLink("repo", repoUrl)}
              >
                {labels.githubLabel ?? "GitHub"}
              </Button>
            ) : (
              <Button
                component="a"
                href={repoUrl}
                target="_blank"
                rel="noopener noreferrer"
                variant="default"
                size="sm"
                rightSection={resolvedExternalIcon}
              >
                {labels.githubLabel ?? "GitHub"}
              </Button>
            )}
            {developerUrl ? (
              onOpenExternal ? (
                <Button
                  variant="default"
                  size="sm"
                  rightSection={resolvedExternalIcon}
                  onClick={() => void handleOpenLink("developer", developerUrl)}
                >
                  {labels.developerLabel ?? "X"}
                </Button>
              ) : (
                <Button
                  component="a"
                  href={developerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  variant="default"
                  size="sm"
                  rightSection={resolvedExternalIcon}
                >
                  {labels.developerLabel ?? "X"}
                </Button>
              )
            ) : null}
          </Group>

          {resolvedEmail ? (
            <Group gap="xs" align="center" wrap="wrap">
              <Button
                variant="default"
                size="sm"
                rightSection={emailCopied ? resolvedCopiedIcon : resolvedCopyIcon}
                onClick={() => void handleCopyEmail(resolvedEmail)}
              >
                {resolvedEmail}
              </Button>
              <Text size="xs" c="dimmed" role="status" aria-live="polite">
                {emailCopied ? (labels.emailCopiedLabel ?? "Copied") : ""}
              </Text>
            </Group>
          ) : null}
        </Stack>

        {(["repo", "developer", "copy"] as const).map((key) =>
          failures[key] ? (
            <OperationResult
              key={key}
              severity="error"
              onDismiss={() => clearFailure(key)}
              dismissLabel={labels.dismissLabel}
            >
              {failures[key]}
            </OperationResult>
          ) : null,
        )}

        {resolvedLegalLine ? (
          <Text size="xs" c="dimmed">
            {resolvedLegalLine}
          </Text>
        ) : null}
      </Stack>
    </AppModal>
  );
}
