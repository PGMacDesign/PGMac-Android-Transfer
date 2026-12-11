import os from 'node:os';
import path from 'node:path';
import { rm } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ANDROID_FILES,
  DEMO_MAC_STORAGE,
  DEMO_MODEL,
  DEMO_SERIAL,
  DemoAdb,
  MAC_FILES,
  buildDemoApp,
  type DemoApp,
} from '../scripts/screenshots/demo.ts';
import type { FileEntry, ServerSnapshot } from '../src/shared/protocol.ts';

const PORT = 4995;
let demo: DemoApp;
const H = () => ({ host: `127.0.0.1:${PORT}`, authorization: `Bearer ${demo.token}` });

const get = async <T>(url: string): Promise<T> => {
  const r = await demo.app.server.inject({ url, headers: H() });
  expect(r.statusCode).toBe(200);
  return r.json() as T;
};
const list = (side: 'android' | 'mac', p: string) =>
  get<{ entries: FileEntry[] }>(`/api/fs/${side}/list?path=${encodeURIComponent(p)}`).then((r) =>
    r.entries.map((e) => e.name).sort(),
  );
const startSession = async () => {
  const r = await demo.app.server.inject({
    method: 'POST',
    url: '/api/session/start',
    headers: H(),
  });
  expect(r.json()).toMatchObject({ result: 'connected' });
};
/** Names directly inside `dir` in a fixture list. */
const childrenOf = (files: { path: string }[], dir: string) =>
  files
    .map((f) => f.path.replace(/\/$/, ''))
    .filter((p) => path.posix.dirname(p) === dir)
    .map((p) => path.posix.basename(p))
    .sort();

beforeEach(async () => {
  demo = await buildDemoApp(PORT);
});
afterEach(async () => {
  await demo.app.shutdown();
  await rm(path.dirname(demo.home), { recursive: true, force: true });
});

describe('screenshot demo', () => {
  it('answers the listing AndroidFs runs and finds no phone but the demo one', async () => {
    const adb = new DemoAdb();
    const r = await adb.shell(
      DEMO_SERIAL,
      `find -H '/sdcard/DCIM' -mindepth 1 -maxdepth 1 -printf '%M\\t%s\\t%T@\\t%f\\0'`,
    );
    expect(
      r.stdout
        .split('\0')
        .filter(Boolean)
        .map((l) => l.split('\t')[3]),
    ).toEqual(['Camera', 'Screenshots']);
    expect(await adb.getprop(DEMO_SERIAL, 'ro.product.model')).toBe(DEMO_MODEL);
    expect(await adb.mdnsServices()).toEqual([]);
    expect((await adb.devices()).map((d) => d.serial)).toEqual([DEMO_SERIAL]);
  });

  it('connects to the demo phone and lists exactly the fixture files on both sides', async () => {
    await startSession();
    expect(await list('android', '/sdcard/DCIM/Camera')).toEqual(
      childrenOf(ANDROID_FILES, 'DCIM/Camera'),
    );
    expect(await list('mac', path.join(demo.home, 'Pictures'))).toEqual(
      childrenOf(MAC_FILES, 'Pictures'),
    );
  });

  it('builds its snapshot from demo values only: idle, connected and transferring', async () => {
    const check = (snap: ServerSnapshot) => {
      expect(snap.mac.home).toBe(demo.home);
      expect(snap.mac.home).toMatch(/^\/tmp\/pgmac-screenshots-[^/]+\/demo$/);
      expect(snap.mac.storage).toEqual(DEMO_MAC_STORAGE);
      expect(snap.settings.downloadsDir).toBe(path.join(demo.home, 'Downloads'));
      expect(snap.settings.defaultDeviceIp ?? null).toBeNull();
      expect(snap.offlineVolumes).toEqual([]);
      const text = JSON.stringify(snap);
      // A user literally named "demo" would match the fixture's own folder name.
      const real = [os.homedir(), os.userInfo().username, os.hostname()].filter(
        (v) => v.length > 0 && v !== 'demo',
      );
      for (const value of real) {
        expect(text).not.toContain(value);
      }
      for (const job of snap.jobs) {
        for (const p of [job.srcPath, job.destDir]) {
          expect(p.startsWith(`${demo.home}/`) || p.startsWith('/sdcard/')).toBe(true);
        }
      }
    };
    check(await get<ServerSnapshot>('/api/snapshot'));
    await startSession();
    const after = await get<ServerSnapshot>('/api/snapshot');
    check(after);
    expect(after.session).toMatchObject({ state: 'connected', device: { model: DEMO_MODEL } });

    const post = async (url: string, payload: object) =>
      (await demo.app.server.inject({ method: 'POST', url, headers: H(), payload })).json() as {
        batchId: string;
      };
    const plan = await post('/api/transfers/plan', {
      from: 'android',
      srcPaths: ['/sdcard/DCIM/Camera/PXL_20261128_173012345.jpg'],
      destDir: path.join(demo.home, 'Pictures'),
    });
    await post('/api/transfers/commit', { batchId: plan.batchId, decisions: {} });
    const withJob = await get<ServerSnapshot>('/api/snapshot');
    expect(withJob.jobs).toHaveLength(1);
    check(withJob);
  });
});
