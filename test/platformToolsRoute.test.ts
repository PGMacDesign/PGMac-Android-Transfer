import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/server/app.ts';
import { VolumeMonitor } from '../src/server/fs/volumes.ts';
import { StateStore } from '../src/server/stateStore.ts';
import type { AdbStatus, ServerSnapshot } from '../src/shared/protocol.ts';

const PORT = 4997;
const H = { host: `127.0.0.1:${PORT}` };
let app: App | null = null;
let dir: string | null = null;
afterEach(async () => {
  await app?.shutdown();
  if (dir) await rm(dir, { recursive: true, force: true });
  app = dir = null;
});

/** Writes an executable stand-in for adb that reports `version`. */
async function fakeAdb(folder: string, version = '37.0.3') {
  await mkdir(folder, { recursive: true });
  const adb = path.join(folder, 'adb');
  await writeFile(
    adb,
    `#!/bin/sh\necho "Android Debug Bridge version 1.0.41"\necho "Version ${version}"\n`,
  );
  await chmod(adb, 0o755);
  return adb;
}

async function start(opts: { offer: boolean; installAdb?: (dir: string) => Promise<string> }) {
  dir = await mkdtemp(path.join(os.tmpdir(), 'pgmac-ptr-'));
  app = await buildApp({
    config: {
      port: PORT,
      defaultDeviceIp: null,
      maxConcurrent: 3,
      adbPath: undefined,
      openBrowser: false,
      stateDir: null,
    },
    home: dir,
    store: new StateStore(path.join(dir, 'state.json')),
    // Like real discovery, an explicit path wins; otherwise no adb is found.
    resolveAdb: async (explicit) => explicit ?? null,
    stagingRoot: path.join(dir, 'staging'),
    volumes: new VolumeMonitor({ readMounts: async () => [], probe: async () => true }),
    macStorage: async () => null,
    reveal: () => undefined,
    offerPlatformTools: opts.offer,
    platformToolsDir: path.join(dir, 'pt'),
    installAdb: opts.installAdb,
  });
  return app;
}
const install = (a: App, payload: object = { acceptLicense: true }) =>
  a.server.inject({ method: 'POST', url: '/api/adb/platform-tools', headers: H, payload });
const snapshot = async (a: App) =>
  (await a.server.inject({ url: '/api/snapshot', headers: H })).json() as ServerSnapshot;

describe('POST /api/adb/platform-tools', () => {
  it('refuses without the license accepted in the request, downloading nothing', async () => {
    let calls = 0;
    const a = await start({
      offer: true,
      installAdb: async (target) => {
        calls++;
        return fakeAdb(target);
      },
    });
    for (const payload of [{}, { acceptLicense: 'yes' }, { acceptLicense: 1 }]) {
      expect((await install(a, payload)).statusCode).toBe(400);
    }
    expect(calls).toBe(0);
    expect((await install(a)).statusCode).toBe(200);
    expect(calls).toBe(1);
  });

  it("refuses to save a downloaded adb that doesn't run, keeping the setting", async () => {
    const a = await start({
      offer: true,
      installAdb: async (target) => {
        await mkdir(target, { recursive: true });
        const adb = path.join(target, 'adb');
        await writeFile(adb, '#!/bin/sh\nexit 127\n');
        await chmod(adb, 0o755);
        return adb;
      },
    });
    const r = await install(a);
    expect(r.statusCode).toBe(500);
    expect(r.json()).toMatchObject({ error: expect.stringContaining("doesn't run") });
    expect((await snapshot(a)).settings.adbPath).toBeNull();
  });

  it('is not offered, and refuses, where the app does not download adb', async () => {
    const a = await start({ offer: false });
    expect((await snapshot(a)).adb.download).toBeNull();
    expect((await install(a)).statusCode).toBe(404);
  });

  it('installs, saves the new adb as the adb path and reports it found', async () => {
    let calls = 0;
    const a = await start({
      offer: true,
      installAdb: async (target) => {
        calls++;
        return fakeAdb(target);
      },
    });
    const before = await snapshot(a);
    expect(before.adb).toMatchObject({ found: false, download: { version: '37.0.3' } });
    const [r1, r2] = await Promise.all([install(a), install(a)]);
    expect(calls).toBe(1);
    const status = r1.json() as AdbStatus;
    expect(r2.json()).toEqual(status);
    expect(status).toMatchObject({
      found: true,
      version: '37.0.3',
      path: path.join(dir!, 'pt', 'adb'),
    });
    const after = await snapshot(a);
    expect(after.settings.adbPath).toBe(path.join(dir!, 'pt', 'adb'));
    expect(after.adb.found).toBe(true);
  });

  it('reports a failed download, leaves the adb setting alone, and tries again next time', async () => {
    let calls = 0;
    const a = await start({
      offer: true,
      installAdb: async (target) => {
        calls++;
        if (calls === 1) {
          throw new Error('The download does not match the file Google published. Try again.');
        }
        return fakeAdb(target);
      },
    });
    const r = await install(a);
    expect(r.statusCode).toBe(500);
    expect(r.json()).toMatchObject({ error: expect.stringContaining('does not match') });
    expect((await snapshot(a)).settings.adbPath).toBeNull();
    const again = await install(a);
    expect(again.statusCode).toBe(200);
    expect(calls).toBe(2);
    expect((again.json() as AdbStatus).found).toBe(true);
  });
});
