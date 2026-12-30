import { Button, Group, Kbd, SimpleGrid, Stack, Text } from "@mantine/core";
import type { ReactNode } from "react";
import { AppModal } from "./AppModal.js";

export interface ShortcutItem {
  /** Action description displayed on the reading start edge. */
  readonly description: string;
  /** Platform-formatted key chord displayed in the trailing `<Kbd>` chip. */
  readonly keys: string;
  /** Optional concise note displayed directly beneath `description`. */
  readonly detail?: string;
}

export interface ShortcutGroup {
  /** Optional group heading; omit for a single ungrouped shortcut list. */
  readonly title?: string;
  /** Optional concise note displayed directly beneath the group heading. */
  readonly note?: string;
  readonly items: readonly ShortcutItem[];
}

export interface ShortcutsModalProps {
  readonly opened: boolean;
  readonly onClose: () => void;
  readonly title: string;
  readonly closeLabel: string;
  /** Optional accessible label for the header close button (defaults to `closeLabel`). */
  readonly closeButtonLabel?: string;
  /** Optional subtitle or intro text displayed above the shortcut groups. */
  readonly intro?: ReactNode;
  readonly groups: readonly ShortcutGroup[];
  /** Maximum modal width in pixels (`min(85vw, widthCap)`). Default: 560. */
  readonly widthCap?: number;
  readonly fallbackFocus?: () => HTMLElement | null;
}

/**
 * Shared read-only keyboard shortcut reference built on `AppModal`. Groups
 * auto-fit into multiple columns when `widthCap` leaves comfortable room and
 * collapse cleanly to one column on narrow windows.
 */
export function ShortcutsModal({
  opened,
  onClose,
  title,
  closeLabel,
  closeButtonLabel,
  intro,
  groups,
  widthCap = 560,
  fallbackFocus,
}: ShortcutsModalProps) {
  return (
    <AppModal
      opened={opened}
      onClose={onClose}
      title={title}
      widthCap={widthCap}
      closeButtonLabel={closeButtonLabel ?? closeLabel}
      fallbackFocus={fallbackFocus}
      footer={
        <Button variant="default" size="sm" data-autofocus onClick={onClose}>
          {closeLabel}
        </Button>
      }
    >
      <Stack gap="md">
        {intro ? (
          typeof intro === "string" ? (
            <Text size="sm" c="dimmed">
              {intro}
            </Text>
          ) : (
            intro
          )
        ) : null}

        <SimpleGrid
          minColWidth="min(280px, 100%)"
          autoFlow="auto-fit"
          spacing="xl"
          verticalSpacing="lg"
          style={{ alignItems: "start" }}
        >
          {groups.map((group, groupIndex) => (
            <Stack key={groupIndex} gap="xs" component="section">
              {group.title || group.note ? (
                <Stack gap={2}>
                  {group.title ? (
                    <Text component="h3" size="sm" fw={600}>
                      {group.title}
                    </Text>
                  ) : null}
                  {group.note ? (
                    <Text size="xs" c="dimmed">
                      {group.note}
                    </Text>
                  ) : null}
                </Stack>
              ) : null}

              <Stack gap={6}>
                {group.items.map((item, itemIndex) => (
                  <Group
                    key={`${item.description}-${itemIndex}`}
                    justify="space-between"
                    align="flex-start"
                    gap="md"
                    wrap="nowrap"
                  >
                    <Stack gap={2} style={{ flex: 1, minWidth: 0 }}>
                      <Text size="sm">{item.description}</Text>
                      {item.detail ? (
                        <Text size="xs" c="dimmed">
                          {item.detail}
                        </Text>
                      ) : null}
                    </Stack>
                    <Kbd
                      size="xs"
                      style={{
                        flexShrink: 1,
                        minWidth: 0,
                        maxWidth: "60%",
                        whiteSpace: "normal",
                        overflowWrap: "anywhere",
                        paddingInline: "0.45rem",
                      }}
                    >
                      {item.keys}
                    </Kbd>
                  </Group>
                ))}
              </Stack>
            </Stack>
          ))}
        </SimpleGrid>
      </Stack>
    </AppModal>
  );
}
