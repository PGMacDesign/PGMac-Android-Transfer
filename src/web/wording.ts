import type { Platform } from '../shared/protocol.ts';

// Labels name the local machine, its file manager and its shortcut modifier the way the
// server's platform does: Linux has no Finder and isn't a Mac. Anything that isn't macOS gets
// the generic wording, as `revealLabel` already does.
const isMac = (platform: Platform): boolean => platform === 'darwin';

/** The local machine as a name in labels and routes: "Mac", or "Computer". */
export const computerName = (platform: Platform): string => (isMac(platform) ? 'Mac' : 'Computer');

/** The local pane's title and the conflict dialog's side name: "This Mac", or "This Computer". */
export const thisComputerTitle = (platform: Platform): string => `This ${computerName(platform)}`;

/** The local machine mid-sentence: "this Mac", or "this computer". */
export const thisComputer = (platform: Platform): string =>
  isMac(platform) ? 'this Mac' : 'this computer';

/** Where dropped files come from: "Finder", or "Files" (the usual Linux file manager name). */
export const fileManagerName = (platform: Platform): string =>
  isMac(platform) ? 'Finder' : 'Files';

/**
 * A keyboard shortcut hint for the primary modifier plus `key`: "⌘→", or "Ctrl+→". The key
 * handlers accept either modifier on every platform, so only the hint differs.
 */
export const shortcutHint = (platform: Platform, key: string): string =>
  isMac(platform) ? `⌘${key}` : `Ctrl+${key}`;

/** Body of the Move to Trash confirmation. Only macOS restores from the Trash in Finder. */
export const trashRestoreHint = (platform: Platform): string =>
  isMac(platform)
    ? 'You can restore them from the Trash in Finder.'
    : 'You can restore them from the Trash.';

/** The local pane's subtitle: the OS name where it's known, then the home folder. */
export function computerSubtitle(platform: Platform, home: string): string {
  if (platform === 'darwin') return `macOS · ${home}`;
  if (platform === 'linux') return `Linux · ${home}`;
  return home;
}
