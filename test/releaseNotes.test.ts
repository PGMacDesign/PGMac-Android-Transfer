import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildNotes, parseChecksums, type Asset } from '../scripts/release-notes.ts';

const hash = (c: string) => c.repeat(64);
const assets: Asset[] = [
  { name: 'pgmac-android-transfer_0.3.0_arm64.deb', sha256: hash('a') },
  { name: 'PGMac Android Transfer-0.3.0-universal.dmg', sha256: hash('b') },
  { name: 'pgmac-android-transfer_0.3.0_amd64.deb', sha256: hash('c') },
  { name: 'PGMac Android Transfer-0.3.0.AppImage', sha256: hash('d') },
  { name: 'PGMac Android Transfer-0.3.0-arm64.AppImage', sha256: hash('e') },
];
const checksumLines = (notes: string) => notes.split('\n').filter((l) => l.startsWith('SHA-256 ('));

// Exactly one line per asset, each naming that asset with its hash.
function expectOneLinePerAsset(notes: string, list: Asset[]) {
  const lines = checksumLines(notes);
  expect(lines).toHaveLength(list.length);
  for (const { name, sha256 } of list) {
    expect(lines.filter((l) => l === `SHA-256 (${name}): ${sha256}`)).toHaveLength(1);
  }
}

describe('buildNotes', () => {
  it('writes only the checksum lines when there are no notes yet', () => {
    const notes = buildNotes('', assets);
    expectOneLinePerAsset(notes, assets);
    expect(notes).toBe(`${checksumLines(notes).join('\n')}\n`);
  });

  it('sorts the lines by file name', () => {
    const names = checksumLines(buildNotes('', assets)).map((l) => l.slice(9, l.indexOf('):')));
    expect(names).toEqual(assets.map((a) => a.name).sort());
  });

  it("keeps the owner's text byte for byte and replaces earlier checksum lines", () => {
    const owner = '## What changed\n\n- Linux packages\n- A fix  \n\nThanks!';
    const existing = `${owner}\n\nSHA-256 (PGMac Android Transfer-0.2.9-universal.dmg): ${hash('f')}\n`;
    const notes = buildNotes(existing, assets);
    expect(notes.startsWith(`${owner}\n\n`)).toBe(true);
    expectOneLinePerAsset(notes, assets);
    expect(notes).not.toContain(hash('f'));
  });

  it('removes checksum lines wherever they sit, leaving the text around them alone', () => {
    const existing = `Intro\nSHA-256 (old.dmg): ${hash('f')}\nMiddle\nSHA-256 (old.deb): ${hash('0')}\nEnd`;
    const notes = buildNotes(existing, assets);
    expect(notes.startsWith('Intro\nMiddle\nEnd\n\n')).toBe(true);
    expectOneLinePerAsset(notes, assets);
  });

  it('keeps owner lines that only start like a checksum line', () => {
    const owner =
      'SHA-256 (Linux packages) can be checked with sha256sum.\nSHA-256 (x): not a hash';
    const notes = buildNotes(`${owner}\n\nSHA-256 (old.dmg): ${hash('f')}\r\n`, assets);
    expect(notes.startsWith(`${owner}\n\n`)).toBe(true);
    expect(notes).not.toContain(hash('f'));
    expect(buildNotes(notes, assets)).toBe(notes);
  });

  it('gives the same notes when run again over its own output', () => {
    for (const existing of [
      '',
      'Owner notes',
      'Owner notes\n\n\n',
      `Notes\n\nSHA-256 (x): ${hash('f')}`,
    ]) {
      const once = buildNotes(existing, assets);
      const twice = buildNotes(once, assets);
      expect(twice).toBe(once);
      expect(buildNotes(twice, assets)).toBe(once);
      expectOneLinePerAsset(twice, assets);
    }
  });

  it('replaces the lines when a re-run attaches rebuilt files', () => {
    const first = buildNotes('Owner notes', assets);
    const rebuilt = assets.map((a) => ({ ...a, sha256: hash('9') }));
    const second = buildNotes(first, rebuilt);
    expectOneLinePerAsset(second, rebuilt);
    expect(second).not.toContain(hash('a'));
    expect(second.startsWith('Owner notes\n\n')).toBe(true);
  });

  it("keeps the owner's CRLF line endings and still drops old checksum lines", () => {
    const owner = 'Line one\r\nLine two\r';
    const existing = `${owner}\n\r\nSHA-256 (old.dmg): ${hash('f')}\r\n`;
    const notes = buildNotes(existing, assets);
    expect(notes.startsWith(`${owner}\n\n`)).toBe(true);
    expect(notes).not.toContain(hash('f'));
    expectOneLinePerAsset(notes, assets);
    expect(buildNotes(notes, assets)).toBe(notes);
  });

  it('refuses an empty asset list or a name listed twice', () => {
    expect(() => buildNotes('Owner notes', [])).toThrow('No assets');
    expect(() => buildNotes('', [assets[0]!, { ...assets[0]!, sha256: hash('9') }])).toThrow(
      'listed twice',
    );
  });
});

describe('parseChecksums', () => {
  it('reads sha256sum output, names with spaces and binary-mode markers included', () => {
    const text = [
      `${hash('a')}  pgmac-android-transfer_0.3.0_arm64.deb`,
      `${hash('b')} *assets/PGMac Android Transfer-0.3.0-universal.dmg`,
      '',
    ].join('\n');
    expect(parseChecksums(text)).toEqual([
      { name: 'pgmac-android-transfer_0.3.0_arm64.deb', sha256: hash('a') },
      { name: 'PGMac Android Transfer-0.3.0-universal.dmg', sha256: hash('b') },
    ]);
  });

  it('throws on a line it cannot read instead of leaving an asset out', () => {
    expect(() => parseChecksums(`${hash('a')}  ok.deb\nnot a checksum`)).toThrow('Not a sha256sum');
    expect(() => parseChecksums(`\\${hash('a')}  odd\\nname.deb`)).toThrow('Not a sha256sum');
    expect(() => parseChecksums(`${hash('a').slice(1)}  short.deb`)).toThrow('Not a sha256sum');
  });
});

describe('release-notes command', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'release-notes-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const run = (...args: string[]) =>
    execFileSync(
      process.execPath,
      [path.resolve(import.meta.dirname, '../scripts/release-notes.ts'), ...args],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

  it('prints the new notes from a notes file and a sha256sum file', () => {
    const notesFile = path.join(dir, 'notes.md');
    const sumsFile = path.join(dir, 'sums.txt');
    writeFileSync(notesFile, `Owner notes\n\nSHA-256 (old.dmg): ${hash('f')}\n`);
    writeFileSync(sumsFile, assets.map((a) => `${a.sha256}  ${a.name}`).join('\n') + '\n');
    const out = run(notesFile, sumsFile);
    expect(out).toBe(buildNotes('Owner notes', assets));
    expectOneLinePerAsset(out, assets);
  });

  it('fails without both files', () => {
    expect(() => run()).toThrow(/Usage: node scripts\/release-notes\.ts/);
  });
});
