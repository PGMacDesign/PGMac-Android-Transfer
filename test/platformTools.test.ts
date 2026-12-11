import { createHash } from 'node:crypto';
import {
  access,
  constants,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  downloadPlatformTools,
  extractZip,
  installPlatformTools,
  platformToolsAvailable,
  platformToolsDir,
} from '../src/server/platformTools.ts';

interface Entry {
  name: string;
  data?: string;
  mode?: number;
  deflate?: boolean;
  badCrc?: boolean;
}

/** A minimal zip writer: enough to build archives shaped like Google's. */
function makeZip(entries: Entry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const raw = Buffer.from(e.data ?? '');
    const body = e.deflate ? deflateRawSync(raw) : raw;
    const crc = e.badCrc ? (crc32(raw) ^ 1) >>> 0 : crc32(raw);
    const mode = e.mode ?? (e.name.endsWith('/') ? 0o040755 : 0o100644);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(e.deflate ? 8 : 0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(e.deflate ? 8 : 0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE((mode << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const toolsZip = (version = '37.0.3') =>
  makeZip([
    { name: 'platform-tools/' },
    {
      name: 'platform-tools/adb',
      data: `#!/bin/sh\necho "Version ${version}"\n`,
      mode: 0o100755,
      deflate: true,
    },
    { name: 'platform-tools/NOTICE.txt', data: 'Apache 2.0', deflate: true },
    { name: 'platform-tools/lib64/' },
    { name: 'platform-tools/lib64/libc++.so', data: 'lib' },
    { name: 'platform-tools/adb-link', data: 'adb', mode: 0o120777 },
  ]);

const pinFor = (buf: Buffer) => ({
  url: 'https://dl.google.com/android/repository/test.zip',
  bytes: buf.length,
  sha1: createHash('sha1').update(buf).digest('hex'),
});

/** A fetch answering with `buf` from `url`. */
const serving =
  (buf: Buffer, url = 'https://dl.google.com/android/repository/test.zip', status = 200) =>
  async () =>
    ({
      ok: status === 200,
      status,
      url,
      body: (async function* () {
        yield buf.subarray(0, 100);
        yield buf.subarray(100);
      })(),
    }) as unknown as Response;

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'pgmac-pt-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('extractZip', () => {
  it('unpacks stored and deflated files, folders, permissions and inner links', async () => {
    await extractZip(toolsZip(), dir);
    const adb = path.join(dir, 'platform-tools', 'adb');
    await access(adb, constants.X_OK);
    expect((await stat(adb)).mode & 0o777).toBe(0o755);
    expect(await readFile(path.join(dir, 'platform-tools', 'NOTICE.txt'), 'utf8')).toBe(
      'Apache 2.0',
    );
    expect(await readFile(path.join(dir, 'platform-tools', 'lib64', 'libc++.so'), 'utf8')).toBe(
      'lib',
    );
    const link = path.join(dir, 'platform-tools', 'adb-link');
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readlink(link)).toBe('adb');
  });

  it('refuses entries that would land outside the folder', async () => {
    for (const name of ['../escape', '/abs/file', 'a/../../b', 'a\\b']) {
      await expect(extractZip(makeZip([{ name, data: 'x' }]), dir)).rejects.toThrow(/Unsafe path/);
    }
    await expect(
      extractZip(makeZip([{ name: 'l', data: '../../etc/passwd', mode: 0o120777 }]), dir),
    ).rejects.toThrow(/Unsafe link/);
    await expect(
      extractZip(makeZip([{ name: 'l', data: '/etc/passwd', mode: 0o120777 }]), dir),
    ).rejects.toThrow(/Unsafe link/);
  });

  it('refuses a damaged file or something that is not a zip', async () => {
    await expect(
      extractZip(makeZip([{ name: 'f', data: 'abc', badCrc: true }]), dir),
    ).rejects.toThrow(/Corrupt file/);
    await expect(extractZip(Buffer.from('not a zip at all, just text'), dir)).rejects.toThrow(
      /Not a zip/,
    );
  });
});

describe('downloadPlatformTools', () => {
  it('returns the file when its size and SHA-1 match the published ones', async () => {
    const zip = toolsZip();
    expect((await downloadPlatformTools(serving(zip), pinFor(zip))).equals(zip)).toBe(true);
  });

  it('refuses a file that differs from the published one', async () => {
    const zip = toolsZip();
    const other = toolsZip('99.9.9');
    await expect(downloadPlatformTools(serving(other), pinFor(zip))).rejects.toThrow(
      /does not match|larger than/,
    );
    const same = Buffer.alloc(zip.length, 1);
    await expect(downloadPlatformTools(serving(same), pinFor(zip))).rejects.toThrow(
      /does not match/,
    );
  });

  it('refuses a redirect away from Google and a failed request', async () => {
    const zip = toolsZip();
    await expect(
      downloadPlatformTools(serving(zip, 'https://evil.example/zip'), pinFor(zip)),
    ).rejects.toThrow(/isn't Google's/);
    await expect(downloadPlatformTools(serving(zip, undefined, 404), pinFor(zip))).rejects.toThrow(
      /HTTP 404/,
    );
    await expect(
      downloadPlatformTools(async () => Promise.reject(new Error('offline')), pinFor(zip)),
    ).rejects.toThrow(/offline/);
  });
});

describe('installPlatformTools', () => {
  it('installs into the folder, replacing an earlier copy, and returns its adb', async () => {
    const target = path.join(dir, 'data', 'platform-tools');
    await mkdir(target, { recursive: true });
    await writeFile(path.join(target, 'stale'), 'old');
    const zip = toolsZip();
    const adb = await installPlatformTools(target, serving(zip), pinFor(zip));
    expect(adb).toBe(path.join(target, 'adb'));
    await access(adb, constants.X_OK);
    await expect(access(path.join(target, 'stale'))).rejects.toThrow();
    // No staging folder is left beside it.
    expect(await readdir(path.dirname(target))).toEqual(['platform-tools']);
  });

  it('keeps an earlier copy when the download is wrong', async () => {
    const target = path.join(dir, 'data', 'platform-tools');
    await mkdir(target, { recursive: true });
    await writeFile(path.join(target, 'adb'), 'old adb');
    const zip = toolsZip();
    await expect(
      installPlatformTools(target, serving(Buffer.alloc(zip.length, 1)), pinFor(zip)),
    ).rejects.toThrow();
    expect(await readFile(path.join(target, 'adb'), 'utf8')).toBe('old adb');
  });
});

describe('where and when', () => {
  it('is offered on Linux x64 only', () => {
    expect(platformToolsAvailable('linux', 'x64')).toBe(true);
    expect(platformToolsAvailable('linux', 'arm64')).toBe(false);
    expect(platformToolsAvailable('darwin', 'x64')).toBe(false);
  });

  it('goes in the XDG data folder, ignoring a relative XDG_DATA_HOME', () => {
    expect(platformToolsDir({}, '/home/u')).toBe(
      '/home/u/.local/share/pgmac-android-transfer/platform-tools',
    );
    expect(platformToolsDir({ XDG_DATA_HOME: '/d' }, '/home/u')).toBe(
      '/d/pgmac-android-transfer/platform-tools',
    );
    expect(platformToolsDir({ XDG_DATA_HOME: 'rel' }, '/home/u')).toBe(
      '/home/u/.local/share/pgmac-android-transfer/platform-tools',
    );
  });
});
