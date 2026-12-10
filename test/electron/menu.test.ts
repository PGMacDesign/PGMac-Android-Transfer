import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { HELP_LABEL, HELP_URL, SHOW_LOGS_LABEL, appMenuTemplate } from '../../electron/menu.ts';

const submenu = (menu: MenuItemConstructorOptions[], label: string) => {
  const top = menu.find((m) => m.label === label);
  return (top?.submenu ?? []) as MenuItemConstructorOptions[];
};
const roles = (items: MenuItemConstructorOptions[]) =>
  items.filter((i) => i.type !== 'separator').map((i) => i.role);

const build = (
  isPackaged: boolean,
  openExternal = vi.fn(),
  showLogs = vi.fn(),
  platform = 'darwin',
) =>
  appMenuTemplate({
    appName: 'PGMac Android Transfer',
    platform,
    isPackaged,
    openExternal,
    showLogs,
  });

const linux = (isPackaged = true, openExternal = vi.fn(), showLogs = vi.fn()) =>
  build(isPackaged, openExternal, showLogs, 'linux');

/** Every role anywhere in the template, top-level menus included. */
const allRoles = (items: MenuItemConstructorOptions[]): string[] =>
  items.flatMap((i) => [
    ...(i.role ? [i.role] : []),
    ...(Array.isArray(i.submenu) ? allRoles(i.submenu) : []),
  ]);

const MAC_ONLY_ROLES = ['hide', 'hideOthers', 'unhide', 'front', 'window', 'minimize', 'zoom'];

describe('appMenuTemplate on macOS', () => {
  it('has the app, Edit, View, Window and Help menus in order', () => {
    expect(build(true).map((m) => m.label)).toEqual([
      'PGMac Android Transfer',
      'Edit',
      'View',
      'Window',
      'Help',
    ]);
    expect(build(true).map((m) => m.role)).toEqual([
      undefined,
      undefined,
      undefined,
      'window',
      'help',
    ]);
  });

  it('builds the app, Edit and Window menus from roles', () => {
    const menu = build(true);
    expect(roles(submenu(menu, 'PGMac Android Transfer'))).toEqual([
      'about',
      'hide',
      'hideOthers',
      'unhide',
      'quit',
    ]);
    expect(roles(submenu(menu, 'Edit'))).toEqual([
      'undo',
      'redo',
      'cut',
      'copy',
      'paste',
      'selectAll',
    ]);
    expect(roles(submenu(menu, 'Window'))).toEqual(['minimize', 'zoom', 'close', 'front']);
  });

  it('offers developer tools only when not packaged', () => {
    const rest = ['resetZoom', 'zoomIn', 'zoomOut', 'togglefullscreen'];
    expect(roles(submenu(build(false), 'View'))).toEqual(['reload', 'toggleDevTools', ...rest]);
    expect(roles(submenu(build(true), 'View'))).toEqual(['reload', ...rest]);
  });

  it('opens the README on GitHub from Help', () => {
    const openExternal = vi.fn();
    const [item] = submenu(build(true, openExternal), 'Help');
    expect(item?.label).toBe(HELP_LABEL);
    (item?.click as () => void)();
    expect(openExternal).toHaveBeenCalledWith(HELP_URL);
    expect(HELP_URL).toBe('https://github.com/PGMacDesign/PGMac-Android-Transfer#readme');
  });

  it('shows the log file from Help', () => {
    const showLogs = vi.fn();
    const items = submenu(build(true, vi.fn(), showLogs), 'Help');
    const item = items.find((i) => i.label === SHOW_LOGS_LABEL);
    expect(SHOW_LOGS_LABEL).toBe('Show Logs');
    (item?.click as () => void)();
    expect(showLogs).toHaveBeenCalledOnce();
  });

  it('keeps About in the app menu, not in Help', () => {
    const help = submenu(build(true), 'Help');
    expect(help.map((i) => i.label ?? i.type)).toEqual([HELP_LABEL, 'separator', SHOW_LOGS_LABEL]);
  });
});

describe('appMenuTemplate on Linux', () => {
  it('has File, Edit, View and Help menus in order, and no app or Window menu', () => {
    expect(linux().map((m) => m.label)).toEqual(['File', 'Edit', 'View', 'Help']);
  });

  it('has no Mac-only roles anywhere', () => {
    const roles = allRoles(linux(false));
    for (const role of MAC_ONLY_ROLES) expect(roles).not.toContain(role);
  });

  it('quits from File', () => {
    expect(roles(submenu(linux(), 'File'))).toEqual(['close', 'quit']);
  });

  it('keeps the Edit and View menus as on macOS', () => {
    for (const packaged of [true, false]) {
      expect(submenu(linux(packaged), 'Edit')).toEqual(submenu(build(packaged), 'Edit'));
      expect(submenu(linux(packaged), 'View')).toEqual(submenu(build(packaged), 'View'));
    }
  });

  it('keeps the README and logs in Help and adds About at the end', () => {
    const openExternal = vi.fn();
    const showLogs = vi.fn();
    const items = submenu(linux(true, openExternal, showLogs), 'Help');
    expect(items.map((i) => i.label ?? i.role ?? i.type)).toEqual([
      HELP_LABEL,
      'separator',
      SHOW_LOGS_LABEL,
      'separator',
      'about',
    ]);
    (items[0]?.click as () => void)();
    expect(openExternal).toHaveBeenCalledWith(HELP_URL);
    (items[2]?.click as () => void)();
    expect(showLogs).toHaveBeenCalledOnce();
  });

  it('treats any platform other than macOS like Linux', () => {
    const win = build(true, vi.fn(), vi.fn(), 'win32');
    expect(win.map((m) => m.label)).toEqual(['File', 'Edit', 'View', 'Help']);
  });
});
