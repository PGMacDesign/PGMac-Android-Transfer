// Builds a GitHub Release's notes from the notes it already has and the checksums of the files
// being attached, so publishing a tag again replaces its checksum lines instead of adding more.
// The publish job runs this with the release's write token and without `npm ci`, so it imports
// only Node built-ins.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type Asset = { name: string; sha256: string };

// Notes saved from the GitHub web editor can end their lines with \r\n. Splitting on \n leaves
// the owner's \r in place, so a line holding only \r has to count as blank.
// Only the exact line `checksumLine` writes, so owner text that merely starts the same way stays.
const CHECKSUM_LINE = /^SHA-256 \(.+\): [0-9a-f]{64}\r?$/;
const BLANK_LINE = /^[ \t\r]*$/;

export function checksumLine({ name, sha256 }: Asset): string {
  return `SHA-256 (${name}): ${sha256}`;
}

/**
 * Parses `sha256sum` output. A line that doesn't parse throws rather than being skipped:
 * a missing checksum line would publish an asset nobody can verify. sha256sum escapes names
 * holding a backslash or newline with a leading `\`, which the pattern rejects for that reason.
 */
export function parseChecksums(text: string): Asset[] {
  const assets: Asset[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
    if (!match) throw new Error(`Not a sha256sum line: ${JSON.stringify(line)}`);
    assets.push({ name: path.basename(match[2]!), sha256: match[1]! });
  }
  return assets;
}

/**
 * The owner's text with every earlier checksum line removed, then one line per asset, sorted
 * by name so the same files always give the same notes. Trailing blank lines are dropped
 * before the checksum block goes on, or the blank separator would grow on every run.
 */
export function buildNotes(existing: string, assets: Asset[]): string {
  if (assets.length === 0) throw new Error('No assets to list');
  const names = assets.map((asset) => asset.name);
  const duplicate = names.find((name, i) => names.indexOf(name) !== i);
  if (duplicate !== undefined) throw new Error(`Asset listed twice: ${duplicate}`);

  const kept = existing.split('\n').filter((line) => !CHECKSUM_LINE.test(line));
  while (kept.length > 0 && BLANK_LINE.test(kept.at(-1)!)) kept.pop();

  const sorted = [...assets].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const block = sorted.map(checksumLine).join('\n');
  return kept.length > 0 ? `${kept.join('\n')}\n\n${block}\n` : `${block}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [notesFile, checksumsFile] = process.argv.slice(2);
  if (!notesFile || !checksumsFile) {
    console.error('Usage: node scripts/release-notes.ts <existing-notes-file> <sha256sum-file>');
    process.exit(2);
  }
  const notes = buildNotes(
    readFileSync(notesFile, 'utf8'),
    parseChecksums(readFileSync(checksumsFile, 'utf8')),
  );
  process.stdout.write(notes);
}
