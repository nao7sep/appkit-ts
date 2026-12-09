import type { MenuItemConstructorOptions } from "electron";

export interface ApplicationMenuLabels {
  readonly appName?: string;
  readonly about?: string;
  readonly settings?: string;
  readonly services?: string;
  readonly hide?: string;
  readonly hideOthers?: string;
  readonly showAll?: string;
  readonly quit?: string;
  readonly file?: string;
  readonly closeWindow?: string;
  readonly exit?: string;
  readonly edit?: string;
  readonly undo?: string;
  readonly redo?: string;
  readonly cut?: string;
  readonly copy?: string;
  readonly paste?: string;
  readonly pasteAndMatchStyle?: string;
  readonly delete?: string;
  readonly selectAll?: string;
  readonly speech?: string;
  readonly startSpeaking?: string;
  readonly stopSpeaking?: string;
  readonly view?: string;
  readonly reload?: string;
  readonly forceReload?: string;
  readonly toggleDevTools?: string;
  readonly resetZoom?: string;
  readonly zoomIn?: string;
  readonly zoomOut?: string;
  readonly toggleFullScreen?: string;
  readonly window?: string;
  readonly minimize?: string;
  readonly zoom?: string;
  readonly front?: string;
  readonly help?: string;
}

export interface ApplicationMenuOptions {
  readonly platform?: NodeJS.Platform;
  readonly labels: ApplicationMenuLabels;
  readonly onAbout?: () => void;
  readonly onSettings?: () => void;
  /** Disable About and Settings items while a modal dialog is open. Default: false. */
  readonly modalOpen?: boolean;
  /** Include a File menu (Close Window on macOS, Exit on Windows/Linux). Default: true. */
  readonly includeFileMenu?: boolean;
  /** Include reload / forceReload / toggleDevTools items in View. Default: false. */
  readonly includeDevViewItems?: boolean;
  /** Include an empty Help menu slot (avoids Electron's default external help link). Default: false. */
  readonly includeHelpMenu?: boolean;
  readonly extraAppItems?: readonly MenuItemConstructorOptions[];
  readonly extraViewItems?: readonly MenuItemConstructorOptions[];
}

function labeledRole(
  role: NonNullable<MenuItemConstructorOptions["role"]>,
  label?: string,
): MenuItemConstructorOptions {
  return label !== undefined ? { role, label } : { role };
}

/**
 * Build a localized Electron application menu template using standard platform
 * roles with optional About/Settings callbacks and modal-open gating.
 */
export function buildApplicationMenuTemplate(
  options: ApplicationMenuOptions,
): MenuItemConstructorOptions[] {
  const {
    platform = process.platform,
    labels,
    onAbout,
    onSettings,
    modalOpen = false,
    includeFileMenu = true,
    includeDevViewItems = false,
    includeHelpMenu = false,
    extraAppItems = [],
    extraViewItems = [],
  } = options;

  const isMac = platform === "darwin";
  const template: MenuItemConstructorOptions[] = [];

  if (isMac) {
    const appSubmenu: MenuItemConstructorOptions[] = [];

    if (onAbout) {
      appSubmenu.push({
        id: "app-about",
        label: labels.about ?? (labels.appName ? `About ${labels.appName}` : "About"),
        enabled: !modalOpen,
        click: onAbout,
      });
    }
    if (onSettings) {
      appSubmenu.push({
        id: "app-settings",
        label: labels.settings ?? "Settings…",
        accelerator: "Command+,",
        enabled: !modalOpen,
        click: onSettings,
      });
    }
    if (extraAppItems.length > 0) {
      appSubmenu.push(...extraAppItems);
    }
    if (appSubmenu.length > 0) {
      appSubmenu.push({ type: "separator" });
    }

    appSubmenu.push(
      labeledRole("services", labels.services),
      { type: "separator" },
      labeledRole("hide", labels.hide),
      labeledRole("hideOthers", labels.hideOthers),
      labeledRole("unhide", labels.showAll),
      { type: "separator" },
      labeledRole("quit", labels.quit),
    );

    template.push({
      role: "appMenu",
      ...(labels.appName ? { label: labels.appName } : {}),
      submenu: appSubmenu,
    });
  }

  if (includeFileMenu) {
    const fileSubmenu: MenuItemConstructorOptions[] = [];
    if (!isMac && onSettings) {
      fileSubmenu.push({
        id: "app-settings",
        label: labels.settings ?? "Settings…",
        accelerator: "Ctrl+,",
        enabled: !modalOpen,
        click: onSettings,
      });
      fileSubmenu.push({ type: "separator" });
    }
    fileSubmenu.push(
      isMac
        ? labeledRole("close", labels.closeWindow)
        : labeledRole("quit", labels.exit ?? labels.quit),
    );
    template.push({
      role: "fileMenu",
      ...(labels.file ? { label: labels.file } : {}),
      submenu: fileSubmenu,
    });
  }

  const editSubmenu: MenuItemConstructorOptions[] = [
    labeledRole("undo", labels.undo),
    labeledRole("redo", labels.redo),
    { type: "separator" },
    labeledRole("cut", labels.cut),
    labeledRole("copy", labels.copy),
    labeledRole("paste", labels.paste),
  ];

  if (isMac) {
    editSubmenu.push(
      labeledRole("pasteAndMatchStyle", labels.pasteAndMatchStyle),
      labeledRole("delete", labels.delete),
      labeledRole("selectAll", labels.selectAll),
      { type: "separator" },
      {
        label: labels.speech ?? "Speech",
        submenu: [
          labeledRole("startSpeaking", labels.startSpeaking),
          labeledRole("stopSpeaking", labels.stopSpeaking),
        ],
      },
    );
  } else {
    editSubmenu.push(
      labeledRole("delete", labels.delete),
      { type: "separator" },
      labeledRole("selectAll", labels.selectAll),
    );
  }

  template.push({
    role: "editMenu",
    ...(labels.edit ? { label: labels.edit } : {}),
    submenu: editSubmenu,
  });

  const viewSubmenu: MenuItemConstructorOptions[] = [];
  if (includeDevViewItems) {
    viewSubmenu.push(
      labeledRole("reload", labels.reload),
      labeledRole("forceReload", labels.forceReload),
      labeledRole("toggleDevTools", labels.toggleDevTools),
      { type: "separator" },
    );
  }
  viewSubmenu.push(
    labeledRole("resetZoom", labels.resetZoom),
    labeledRole("zoomIn", labels.zoomIn),
    labeledRole("zoomOut", labels.zoomOut),
    { type: "separator" },
    labeledRole("togglefullscreen", labels.toggleFullScreen),
  );
  if (extraViewItems.length > 0) {
    viewSubmenu.push({ type: "separator" }, ...extraViewItems);
  }

  template.push({
    role: "viewMenu",
    ...(labels.view ? { label: labels.view } : {}),
    submenu: viewSubmenu,
  });

  const windowSubmenu: MenuItemConstructorOptions[] = [
    labeledRole("minimize", labels.minimize),
    ...(isMac
      ? [
          labeledRole("zoom", labels.zoom),
          { type: "separator" } as MenuItemConstructorOptions,
          labeledRole("front", labels.front),
        ]
      : [labeledRole("close", labels.closeWindow)]),
  ];

  template.push({
    role: "windowMenu",
    ...(labels.window ? { label: labels.window } : {}),
    submenu: windowSubmenu,
  });

  if (includeHelpMenu || (!isMac && onAbout)) {
    const helpSubmenu: MenuItemConstructorOptions[] = [];
    if (!isMac && onAbout) {
      helpSubmenu.push({
        id: "app-about",
        label: labels.about ?? (labels.appName ? `About ${labels.appName}` : "About"),
        enabled: !modalOpen,
        click: onAbout,
      });
    }
    template.push({
      role: "help",
      ...(labels.help ? { label: labels.help } : {}),
      submenu: helpSubmenu,
    });
  }

  return template;
}
