import { Button, Group, Stack, Text, Title } from "@mantine/core";
import { ExternalLink } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { errorDetail } from "../core/credentials.js";
import { AppModal } from "./AppModal.js";
import { OperationResult } from "./OperationResult.js";

type LinkKey = "repo" | "developer";

export interface AboutModalLabels {
  readonly title: string;
  readonly versionText?: string;
  readonly githubLabel: string;
  readonly developerLabel?: string;
  readonly closeLabel: string;
  readonly linkError: (detail: string) => string;
  readonly dismissLabel?: string;
}

export interface AboutModalProps {
  readonly opened: boolean;
  readonly onClose: () => void;
  readonly appName: string;
  readonly version: string;
  readonly description: string;
  readonly repoUrl: string;
  /** Optional developer profile/homepage URL. Rendered only when both URL and `labels.developerLabel` are provided. */
  readonly developerUrl?: string;
  /** Optional copyright notice (e.g. `"© 2026 Author"`). */
  readonly copyright?: string;
  /** Optional license label (e.g. `"MIT"`). */
  readonly license?: string;
  readonly onOpenExternal: (url: string) => Promise<void> | void;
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
  copyright,
  license,
  onOpenExternal,
  labels,
  fallbackFocus,
}: AboutModalProps) {
  const attemptsRef = useRef<Record<LinkKey, number>>({ repo: 0, developer: 0 });
  const [failures, setFailures] = useState<Partial<Record<LinkKey, string>>>({});

  useEffect(() => {
    if (!opened) {
      attemptsRef.current.repo += 1;
      attemptsRef.current.developer += 1;
      setFailures({});
    }
  }, [opened]);

  const handleOpenLink = async (key: LinkKey, url: string): Promise<void> => {
    const attempt = ++attemptsRef.current[key];
    try {
      await onOpenExternal(url);
      if (attemptsRef.current[key] !== attempt) return;
      setFailures((prev) => {
        if (prev[key] === undefined) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
    } catch (error: unknown) {
      if (attemptsRef.current[key] !== attempt) return;
      const message = labels.linkError(errorDetail(error));
      setFailures((prev) => ({ ...prev, [key]: message }));
    }
  };

  const dismissFailure = (key: LinkKey): void => {
    attemptsRef.current[key] += 1;
    setFailures((prev) => {
      if (prev[key] === undefined) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const legalParts = [copyright, license].filter(
    (part): part is string => typeof part === "string" && part.length > 0,
  );

  return (
    <AppModal
      opened={opened}
      onClose={onClose}
      title={labels.title}
      titleHidden
      borderless
      widthCap={460}
      closeButtonLabel={labels.closeLabel}
      fallbackFocus={fallbackFocus}
      footer={
        <Button variant="default" data-autofocus onClick={onClose}>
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

        <Group gap="xs">
          <Button
            variant="default"
            size="sm"
            rightSection={<ExternalLink size={14} aria-hidden="true" />}
            onClick={() => void handleOpenLink("repo", repoUrl)}
          >
            {labels.githubLabel}
          </Button>
          {developerUrl && labels.developerLabel ? (
            <Button
              variant="default"
              size="sm"
              rightSection={<ExternalLink size={14} aria-hidden="true" />}
              onClick={() => void handleOpenLink("developer", developerUrl)}
            >
              {labels.developerLabel}
            </Button>
          ) : null}
        </Group>

        {failures.repo ? (
          <OperationResult
            severity="error"
            onDismiss={() => dismissFailure("repo")}
            dismissLabel={labels.dismissLabel}
          >
            {failures.repo}
          </OperationResult>
        ) : null}

        {failures.developer ? (
          <OperationResult
            severity="error"
            onDismiss={() => dismissFailure("developer")}
            dismissLabel={labels.dismissLabel}
          >
            {failures.developer}
          </OperationResult>
        ) : null}

        {legalParts.length > 0 ? (
          <Text size="xs" c="dimmed">
            {legalParts.join(" · ")}
          </Text>
        ) : null}
      </Stack>
    </AppModal>
  );
}
