import { createHash } from 'node:crypto';
import {
  access,
  constants,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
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
  swapInto,
  KeptCopyError,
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
      data: `#!/bin/sh\necho "Android Debug Bridge version 1.0.41"\necho "Version ${version}"\n`,
      mode: 0o100755,
      deflate: true,
    },
    { name: 'platform-tools/NOTICE.txt', data: 'Apache 2.0', deflate: true },
    { name: 'platform-tools/lib64/' },
    { name: 'platform-tools/lib64/libc++.so', data: 'lib' },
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
  it('unpacks stored and deflated files, folders and permissions', async () => {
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
  });

  it('refuses entries that would land outside the folder', async () => {
    for (const name of ['../escape', '/abs/file', 'a/../../b', 'a\\b']) {
      await expect(extractZip(makeZip([{ name, data: 'x' }]), dir)).rejects.toThrow(/Unsafe path/);
    }
    // Links aren't created at all, even ones that would stay inside.
    for (const target of ['../../etc/passwd', '/etc/passwd', 'adb']) {
      await expect(
        extractZip(makeZip([{ name: 'l', data: target, mode: 0o120777 }]), dir),
      ).rejects.toThrow(/Links in the zip are not supported/);
    }
    // A repeated name can't overwrite a file already written.
    await expect(
      extractZip(
        makeZip([
          { name: 'f', data: 'one' },
          { name: 'f', data: 'two' },
        ]),
        dir,
      ),
    ).rejects.toThrow(/EEXIST/);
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
    const otherPin = { ...pinFor(zip), bytes: other.length };
    await expect(downloadPlatformTools(serving(other), otherPin)).rejects.toThrow(/does not match/);
    await expect(
      downloadPlatformTools(serving(Buffer.concat([zip, Buffer.from('x')])), pinFor(zip)),
    ).rejects.toThrow(/larger than/);
    const same = Buffer.alloc(zip.length, 1);
    await expect(downloadPlatformTools(serving(same), pinFor(zip))).rejects.toThrow(
      /does not match/,
    );
  });

  it('refuses a failed request', async () => {
    const zip = toolsZip();
    await expect(downloadPlatformTools(serving(zip, undefined, 404), pinFor(zip))).rejects.toThrow(
      /HTTP 404/,
    );
    await expect(
      downloadPlatformTools(async () => Promise.reject(new Error('offline')), pinFor(zip)),
    ).rejects.toThrow(/offline/);
  });

  it('checks each redirect before following it, so other hosts are never contacted', async () => {
    const zip = toolsZip();
    const asked: string[] = [];
    const redirect = (to: string) =>
      ({ ok: false, status: 302, headers: new Headers({ location: to }) }) as unknown as Response;
    const chain = (hops: Record<string, string>) => async (url: string) => {
      asked.push(url);
      return hops[url] ? redirect(hops[url]) : serving(zip)();
    };
    const start = pinFor(zip).url;
    // Off Google and back again: the outside host is refused before it's asked.
    await expect(
      downloadPlatformTools(
        chain({ [start]: 'https://evil.example/x', 'https://evil.example/x': start }),
        pinFor(zip),
      ),
    ).rejects.toThrow(/isn't Google's/);
    expect(asked).toEqual([start]);
    // Plain HTTP is refused too, and Google's own hops are followed.
    asked.length = 0;
    await expect(
      downloadPlatformTools(chain({ [start]: 'http://dl.google.com/x' }), pinFor(zip)),
    ).rejects.toThrow(/isn't Google's/);
    asked.length = 0;
    const cdn = 'https://redirector.gvt1.com/edgedl/test.zip';
    expect((await downloadPlatformTools(chain({ [start]: cdn }), pinFor(zip))).equals(zip)).toBe(
      true,
    );
    expect(asked).toEqual([start, cdn]);
    // A loop stops.
    await expect(downloadPlatformTools(chain({ [start]: start }), pinFor(zip))).rejects.toThrow(
      /too many redirects/,
    );
  });
});

describe('installPlatformTools', () => {
  const target = () => path.join(dir, 'data', 'platform-tools-37.0.3');

  it('installs into the folder and returns its adb, leaving no staging folder', async () => {
    const zip = toolsZip();
    const adb = await installPlatformTools(target(), serving(zip), pinFor(zip));
    expect(adb).toBe(path.join(target(), 'adb'));
    await access(adb, constants.X_OK);
    expect(await readdir(path.dirname(target()))).toEqual(['platform-tools-37.0.3']);
  });

  it('always downloads, never running a copy already there', async () => {
    await mkdir(target(), { recursive: true });
    await writeFile(path.join(target(), 'adb'), '#!/bin/sh\necho "Android Debug Bridge"\n', {
      mode: 0o755,
    });
    const zip = toolsZip();
    const ran: string[] = [];
    let fetched = 0;
    const fetchOnce = async () => {
      fetched++;
      return serving(zip)();
    };
    await installPlatformTools(target(), fetchOnce, pinFor(zip), async (p) => {
      ran.push(p);
      return true;
    });
    expect(fetched).toBe(1);
    expect(ran).toHaveLength(1);
    expect(ran[0]).toContain('.install-');
    expect(await readFile(path.join(target(), 'adb'), 'utf8')).toContain('Version 37.0.3');
  });

  it('swapInto keeps the earlier copy, and says where, if it cannot be put back', async () => {
    const moves: string[] = [];
    const mv = async (from: string, to: string) => {
      moves.push(`${from}>${to}`);
      if (from === 'new' || from === 'aside') throw new Error('EIO');
    };
    await expect(swapInto('new', 'dir', 'aside', mv)).rejects.toThrow(/earlier copy is in aside\./);
    expect(moves).toEqual(['dir>aside', 'new>dir', 'aside>dir']);
    await expect(swapInto('new', 'dir', 'aside', mv)).rejects.toBeInstanceOf(KeptCopyError);
    // No earlier copy: nothing to keep, and the failure is plain.
    const none = async (from: string) => {
      if (from === 'dir') throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      throw new Error('EIO');
    };
    const err = await swapInto('new', 'dir', 'aside', none).catch((e: Error) => e);
    expect(err).not.toBeInstanceOf(KeptCopyError);
    expect((err as Error).message).toMatch(/Could not install platform tools/);
  });

  it('puts the earlier copy back if the new one cannot be moved into place', async () => {
    await mkdir(target(), { recursive: true });
    await writeFile(path.join(target(), 'adb'), 'old adb');
    const zip = toolsZip();
    // The probe removes the unpacked folder, so the move into place fails.
    const sabotage = async (p: string) => {
      await rm(path.dirname(p), { recursive: true, force: true });
      return true;
    };
    await expect(
      installPlatformTools(target(), serving(zip), pinFor(zip), sabotage),
    ).rejects.toThrow(/Could not install platform tools/);
    expect(await readFile(path.join(target(), 'adb'), 'utf8')).toBe('old adb');
    expect(await readdir(path.dirname(target()))).toEqual(['platform-tools-37.0.3']);
  });

  it('replaces a broken earlier copy only once the new one runs', async () => {
    await mkdir(target(), { recursive: true });
    await writeFile(path.join(target(), 'adb'), 'not a program');
    const zip = toolsZip();
    const adb = await installPlatformTools(target(), serving(zip), pinFor(zip));
    expect(await readFile(adb, 'utf8')).toContain('Android Debug Bridge');
    expect(await readdir(path.dirname(target()))).toEqual(['platform-tools-37.0.3']);
  });

  it("keeps an earlier copy when the download is wrong or its adb won't run", async () => {
    await mkdir(target(), { recursive: true });
    await writeFile(path.join(target(), 'adb'), 'old adb');
    const zip = toolsZip();
    await expect(
      installPlatformTools(target(), serving(Buffer.alloc(zip.length, 1)), pinFor(zip)),
    ).rejects.toThrow(/does not match/);
    await expect(
      installPlatformTools(target(), serving(zip), pinFor(zip), async () => false),
    ).rejects.toThrow(/doesn't run on this computer/);
    expect(await readFile(path.join(target(), 'adb'), 'utf8')).toBe('old adb');
    expect(await readdir(path.dirname(target()))).toEqual(['platform-tools-37.0.3']);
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
      '/home/u/.local/share/pgmac-android-transfer/platform-tools-37.0.3',
    );
    expect(platformToolsDir({ XDG_DATA_HOME: '/d' }, '/home/u')).toBe(
      '/d/pgmac-android-transfer/platform-tools-37.0.3',
    );
    expect(platformToolsDir({ XDG_DATA_HOME: 'rel' }, '/home/u')).toBe(
      '/home/u/.local/share/pgmac-android-transfer/platform-tools-37.0.3',
    );
  });
});
