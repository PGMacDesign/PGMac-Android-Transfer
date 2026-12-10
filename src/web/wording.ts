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
  // ⌫ is the Mac delete key's glyph; other keyboards label that key Backspace.
  isMac(platform) ? `⌘${key}` : `Ctrl+${key === '⌫' ? 'Backspace' : key}`;

/** Body of the Move to Trash confirmation. Only macOS restores from the Trash in Finder. */
export const trashRestoreHint = (platform: Platform): string =>
  isMac(platform)
    ? 'You can restore them from the Trash in Finder.'
    : 'You can restore them from the Trash.';

/** The local disk's root in breadcrumbs: "Macintosh HD", or "/". */
export const diskRootName = (platform: Platform): string =>
  isMac(platform) ? 'Macintosh HD' : '/';

/** The local pane's icon: a MacBook only on macOS. */
export const computerIcon = (platform: Platform): string =>
  isMac(platform) ? 'laptop_mac' : 'computer';

/** A local shortcut's icon, swapping Mac-branded glyphs for generic ones off macOS. */
export const shortcutIcon = (platform: Platform, icon: string): string =>
  isMac(platform) ? icon : icon === 'desktop_mac' ? 'monitor' : icon;

/**
 * How the adb missing screen suggests installing adb. Off macOS the command downloads Google's
 * platform tools into ~/Android/Sdk, where the server already looks for adb, because older
 * distribution packages (Ubuntu 22.04, Debian 12) predate WiFi pairing. Google ships them for
 * x86_64 only, so arm64 machines are pointed at apt on releases new enough to pair. Debian and
 * Ubuntu build that adb without mDNS, which rules out QR pairing and discovery with it.
 */
export function adbInstall(platform: Platform): { how: string; cmd: string } {
  if (platform === 'other') {
    return {
      how: 'Download Google’s platform tools for your system and add the folder to your PATH:',
      cmd: 'https://developer.android.com/tools/releases/platform-tools',
    };
  }
  return isMac(platform)
    ? { how: 'Install it with Homebrew:', cmd: 'brew install android-platform-tools' }
    : {
        how: 'Download Google’s platform tools to ~/Android/Sdk, where the app finds them. On an ARM computer, use sudo apt install adb on Ubuntu 24.04 or later instead; it can’t pair by QR code, so pair with a code and connect as the README describes:',
        cmd: 'curl -fLO https://dl.google.com/android/repository/platform-tools-latest-linux.zip && mkdir -p ~/Android/Sdk && unzip -o platform-tools-latest-linux.zip -d ~/Android/Sdk',
      };
}

/** The local pane's subtitle: the OS name where it's known, then the home folder. */
export function computerSubtitle(platform: Platform, home: string): string {
  if (platform === 'darwin') return `macOS · ${home}`;
  if (platform === 'linux') return `Linux · ${home}`;
  return home;
}
