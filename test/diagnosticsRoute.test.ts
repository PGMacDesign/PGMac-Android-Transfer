import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Adb, type ExecResult } from '../src/server/adb/adb.ts';
import { buildApp, type App } from '../src/server/app.ts';
import { VolumeMonitor } from '../src/server/fs/volumes.ts';
import { StateStore } from '../src/server/stateStore.ts';

const PORT = 4996;
const TOKEN = 'tok-0123456789abcdef';
const H = { host: `127.0.0.1:${PORT}`, authorization: `Bearer ${TOKEN}` };

let app: App | null = null;
let dir: string | null = null;
afterEach(async () => {
  await app?.shutdown();
  if (dir) await rm(dir, { recursive: true, force: true });
  app = dir = null;
  vi.restoreAllMocks();
});

/** The real server with an adb whose commands answer through `answer`, still traced. */
async function start(answer: (args: string[]) => ExecResult) {
  dir = await mkdtemp(path.join(os.tmpdir(), 'pgmac-diag-'));
  const home = path.join(dir, 'home');
  const adbPath = path.join(home, 'Android', 'Sdk', 'platform-tools', 'adb');
  const adb = new Adb(null);
  (adb as unknown as { run: (a: string[]) => Promise<ExecResult> }).run = async (a) => answer(a);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  app = await buildApp({
    config: {
      port: PORT,
      defaultDeviceIp: null,
      maxConcurrent: 3,
      adbPath: undefined,
      openBrowser: false,
      stateDir: null,
    },
    home,
    adb,
    resolveAdb: async () => adbPath,
    store: new StateStore(path.join(dir, 'state.json')),
    stagingRoot: path.join(dir, 'staging'),
    volumes: new VolumeMonitor({ readMounts: async () => [], probe: async () => true }),
    macStorage: async () => null,
    reveal: () => undefined,
    token: TOKEN,
  });
  return { app, home, adb };
}
const ok = (stdout: string, code = 0): ExecResult => ({
  code,
  stdout,
  stderr: '',
  timedOut: false,
});
const report = async (a: App) => {
  const r = await a.server.inject({ url: '/api/diagnostics', headers: H });
  expect(r.statusCode).toBe(200);
  return (r.json() as { text: string }).text;
};

describe('GET /api/diagnostics', () => {
  it('keeps the API token out of the log and the report even when adb prints it', async () => {
    const { app, adb } = await start((a) =>
      a[0] === 'version'
        ? ok(`Android Debug Bridge version 1.0.41\nVersion 37.0.3 | env API_TOKEN=${TOKEN}`)
        : a[0] === 'connect'
          ? ok(`failed to connect: API_TOKEN=${TOKEN}`, 1)
          : ok(`mdns daemon version API_TOKEN=${TOKEN}`),
    );
    await app.server.inject({ method: 'POST', url: '/api/adb/recheck', headers: H });
    await adb.connect('192.168.1.51:5555');
    const text = await report(app);
    expect(text).not.toContain(TOKEN);
    expect(text).toContain('[hidden]');
    const logged = vi.mocked(console.log).mock.calls.flat().join('\n');
    expect(logged).toContain('[adb] version');
    expect(logged).not.toContain(TOKEN);
  });

  it('shows adb in its standard folder under ~, without the home path', async () => {
    const { app, home } = await start((a) =>
      a[0] === 'devices' ? ok('List of devices attached\n\n') : ok('ok'),
    );
    const text = await report(app);
    expect(text).toContain('adb: ~/Android/Sdk/platform-tools/adb (automatic)');
    expect(text).toContain('adb devices: none attached');
    expect(text).not.toContain(home);
  });

  it('reports a failed or hung device listing as such, not as no devices', async () => {
    const { app } = await start((a) =>
      a[0] === 'devices'
        ? { code: 1, stdout: '', stderr: 'cannot connect to daemon', timedOut: false }
        : a[0] === 'mdns'
          ? { code: null, stdout: '', stderr: '', timedOut: true }
          : ok('ok'),
    );
    const text = await report(app);
    expect(text).toContain('adb devices: failed (exit 1): cannot connect to daemon');
    expect(text).toContain('adb mdns check: timed out');
  });

  it('never shows raw device rows from a failed listing', async () => {
    const { app } = await start((a) =>
      a[0] === 'devices' ? ok('List of devices attached\n4B271FDAP00A1B device\n', 1) : ok('ok'),
    );
    const text = await report(app);
    expect(text).toContain('adb devices: failed (exit 1)');
    expect(text).not.toContain('4B271FDAP00A1B');
  });
});
