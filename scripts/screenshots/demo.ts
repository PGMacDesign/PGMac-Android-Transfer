import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, open, rm, utimes } from 'node:fs/promises';
import path from 'node:path';
import { Adb, type ExecOptions, type ExecResult } from '../../src/server/adb/adb.ts';
import type { MdnsService } from '../../src/server/adb/parse.ts';
import { buildApp, type App } from '../../src/server/app.ts';
import { VolumeMonitor } from '../../src/server/fs/volumes.ts';
import { StateStore } from '../../src/server/stateStore.ts';
import type {
  RunHandle,
  RunHooks,
  TransferRunner,
  TransferSpec,
} from '../../src/server/transfers/queue.ts';

/**
 * Everything the screenshots show comes from here: a made-up phone and a throwaway home
 * folder. Nothing reads the real home folder, saved settings, mounted volumes or adb, so a
 * screenshot can't show a real file name, path, device or address.
 */

/** RFC 5737 documentation address, so it can never be someone's real phone. */
export const DEMO_SERIAL = '192.0.2.10:37115';
export const DEMO_MODEL = 'Pixel 9';
const DEMO_ANDROID_VERSION = '16';

/** Parent of the demo home folder. */
export const DEMO_TMP = '/tmp';

/** Shown as the computer's free space, in place of the real disk's. */
export const DEMO_MAC_STORAGE = { freeBytes: 612 * 1024 ** 3, totalBytes: 1024 ** 4 };

const DAY = 86_400_000;
/** Fixed dates keep the screenshots identical between runs. */
const BASE = Date.UTC(2026, 10, 28, 17, 30);
const MB = 1024 * 1024;

export interface DemoFile {
  /** Path relative to the side's root. A trailing slash makes a folder. */
  path: string;
  size?: number;
  daysAgo?: number;
}

const camera = [
  ['PXL_20261128_173012345.jpg', 4.1, 0],
  ['PXL_20261128_172955120.jpg', 3.8, 0],
  ['PXL_20261127_091544002.mp4', 212, 1],
  ['PXL_20261126_183020771.jpg', 5.2, 2],
  ['PXL_20261126_182901433.jpg', 4.6, 2],
  ['PXL_20261124_120412908.jpg', 3.3, 4],
  ['PXL_20261121_164733561.mp4', 88, 7],
  ['PXL_20261121_164020117.jpg', 4.9, 7],
  ['PXL_20261118_101255640.jpg', 3.7, 10],
] as const;

export const ANDROID_FILES: DemoFile[] = [
  { path: 'Alarms/', daysAgo: 300 },
  { path: 'DCIM/', daysAgo: 0 },
  { path: 'DCIM/Camera/', daysAgo: 0 },
  ...camera.map(([name, mb, d]) => ({ path: `DCIM/Camera/${name}`, size: mb * MB, daysAgo: d })),
  { path: 'DCIM/Screenshots/', daysAgo: 3 },
  { path: 'DCIM/Screenshots/Screenshot_20261125-081502.png', size: 1.2 * MB, daysAgo: 3 },
  { path: 'Documents/', daysAgo: 20 },
  { path: 'Documents/Boarding pass.pdf', size: 0.3 * MB, daysAgo: 20 },
  { path: 'Download/', daysAgo: 1 },
  { path: 'Download/Concert tickets.pdf', size: 0.4 * MB, daysAgo: 1 },
  { path: 'Download/Recipe - lemon bars.pdf', size: 0.2 * MB, daysAgo: 6 },
  { path: 'Download/trail-map.png', size: 2.4 * MB, daysAgo: 12 },
  { path: 'Movies/', daysAgo: 40 },
  { path: 'Music/', daysAgo: 90 },
  { path: 'Music/Road trip mix/', daysAgo: 90 },
  { path: 'Notifications/', daysAgo: 300 },
  { path: 'Pictures/', daysAgo: 5 },
  { path: 'Pictures/Wallpapers/', daysAgo: 60 },
  { path: 'Podcasts/', daysAgo: 300 },
  { path: 'Recordings/', daysAgo: 30 },
  { path: 'Recordings/Voice memo 14.m4a', size: 3.1 * MB, daysAgo: 30 },
  { path: 'Ringtones/', daysAgo: 300 },
];

export const MAC_FILES: DemoFile[] = [
  { path: 'Desktop/', daysAgo: 1 },
  { path: 'Documents/', daysAgo: 2 },
  { path: 'Documents/Budget 2027.numbers', size: 0.6 * MB, daysAgo: 2 },
  { path: 'Documents/Trip itinerary.pdf', size: 0.3 * MB, daysAgo: 9 },
  { path: 'Downloads/', daysAgo: 0 },
  { path: 'Downloads/android-platform-tools.zip', size: 14 * MB, daysAgo: 15 },
  { path: 'Movies/', daysAgo: 7 },
  { path: 'Music/', daysAgo: 30 },
  { path: 'Pictures/', daysAgo: 0 },
  { path: 'Pictures/Phone photos/', daysAgo: 0 },
  { path: 'Pictures/Phone photos/PXL_20261118_101255640.jpg', size: 3.7 * MB, daysAgo: 0 },
  { path: 'Pictures/Phone photos/PXL_20261121_164020117.jpg', size: 4.9 * MB, daysAgo: 0 },
  { path: 'Pictures/Hiking/', daysAgo: 14 },
  { path: 'Pictures/Hiking/summit.jpg', size: 5.5 * MB, daysAgo: 14 },
  { path: 'Pictures/Family dinner.heic', size: 2.2 * MB, daysAgo: 21 },
];

interface Node {
  isDir: boolean;
  size: number;
  mtimeMs: number;
}

/** Undoes `shQuote`: a single-quoted word where `'\''` stands for a quote. */
function unquote(word: string): string {
  return word.replace(/^'|'$/g, '').replace(/'\\''/g, "'");
}

/** Pulls the path out of a `find -H '<path>' ...` command. */
function findPath(cmd: string): string | null {
  const m = /^find -[HL] ('(?:[^']|'\\'')*') /.exec(cmd);
  return m ? unquote(m[1]!) : null;
}

/**
 * An adb wrapper with a phone that isn't there: each command adb would run is answered from
 * `ANDROID_FILES`. Commands it doesn't know succeed with no output.
 */
export class DemoAdb extends Adb {
  private readonly tree = new Map<string, Node>();

  constructor(files: DemoFile[] = ANDROID_FILES) {
    super(null);
    this.tree.set('/sdcard', { isDir: true, size: 0, mtimeMs: BASE });
    for (const f of files) {
      const isDir = f.path.endsWith('/');
      const p = `/sdcard/${f.path.replace(/\/$/, '')}`;
      this.tree.set(p, {
        isDir,
        size: isDir ? 0 : Math.round(f.size ?? 0),
        mtimeMs: BASE - (f.daysAgo ?? 0) * DAY,
      });
    }
  }

  /** Size of a file on the demo phone, 0 if there is none. */
  sizeOf(p: string): number {
    return this.tree.get(p)?.size ?? 0;
  }

  /** Only the demo phone: the real lookups (including macOS `dns-sd`) could find a real one. */
  override async mdnsServices(): Promise<MdnsService[]> {
    return [];
  }

  override async exec(args: string[], _opts: ExecOptions = {}): Promise<ExecResult> {
    const ok = (stdout = ''): ExecResult => ({ code: 0, stdout, stderr: '', timedOut: false });
    const [a0, a1, a2, a3] = args;
    if (a0 === 'version') return ok('Android Debug Bridge version 1.0.41\nVersion 37.0.3-demo\n');
    if (a0 === 'devices')
      return ok(
        `List of devices attached\n${DEMO_SERIAL} device product:demo model:${DEMO_MODEL.replace(/ /g, '_')} device:demo transport_id:1\n`,
      );
    if (a0 === 'mdns') return ok('List of discovered mdns services\n');
    if (a0 === 'connect') return ok(`connected to ${a1}\n`);
    if (a0 === 'pair') return ok(`Successfully paired to ${a1}\n`);
    if (a0 === '-s' && a2 === 'get-state') return ok('device\n');
    if (a0 === '-s' && a2 === 'shell' && a3 !== undefined) return ok(this.shellOut(a3));
    return ok();
  }

  private shellOut(cmd: string): string {
    if (cmd.startsWith('getprop ')) {
      return cmd.includes('ro.product.model') ? `${DEMO_MODEL}\n` : `${DEMO_ANDROID_VERSION}\n`;
    }
    if (cmd === 'dumpsys battery')
      return 'Current Battery Service state:\n  AC powered: false\n  USB powered: false\n  status: 3\n  level: 82\n  scale: 100\n';
    if (cmd.startsWith('stat -f'))
      return `${(41 * 1024 ** 3) / 4096} ${(128 * 1024 ** 3) / 4096} 4096\n`;
    const p = findPath(cmd);
    if (p === null) return '';
    if (cmd.includes('-type f')) {
      return [...this.tree]
        .filter(([k, n]) => !n.isDir && (k === p || k.startsWith(`${p}/`)))
        .map(([, n]) => `${n.size}\n`)
        .join('');
    }
    if (cmd.includes('-maxdepth 0')) {
      const n = this.tree.get(p);
      return n ? record(path.posix.basename(p), n) : '';
    }
    if (cmd.includes('-mindepth 1')) {
      return [...this.tree]
        .filter(([k]) => path.posix.dirname(k) === p && k !== p)
        .map(([k, n]) => record(path.posix.basename(k), n))
        .join('');
    }
    return '';
  }
}

function record(name: string, n: Node): string {
  const mode = n.isDir ? 'drwxrwx--x' : '-rw-rw----';
  return `${mode}\t${n.size}\t${n.mtimeMs / 1000}\t${name}\0`;
}

/**
 * Makes a home folder named `demo` holding `MAC_FILES`. Files are sparse, so a "5 MB" photo
 * takes no disk space.
 */
export async function makeDemoHome(files: DemoFile[] = MAC_FILES): Promise<string> {
  // Under /tmp rather than os.tmpdir(): TMPDIR can point inside a real user's home, and this
  // path reaches the server's snapshot.
  const parent = await mkdtemp(path.join(DEMO_TMP, 'pgmac-screenshots-'));
  const home = path.join(parent, 'demo');
  try {
    await fillDemoHome(home, files);
  } catch (err) {
    await rm(parent, { recursive: true, force: true });
    throw err;
  }
  return home;
}

async function fillDemoHome(home: string, files: DemoFile[]) {
  await mkdir(home);
  // Deepest first, so writing a child doesn't bump the parent's date after it's set.
  const sorted = [...files].sort((a, b) => b.path.split('/').length - a.path.split('/').length);
  for (const f of sorted) {
    const p = path.join(home, f.path);
    if (f.path.endsWith('/')) {
      await mkdir(p, { recursive: true });
    } else {
      await mkdir(path.dirname(p), { recursive: true });
      const fh = await open(p, 'w');
      try {
        await fh.truncate(Math.round(f.size ?? 0));
      } finally {
        await fh.close();
      }
    }
  }
  for (const f of sorted) {
    const t = new Date(BASE - (f.daysAgo ?? 0) * DAY);
    await utimes(path.join(home, f.path), t, t);
  }
}

/** Holds every transfer partway, at the next of these fractions, so the panel has bars. */
export class DemoRunner implements TransferRunner {
  private next = 0;
  private readonly sizeOf: (srcPath: string) => number;
  private readonly fractions: number[];
  constructor(sizeOf: (srcPath: string) => number, fractions = [0.72, 0.41, 0.15]) {
    this.sizeOf = sizeOf;
    this.fractions = fractions;
  }
  start(spec: TransferSpec, hooks: RunHooks): RunHandle {
    const f = this.fractions[this.next++ % this.fractions.length]!;
    const total = this.sizeOf(spec.srcPath) || 48 * MB;
    hooks.onTotal(total, 1);
    hooks.onProgress(Math.round(total * f));
    return { done: new Promise<void>(() => undefined), cancel: async () => undefined };
  }
}

export interface DemoApp {
  app: App;
  home: string;
  /** The API token the page needs, as the real app prints in its link. */
  token: string;
}

/** The real server, wired to the demo phone, demo home and nothing else on this computer. */
export async function buildDemoApp(port: number, webRoot?: string): Promise<DemoApp> {
  const home = await makeDemoHome();
  try {
    return await buildDemoAppIn(home, port, webRoot);
  } catch (err) {
    await rm(path.dirname(home), { recursive: true, force: true });
    throw err;
  }
}

async function buildDemoAppIn(home: string, port: number, webRoot?: string): Promise<DemoApp> {
  const token = randomBytes(16).toString('hex');
  const adb = new DemoAdb();
  // Without a saved downloads folder the app asks the system for the user's real one.
  const store = new StateStore(path.join(path.dirname(home), 'state.json'));
  await store.load();
  await store.setDownloadsDir(path.join(home, 'Downloads'));
  const app = await buildApp({
    config: {
      port,
      defaultDeviceIp: null,
      maxConcurrent: 3,
      adbPath: undefined,
      openBrowser: false,
      stateDir: null,
    },
    home,
    webRoot,
    adb,
    resolveAdb: async () => '/demo/adb',
    store,
    macStorage: async () => DEMO_MAC_STORAGE,
    runner: new DemoRunner((p) => adb.sizeOf(p)),
    stagingRoot: path.join(path.dirname(home), 'staging'),
    volumes: new VolumeMonitor({ readMounts: async () => [], probe: async () => true }),
    reveal: () => undefined,
    trash: async () => undefined,
    token,
  });
  return { app, home, token };
}
