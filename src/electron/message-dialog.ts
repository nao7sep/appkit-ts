import {
  BrowserWindow,
  dialog,
  type MessageBoxOptions,
} from "electron";

export interface MessageDialogOptions {
  readonly type?: NonNullable<MessageBoxOptions["type"]>;
  readonly title: string;
  readonly message: string;
  readonly detail?: string;
  readonly buttons?: readonly string[];
  readonly defaultId?: number;
  readonly cancelId?: number;
  /** Explicit owner window if already known; when omitted, picks focused/visible window. */
  readonly owner?: BrowserWindow | null;
  /** Optional preferred fallback window (e.g. main window) when no window is focused. */
  readonly fallbackWindow?: BrowserWindow | null;
}

const openDialogs = new Set<() => void>();

function isUsableOwner(window: BrowserWindow | null | undefined): window is BrowserWindow {
  return (
    window !== null &&
    window !== undefined &&
    !window.isDestroyed() &&
    window.isVisible() &&
    !window.isMinimized()
  );
}

/**
 * Select a visible, unminimized, non-destroyed owner window for a native
 * message box so macOS/Windows never attach a modal sheet to a hidden or
 * minimized window.
 */
export function messageDialogOwner(
  focused: BrowserWindow | null,
  fallback?: BrowserWindow | null,
  allWindows?: readonly BrowserWindow[],
): BrowserWindow | undefined {
  if (isUsableOwner(focused)) return focused;
  if (isUsableOwner(fallback)) return fallback;
  if (allWindows) {
    for (const candidate of allWindows) {
      if (isUsableOwner(candidate)) return candidate;
    }
  }
  return undefined;
}

/**
 * Cancel all currently open native message dialogs shown through
 * `showMessageDialog`, aborting their native sheets and resolving each call
 * with its `cancelId`.
 */
export function cancelOpenMessageDialogs(): void {
  for (const cancel of [...openDialogs]) {
    cancel();
  }
}

/**
 * Show a native Electron message box with `noLink: true`, automatic visible
 * owner selection, `AbortController` support for `cancelOpenMessageDialogs()`,
 * and bounds-checked button response resolution.
 *
 * `cancelId` is forwarded to Electron only when explicitly supplied so
 * Electron's own Cancel/No detection remains intact; when aborted via
 * `cancelOpenMessageDialogs()`, resolves to `options.cancelId ?? -1`.
 */
export async function showMessageDialog(
  options: MessageDialogOptions,
): Promise<number> {
  const buttons =
    options.buttons && options.buttons.length > 0 ? [...options.buttons] : ["OK"];
  const defaultId = options.defaultId ?? 0;
  const abortedResult = options.cancelId ?? -1;

  const owner =
    options.owner !== undefined
      ? isUsableOwner(options.owner)
        ? options.owner
        : undefined
      : messageDialogOwner(
          BrowserWindow.getFocusedWindow(),
          options.fallbackWindow ?? null,
          BrowserWindow.getAllWindows(),
        );

  const abort = new AbortController();
  const boxOptions: MessageBoxOptions = {
    type: options.type ?? "warning",
    title: options.title,
    message: options.message,
    ...(options.detail !== undefined && options.detail.length > 0
      ? { detail: options.detail }
      : {}),
    buttons,
    defaultId,
    ...(options.cancelId !== undefined ? { cancelId: options.cancelId } : {}),
    noLink: true,
    signal: abort.signal,
  };

  return await new Promise<number>((resolve, reject) => {
    let settled = false;

    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      openDialogs.delete(cancel);
      fn();
    };

    const cancel = (): void => {
      abort.abort();
      finish(() => resolve(abortedResult));
    };

    openDialogs.add(cancel);

    const shown = owner
      ? dialog.showMessageBox(owner, boxOptions)
      : dialog.showMessageBox(boxOptions);

    shown.then(
      ({ response }) => {
        const valid =
          Number.isInteger(response) && response >= 0 && response < buttons.length;
        finish(() => resolve(valid ? response : abortedResult));
      },
      (error: unknown) => {
        finish(() => reject(error));
      },
    );
  });
}
