import { describe, expect, it } from 'vitest';
import {
  adbInstall,
  shortcutIcon,
  computerIcon,
  computerName,
  computerSubtitle,
  fileManagerName,
  shortcutHint,
  thisComputer,
  thisComputerTitle,
  trashRestoreHint,
} from '../../src/web/wording.ts';

describe('platform wording', () => {
  it('keeps the macOS wording', () => {
    expect(computerName('darwin')).toBe('Mac');
    expect(thisComputerTitle('darwin')).toBe('This Mac');
    expect(thisComputer('darwin')).toBe('this Mac');
    expect(fileManagerName('darwin')).toBe('Finder');
    expect(shortcutHint('darwin', '→')).toBe('⌘→');
    expect(shortcutHint('darwin', '⌫')).toBe('⌘⌫');
    expect(shortcutHint('linux', '⌫')).toBe('Ctrl+Backspace');
    expect(trashRestoreHint('darwin')).toBe('You can restore them from the Trash in Finder.');
    expect(computerSubtitle('darwin', '/Users/x')).toBe('macOS · /Users/x');
  });

  it('names the computer, Files and Ctrl on Linux', () => {
    expect(computerName('linux')).toBe('Computer');
    expect(thisComputerTitle('linux')).toBe('This Computer');
    expect(thisComputer('linux')).toBe('this computer');
    expect(fileManagerName('linux')).toBe('Files');
    expect(shortcutHint('linux', '→')).toBe('Ctrl+→');
    expect(shortcutHint('linux', '↑')).toBe('Ctrl+↑');
    expect(trashRestoreHint('linux')).toBe('You can restore them from the Trash.');
    expect(computerSubtitle('linux', '/home/x')).toBe('Linux · /home/x');
  });

  it('uses the generic wording on other platforms, without guessing an OS name', () => {
    expect(thisComputerTitle('other')).toBe('This Computer');
    expect(fileManagerName('other')).toBe('Files');
    expect(shortcutHint('other', '←')).toBe('Ctrl+←');
    expect(trashRestoreHint('other')).toBe('You can restore them from the Trash.');
    expect(computerSubtitle('other', 'C:\\Users\\x')).toBe('C:\\Users\\x');
  });
});

describe('computerIcon and adbInstall', () => {
  it('shows a MacBook and Homebrew only on macOS', () => {
    expect(computerIcon('darwin')).toBe('laptop_mac');
    expect(computerIcon('linux')).toBe('computer');
    expect(adbInstall('darwin').cmd).toBe('brew install android-platform-tools');
    // The download lands where the server's adb lookup already checks (~/Android/Sdk).
    expect(adbInstall('linux').cmd).toContain('platform-tools-latest-linux.zip');
    expect(adbInstall('linux').cmd).toContain('-d ~/Android/Sdk');
    expect(adbInstall('linux').how).toContain('Ubuntu 24.04');
    // Ubuntu's adb has no mDNS, so the hint must not offer it as a QR-capable equal.
    expect(adbInstall('linux').how).toContain('can’t pair by QR code');
    expect(adbInstall('linux').how).not.toContain('Homebrew');
  });
});

describe('shortcutIcon and adbInstall on other platforms', () => {
  it('swaps the Mac desktop glyph off macOS only', () => {
    expect(shortcutIcon('darwin', 'desktop_mac')).toBe('desktop_mac');
    expect(shortcutIcon('linux', 'desktop_mac')).toBe('monitor');
    expect(shortcutIcon('linux', 'download')).toBe('download');
  });
  it('gives platforms without a known package manager the download page', () => {
    expect(adbInstall('other').cmd).toBe(
      'https://developer.android.com/tools/releases/platform-tools',
    );
    expect(adbInstall('other').how).not.toMatch(/apt|Homebrew/);
  });
});
