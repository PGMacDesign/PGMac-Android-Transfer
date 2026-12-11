import os from 'node:os';
import path from 'node:path';
import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ANDROID_FILES,
  DEMO_MODEL,
  DEMO_SERIAL,
  DemoAdb,
  buildDemoApp,
  type DemoApp,
} from '../scripts/screenshots/demo.ts';

const PORT = 4995;
let demo: DemoApp;
const H = () => ({ host: `127.0.0.1:${PORT}`, authorization: `Bearer ${demo.token}` });

beforeAll(async () => {
  demo = await buildDemoApp(PORT);
});
afterAll(async () => {
  await demo.app.shutdown();
  await rm(path.dirname(demo.home), { recursive: true, force: true });
});

describe('screenshot demo', () => {
  it('answers the listing adb runs with the demo phone files', async () => {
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
  });

  it('connects to the demo phone and lists both sides from demo data only', async () => {
    const { app, home } = demo;
    const start = await app.server.inject({
      method: 'POST',
      url: '/api/session/start',
      headers: H(),
    });
    expect(start.json()).toMatchObject({ result: 'connected' });
    const snap = await app.server.inject({ url: '/api/snapshot', headers: H() });
    expect(snap.json()).toMatchObject({
      session: { state: 'connected', device: { model: DEMO_MODEL } },
    });

    const android = await app.server.inject({
      url: `/api/fs/android/list?path=${encodeURIComponent('/sdcard/DCIM/Camera')}`,
      headers: H(),
    });
    const camera = ANDROID_FILES.filter((f) => /^DCIM\/Camera\/[^/]+$/.test(f.path));
    expect((android.json() as { entries: unknown[] }).entries).toHaveLength(camera.length);

    const mac = await app.server.inject({
      url: `/api/fs/mac/list?path=${encodeURIComponent(path.join(home, 'Pictures'))}`,
      headers: H(),
    });
    const names = (mac.json() as { entries: { name: string }[] }).entries.map((e) => e.name);
    expect(names).toContain('Phone photos');
  });

  it("never shows this computer's home folder, user name or host name", async () => {
    const snap = await demo.app.server.inject({ url: '/api/snapshot', headers: H() });
    const text = snap.body;
    expect(path.basename(demo.home)).toBe('demo');
    for (const real of [os.homedir(), os.userInfo().username, os.hostname()]) {
      expect(text).not.toContain(real);
    }
    expect(text).toContain(DEMO_MODEL);
  });
});
