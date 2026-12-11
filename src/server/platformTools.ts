import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';
import { HttpError } from './errors.ts';

/**
 * Google's Android SDK Platform Tools for Linux x64, pinned to a stable release. The size and
 * SHA-1 are the ones Google publishes for this file in its SDK repository manifest
 * (repository2-3.xml); the newest Linux build there is a preview under a different license.
 * Linux distributions' own adb packages are often too old to pair over WiFi and are built
 * without mDNS, and Google ships no arm64 build, so this is offered on Linux x64 only.
 */
export const PLATFORM_TOOLS = {
  version: '37.0.3',
  url: 'https://dl.google.com/android/repository/platform-tools_r37.0.3-linux.zip',
  bytes: 9_571_024,
  sha1: 'e1579b288a7ae4e9bc28dedec6a154d78b3c04ed',
  licenseUrl: 'https://developer.android.com/studio/terms',
} as const;

export const platformToolsAvailable = (
  platform: NodeJS.Platform = process.platform,
  arch: string = os.arch(),
) => platform === 'linux' && arch === 'x64';

/**
 * The app's own folder for the download: not ~/Android/Sdk, which Android Studio manages and
 * may update or remove. Shared by browser mode and the desktop app.
 */
export function platformToolsDir(env: NodeJS.ProcessEnv = process.env, home = os.homedir()) {
  const data =
    env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME)
      ? env.XDG_DATA_HOME
      : path.join(home, '.local', 'share');
  return path.join(data, 'pgmac-android-transfer', 'platform-tools');
}

type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;

/** Downloads the pinned zip and checks it is exactly the file Google published. */
export async function downloadPlatformTools(
  fetchFn: Fetch = fetch,
  pin: { url: string; bytes: number; sha1: string } = PLATFORM_TOOLS,
  timeoutMs = 120_000,
): Promise<Buffer> {
  const signal = AbortSignal.timeout(timeoutMs);
  let res: Response;
  try {
    res = await fetchFn(pin.url, { signal });
  } catch (err) {
    throw new HttpError(502, `Could not download platform tools: ${(err as Error).message}`);
  }
  if (!res.ok || !res.body) {
    throw new HttpError(502, `Could not download platform tools (HTTP ${res.status}).`);
  }
  // Redirects are followed, but only to Google's own download hosts.
  const host = new URL(res.url || pin.url).hostname;
  if (!(host === 'dl.google.com' || host.endsWith('.google.com') || host.endsWith('.gvt1.com'))) {
    throw new HttpError(502, `The download was redirected to ${host}, which isn't Google's.`);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > pin.bytes) {
      throw new HttpError(502, 'The download is larger than the published file.');
    }
    chunks.push(Buffer.from(chunk));
  }
  const buf = Buffer.concat(chunks);
  const sha1 = createHash('sha1').update(buf).digest('hex');
  if (buf.length !== pin.bytes || sha1 !== pin.sha1) {
    throw new HttpError(502, 'The download does not match the file Google published. Try again.');
  }
  return buf;
}

const S_IFMT = 0o170000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;

/** A zip entry name that stays inside the destination: relative, no `..`, no NUL. */
function safeName(name: string): string {
  if (!name || name.includes('\0') || name.includes('\\') || path.posix.isAbsolute(name)) {
    throw new Error(`Unsafe path in zip: ${JSON.stringify(name)}`);
  }
  const parts = name.split('/').filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..')) throw new Error(`Unsafe path in zip: ${JSON.stringify(name)}`);
  return parts.join('/');
}

/**
 * Extracts a zip held in memory into `dest`, keeping Unix permissions (adb must stay
 * executable) and symlinks that point inside the archive. Stored and deflated entries only,
 * with each entry's CRC checked; enough for Google's platform-tools zip.
 */
export async function extractZip(buf: Buffer, dest: string): Promise<void> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a zip file.');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || p === 0xffffffff) throw new Error('Zip64 archives are not supported.');
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Corrupt zip directory.');
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const mode = buf.readUInt32LE(p + 38) >>> 16;
    const local = buf.readUInt32LE(p + 42);
    const rawName = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;

    const name = safeName(rawName);
    const target = path.join(dest, name);
    const isDir = rawName.endsWith('/') || (mode & S_IFMT) === S_IFDIR;
    if (isDir) {
      await mkdir(target, { recursive: true });
      continue;
    }
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error('Corrupt zip entry.');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + compSize);
    const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw) : null;
    if (!data) throw new Error(`Unsupported compression in zip: ${method}`);
    if (data.length !== size || crc32(data) !== crc)
      throw new Error(`Corrupt file in zip: ${name}`);
    await mkdir(path.dirname(target), { recursive: true });
    if ((mode & S_IFMT) === S_IFLNK) {
      const link = data.toString('utf8');
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(name), link));
      if (path.posix.isAbsolute(link) || resolved.startsWith('..')) {
        throw new Error(`Unsafe link in zip: ${name}`);
      }
      await symlink(link, target);
      continue;
    }
    await writeFile(target, data);
    await chmod(target, mode & 0o777 || 0o644);
  }
}

/**
 * Downloads, checks and unpacks platform tools into `dir` (replacing an earlier copy there),
 * and returns the path of its adb. The new copy is unpacked beside `dir` first, so a failed
 * download or unpack leaves any earlier copy in place.
 */
export async function installPlatformTools(
  dir: string,
  fetchFn: Fetch = fetch,
  pin: { url: string; bytes: number; sha1: string } = PLATFORM_TOOLS,
): Promise<string> {
  const zip = await downloadPlatformTools(fetchFn, pin);
  const parent = path.dirname(dir);
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(path.join(parent, '.install-'));
  try {
    await extractZip(zip, staging);
    // Google's zip holds a single platform-tools/ folder.
    const unpacked = path.join(staging, 'platform-tools');
    await rm(dir, { recursive: true, force: true });
    await rename(unpacked, dir);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(500, `Could not unpack platform tools: ${(err as Error).message}`);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return path.join(dir, 'adb');
}
