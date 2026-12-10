// A type-only import: erased at runtime, so this module loads without Electron for Vitest.
import type { MenuItemConstructorOptions } from 'electron';

export const HELP_URL = 'https://github.com/PGMacDesign/PGMac-Android-Transfer#readme';
export const HELP_LABEL = 'PGMac Android Transfer on GitHub';
export const SHOW_LOGS_LABEL = 'Show Logs';

export interface MenuOptions {
  appName: string;
  /** `process.platform`. Only macOS gets the application menu and the Window menu. */
  platform: string;
  /** Developer tools are for development runs only, not the shipped app. */
  isPackaged: boolean;
  openExternal: (url: string) => void;
  /** Reveals the app's log file in the file manager. */
  showLogs: () => void;
}

/**
 * The menu bar, built from roles so the system supplies labels and shortcuts. macOS gets the
 * application menu and a Window menu. Elsewhere Electron draws the menu inside the window and
 * the Mac-only roles (hide, hideOthers, unhide, front) do nothing, so the template follows the
 * Linux layout instead: File > Quit, and About under Help.
 */
export function appMenuTemplate(opts: MenuOptions): MenuItemConstructorOptions[] {
  const view: MenuItemConstructorOptions[] = [{ role: 'reload' }];
  if (!opts.isPackaged) view.push({ role: 'toggleDevTools' });
  view.push(
    { type: 'separator' },
    { role: 'resetZoom' },
    { role: 'zoomIn' },
    { role: 'zoomOut' },
    { type: 'separator' },
    { role: 'togglefullscreen' },
  );
  const edit: MenuItemConstructorOptions = {
    label: 'Edit',
    submenu: [
      { role: 'undo' },
      { role: 'redo' },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'selectAll' },
    ],
  };
  const helpItems: MenuItemConstructorOptions[] = [
    { label: HELP_LABEL, click: () => opts.openExternal(HELP_URL) },
    { type: 'separator' },
    { label: SHOW_LOGS_LABEL, click: () => opts.showLogs() },
  ];
  if (opts.platform !== 'darwin') {
    return [
      // Close keeps Ctrl+W, which the Window menu carried; on Linux it asks to quit like the
      // title bar button does.
      { label: 'File', submenu: [{ role: 'close' }, { type: 'separator' }, { role: 'quit' }] },
      edit,
      { label: 'View', submenu: view },
      {
        label: 'Help',
        role: 'help',
        submenu: [...helpItems, { type: 'separator' }, { role: 'about' }],
      },
    ];
  }
  return [
    {
      label: opts.appName,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    edit,
    { label: 'View', submenu: view },
    {
      label: 'Window',
      role: 'window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { role: 'close' },
        { type: 'separator' },
        { role: 'front' },
      ],
    },
    {
      label: 'Help',
      role: 'help',
      submenu: helpItems,
    },
  ];
}
