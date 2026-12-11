import { rm } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Adb, type ExecResult } from '../src/server/adb/adb.ts';
import {
  ADB_BLOCKED_ERROR,
  ADB_SERVER_STALE_ERROR,
  parsePairResult,
  type MdnsService,
  type PairCheck,
} from '../src/server/adb/parse.ts';
import { PairingManager, type PairingAdb, type PairingSession } from '../src/server/pairing.ts';
import type { SessionSnapshot } from '../src/shared/protocol.ts';
import { buildDemoApp, type DemoApp } from '../scripts/screenshots/demo.ts';
import { recordingHub } from './helpers.ts';

const STALE = 'error: unknown host service';
const USAGE = 'adb: usage: adb pair [--qr | HOST[:PORT] [PAIRING_CODE]]';

/** An Adb whose commands answer through `answer`. */
function adbWith(answer: (a: string[]) => ExecResult | Promise<ExecResult>) {
  const adb = new Adb('/fake/adb');
  const calls: string[][] = [];
  (adb as unknown as { run: (a: string[]) => Promise<ExecResult> }).run = async (a) => {
    calls.push(a);
    return answer(a);
  };
  return { adb, calls };
}
const out = (stderr: string, code = 1): ExecResult => ({
  code,
  stdout: '',
  stderr,
  timedOut: false,
});

describe('an adb server left running by an older adb', () => {
  it('is recognised in adb pair output, and macOS blocking adb is not offered a restart', () => {
    expect(parsePairResult(STALE, 'linux')).toEqual({
      ok: false,
      error: ADB_SERVER_STALE_ERROR,
      restartServer: true,
    });
    // Restarting from the app would start the server under the app's permission again.
    expect(parsePairResult('failed to connect: No route to host', 'darwin')).toEqual({
      ok: false,
      error: ADB_BLOCKED_ERROR,
    });
    // A wrong code isn't something a restart fixes.
    expect(
      parsePairResult('Failed: Wrong password or connection was dropped.', 'linux'),
    ).not.toHaveProperty('restartServer');
  });

  it('is detected before pairing by asking the server for mdns', async () => {
    const stale = adbWith((a) => out(a[0] === 'pair' ? USAGE : STALE));
    expect(await stale.adb.supportsPair()).toEqual({
      ok: false,
      error: ADB_SERVER_STALE_ERROR,
      restartServer: true,
    });
    expect(stale.calls).toEqual([['pair'], ['mdns', 'check']]);
    // A current server without mdns (Debian's build) still pairs by code: not refused.
    const noMdns = adbWith((a) => out(a[0] === 'pair' ? USAGE : 'ERROR: mdns discovery disabled'));
    expect(await noMdns.adb.supportsPair()).toEqual({ ok: true });
    const healthy = adbWith((a) =>
      out(
        a[0] === 'pair' ? USAGE : 'mdns daemon version [Openscreen discovery 0.0.0]',
        a[0] === 'pair' ? 1 : 0,
      ),
    );
    expect(await healthy.adb.supportsPair()).toEqual({ ok: true });
  });

  it('restartServer stops then starts the server, and reports a start that fails', async () => {
    const ok = adbWith((a) =>
      out(a[0] === 'kill-server' ? 'cannot connect to daemon' : '', a[0] === 'kill-server' ? 1 : 0),
    );
    await ok.adb.restartServer();
    expect(ok.calls).toEqual([['kill-server'], ['start-server']]);
    const bad = adbWith((a) =>
      out(
        a[0] === 'start-server' ? 'could not install *smartsocket* listener' : '',
        a[0] === 'start-server' ? 1 : 0,
      ),
    );
    await expect(bad.adb.restartServer()).rejects.toThrow(/Could not start the adb server/);
  });
});

class FakeAdb implements PairingAdb {
  check: () => Promise<PairCheck> = async () => ({ ok: true });
  pairResult: PairCheck = { ok: true };
  supportsPair() {
    return this.check();
  }
  async mdnsServices(): Promise<MdnsService[]> {
    return [];
  }
  async pair() {
    return this.pairResult;
  }
}
const session: PairingSession = {
  isConnected: () => false,
  connectAfterPairing: async () => ({ device: { model: 'Pixel' } }) as SessionSnapshot,
};

describe('pairing offers a server restart only when it would help', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
  afterEach(() => vi.useRealTimers());

  it('marks QR and code attempts from the check or from adb pair, and nothing else', async () => {
    const adb = new FakeAdb();
    const pairing = new PairingManager({
      adb,
      hub: recordingHub().hub,
      session,
      timeoutMs: 3000,
      pollMs: 100,
      log: () => undefined,
    });
    const stale: PairCheck = { ok: false, error: ADB_SERVER_STALE_ERROR, restartServer: true };
    adb.check = async () => stale;
    expect((await pairing.startQr()).restartAdbServer).toBe(true);
    adb.check = async () => ({ ok: true });
    adb.pairResult = stale;
    await pairing.pairWithCode({ host: '10.0.0.2', port: 41827, code: '123456' });
    await vi.advanceTimersByTimeAsync(0);
    expect(pairing.snapshot()).toMatchObject({ status: 'error', restartAdbServer: true });
    adb.pairResult = { ok: false, error: 'Wrong pairing code.' };
    await pairing.pairWithCode({ host: '10.0.0.2', port: 41827, code: '123456' });
    await vi.advanceTimersByTimeAsync(0);
    expect(pairing.snapshot()).toMatchObject({ status: 'error', restartAdbServer: false });
  });
});

describe('POST /api/adb/restart-server', () => {
  const PORT = 4994;
  let demo: DemoApp;
  const H = () => ({ host: `127.0.0.1:${PORT}`, authorization: `Bearer ${demo.token}` });
  const restart = (payload: object = { confirm: true }) =>
    demo.app.server.inject({
      method: 'POST',
      url: '/api/adb/restart-server',
      headers: H(),
      payload,
    });

  beforeEach(async () => {
    demo = await buildDemoApp(PORT);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await demo.app.shutdown();
    await rm(demo.home, { recursive: true, force: true });
  });

  it('needs confirmation in the request, then restarts once even when asked twice', async () => {
    // Slow enough that the second request arrives while the first restart is still running.
    const spy = vi
      .spyOn(Adb.prototype, 'restartServer')
      .mockImplementation(() => new Promise((resolve) => setTimeout(resolve, 100)));
    for (const payload of [{}, { confirm: 'yes' }, { confirm: 1 }]) {
      expect((await restart(payload)).statusCode).toBe(400);
    }
    expect(spy).not.toHaveBeenCalled();
    const [a, b] = await Promise.all([restart(), restart()]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect(a.json()).toEqual({ ok: true });
    expect(spy).toHaveBeenCalledTimes(1);
    // A later request restarts again rather than reusing the earlier one.
    expect((await restart()).statusCode).toBe(200);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('is refused while a phone is connected, restarting nothing', async () => {
    const spy = vi.spyOn(Adb.prototype, 'restartServer').mockResolvedValue(undefined);
    const started = await demo.app.server.inject({
      method: 'POST',
      url: '/api/session/start',
      headers: H(),
    });
    expect(started.json()).toMatchObject({ result: 'connected' });
    const r = await restart();
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ error: expect.stringContaining('End the session') });
    expect(spy).not.toHaveBeenCalled();
  });
});
