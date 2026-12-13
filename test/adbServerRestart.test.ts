import { rm } from 'node:fs/promises';

// QR detection only applies without the macOS dns-sd fallback; each test picks.
const bonjour = vi.hoisted(() => ({ available: false }));
vi.mock('../src/server/adb/bonjour.ts', async (orig) => ({
  ...(await orig<typeof import('../src/server/adb/bonjour.ts')>()),
  bonjourAvailable: () => bonjour.available,
}));
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Adb, type ExecResult } from '../src/server/adb/adb.ts';
import {
  ADB_BLOCKED_ERROR,
  ADB_SERVER_STALE_ERROR,
  QR_NO_MDNS_ERROR,
  parsePairResult,
  type MdnsService,
  type PairCheck,
} from '../src/server/adb/parse.ts';
import { PairingManager, type PairingAdb, type PairingSession } from '../src/server/pairing.ts';
import { SessionManager } from '../src/server/session.ts';
import { StateStore } from '../src/server/stateStore.ts';
import type { Job, SessionSnapshot } from '../src/shared/protocol.ts';
import { TransferQueue } from '../src/server/transfers/queue.ts';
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

  it('never blocks code pairing before it runs, since only adb pair can say', async () => {
    const stale = adbWith((a) => out(a[0] === 'pair' ? USAGE : STALE));
    expect(await stale.adb.supportsPair()).toEqual({ ok: true });
    expect(stale.calls).toEqual([['pair']]);
  });

  it('blocks QR pairing when the server refuses mDNS and there is no Bonjour fallback', async () => {
    bonjour.available = false;
    const stale = adbWith(() => out(STALE));
    expect(await stale.adb.qrUnavailable()).toBe(true);
    expect(stale.calls).toEqual([['mdns', 'check']]);
    // Other answers, including a server built without mDNS saying so differently, aren't refused.
    for (const answer of [
      'ERROR: mdns discovery disabled',
      'mdns daemon version [Openscreen 0.0.0]',
    ]) {
      expect(await adbWith(() => out(answer)).adb.qrUnavailable()).toBe(false);
    }
    // macOS finds phones through dns-sd as well, so QR still has a way to work.
    bonjour.available = true;
    const mac = adbWith(() => out(STALE));
    expect(await mac.adb.qrUnavailable()).toBe(false);
    expect(mac.calls).toEqual([]);
    bonjour.available = false;
  });

  it('restartServer stops then starts the server, and fails if either step fails', async () => {
    // kill-server with no server running fails harmlessly.
    const idle = adbWith((a) =>
      a[0] === 'kill-server'
        ? out('cannot connect to daemon at tcp:5037: Connection refused')
        : out('', 0),
    );
    await idle.adb.restartServer();
    expect(idle.calls).toEqual([['kill-server'], ['start-server']]);
    // Any other failure to stop means the old server may still be there: don't start or claim success.
    const stuck = adbWith((a) =>
      a[0] === 'kill-server'
        ? out('cannot connect to daemon at tcp:5037: Permission denied')
        : out('', 0),
    );
    await expect(stuck.adb.restartServer()).rejects.toThrow(/Could not stop the adb server/);
    expect(stuck.calls).toEqual([['kill-server']]);
    const hung = adbWith((a) =>
      a[0] === 'kill-server' ? { ...out(''), timedOut: true } : out('', 0),
    );
    await expect(hung.adb.restartServer()).rejects.toThrow(/Could not stop the adb server/);
    const bad = adbWith((a) =>
      a[0] === 'start-server' ? out('could not install *smartsocket* listener') : out('', 0),
    );
    await expect(bad.adb.restartServer()).rejects.toThrow(/Could not start the adb server/);
  });

  it('restartServer gives up on a step that never returns, so the restart always settles', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const never = adbWith(() => new Promise<ExecResult>(() => undefined));
      const done = never.adb.restartServer().then(
        () => 'resolved',
        (e: Error) => e.message,
      );
      await vi.advanceTimersByTimeAsync(11_000);
      expect(await done).toMatch(/Could not stop the adb server/);
      // The start step has its own deadline too.
      const stuckStart = adbWith((a) =>
        a[0] === 'kill-server' ? out('', 0) : new Promise<ExecResult>(() => undefined),
      );
      const started = stuckStart.adb.restartServer().then(
        () => 'resolved',
        (e: Error) => e.message,
      );
      await vi.advanceTimersByTimeAsync(16_000);
      expect(await started).toMatch(/Could not start the adb server/);
      expect(stuckStart.calls).toEqual([['kill-server'], ['start-server']]);
    } finally {
      vi.useRealTimers();
    }
  });
});

class FakeAdb implements PairingAdb {
  check: () => Promise<PairCheck> = async () => ({ ok: true });
  pairResult: PairCheck = { ok: true };
  noMdns = false;
  async qrUnavailable() {
    return this.noMdns;
  }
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

  it('offers it for QR without mDNS and for adb pair saying so, and never otherwise', async () => {
    const adb = new FakeAdb();
    const pairing = new PairingManager({
      adb,
      hub: recordingHub().hub,
      session,
      timeoutMs: 3000,
      pollMs: 100,
      log: () => undefined,
    });
    const code = { host: '10.0.0.2', port: 41827, code: '123456' };
    adb.noMdns = true;
    expect(await pairing.startQr()).toMatchObject({
      status: 'error',
      error: QR_NO_MDNS_ERROR,
      restartAdbServer: true,
    });
    // Code pairing isn't held back by the mDNS answer: adb pair runs and can succeed.
    await pairing.pairWithCode(code);
    await vi.advanceTimersByTimeAsync(0);
    expect(pairing.snapshot()?.status).toBe('success');
    adb.noMdns = false;
    adb.pairResult = { ok: false, error: ADB_SERVER_STALE_ERROR, restartServer: true };
    await pairing.pairWithCode(code);
    await vi.advanceTimersByTimeAsync(0);
    expect(pairing.snapshot()).toMatchObject({ status: 'error', restartAdbServer: true });
    adb.pairResult = { ok: false, error: 'Wrong pairing code.' };
    await pairing.pairWithCode(code);
    await vi.advanceTimersByTimeAsync(0);
    expect(pairing.snapshot()).toMatchObject({ status: 'error', restartAdbServer: false });
    // A QR attempt with mDNS working starts normally.
    expect((await pairing.startQr()).status).toBe('waiting');
  });

  it('stays busy until adb pair and the connection after it finish, even once cancelled', async () => {
    const adb = new FakeAdb();
    let pairDone: (r: PairCheck) => void = () => undefined;
    adb.pair = () => new Promise<PairCheck>((resolve) => (pairDone = resolve));
    let connected: () => void = () => undefined;
    const slowSession: PairingSession = {
      isConnected: () => false,
      connectAfterPairing: () =>
        new Promise<SessionSnapshot>((resolve) => {
          connected = () => resolve({ device: { model: 'Pixel' } } as SessionSnapshot);
        }),
    };
    const pairing = new PairingManager({
      adb,
      hub: recordingHub().hub,
      session: slowSession,
      timeoutMs: 3000,
      pollMs: 100,
      log: () => undefined,
    });
    const code = { host: '10.0.0.2', port: 41827, code: '123456' };
    expect(pairing.busy()).toBe(false);
    // Cancelled while adb pair runs: still busy until the command returns.
    await pairing.pairWithCode(code);
    expect(pairing.busy()).toBe(true);
    pairing.cancel();
    expect(pairing.busy()).toBe(true);
    pairDone({ ok: false, error: 'Wrong pairing code.' });
    await vi.advanceTimersByTimeAsync(0);
    expect(pairing.busy()).toBe(false);
    // Paired: 'success' shows while the connection is still being set up, and that's busy too.
    await pairing.pairWithCode(code);
    pairDone({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(pairing.snapshot()?.status).toBe('success');
    expect(pairing.busy()).toBe(true);
    connected();
    await vi.advanceTimersByTimeAsync(0);
    expect(pairing.busy()).toBe(false);

    // Overlapping: an old pair still running when a newer attempt is connecting. Busy lasts
    // until the last of them finishes, not the first.
    await pairing.pairWithCode(code);
    const finishOld = pairDone;
    await pairing.pairWithCode(code);
    pairDone({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
    finishOld({ ok: false, error: 'Wrong pairing code.' });
    await vi.advanceTimersByTimeAsync(0);
    expect(pairing.busy()).toBe(true);
    connected();
    await vi.advanceTimersByTimeAsync(0);
    expect(pairing.busy()).toBe(false);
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

  it('holds off sessions and pairing while it runs, and lets them through after', async () => {
    let finish: () => void = () => undefined;
    vi.spyOn(Adb.prototype, 'restartServer').mockImplementation(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    const running = restart();
    await new Promise((r) => setTimeout(r, 20));
    const post = (url: string, payload?: object) =>
      demo.app.server.inject({ method: 'POST', url, headers: H(), payload });
    for (const [url, payload] of [
      ['/api/session/start', undefined],
      ['/api/session/reconnect', undefined],
      ['/api/session/connect-address', { host: '10.0.0.2', port: 37115 }],
      ['/api/pair/qr', undefined],
      ['/api/pair/code', { host: '10.0.0.2', port: 41827, code: '123456' }],
      ['/api/session/end', undefined],
      ['/api/transfers/commit', { batchId: 'b1' }],
    ] as const) {
      const r = await post(url, payload);
      expect(r.statusCode, url).toBe(409);
      expect(r.json().error, url).toContain('restarting');
    }
    finish();
    expect((await running).statusCode).toBe(200);
    expect((await post('/api/session/start')).json()).toMatchObject({ result: 'connected' });
  });

  it('is refused while pairing or its connection runs, and allowed once it has finished', async () => {
    const spy = vi.spyOn(Adb.prototype, 'restartServer').mockResolvedValue(undefined);
    const snap = vi.spyOn(PairingManager.prototype, 'snapshot');
    const busy = vi.spyOn(PairingManager.prototype, 'busy');
    for (const status of ['waiting', 'pairing'] as const) {
      snap.mockReturnValue({ status } as ReturnType<PairingManager['snapshot']>);
      expect((await restart()).statusCode, status).toBe(409);
    }
    // 'success' while the connection after pairing is still being set up.
    snap.mockReturnValue({ status: 'success' } as ReturnType<PairingManager['snapshot']>);
    busy.mockReturnValue(true);
    const r = await restart();
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toContain('pairing');
    expect(spy).not.toHaveBeenCalled();
    // A success snapshot left over from a finished pairing, with the session idle.
    busy.mockReturnValue(false);
    expect((await restart()).statusCode).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('is refused while a typed-address connect runs, and allowed once it has finished', async () => {
    const spy = vi.spyOn(Adb.prototype, 'restartServer').mockResolvedValue(undefined);
    let finish: () => void = () => undefined;
    vi.spyOn(SessionManager.prototype, 'connectAddress').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ state: 'idle' } as SessionSnapshot);
        }),
    );
    const connecting = demo.app.server.inject({
      method: 'POST',
      url: '/api/session/connect-address',
      headers: H(),
      payload: { host: '10.0.0.2', port: 37115 },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect((await restart()).statusCode).toBe(409);
    expect(spy).not.toHaveBeenCalled();
    finish();
    expect((await connecting).statusCode).toBe(200);
    expect((await restart()).statusCode).toBe(200);
  });

  it('is refused while transfers are active, restarting nothing', async () => {
    const spy = vi.spyOn(Adb.prototype, 'restartServer').mockResolvedValue(undefined);
    vi.spyOn(TransferQueue.prototype, 'jobs').mockReturnValue([
      { id: 'j1', status: 'queued' } as Job,
    ]);
    const r = await restart();
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toContain('transfers');
    // A cancelled job whose process is still being stopped counts too.
    vi.spyOn(TransferQueue.prototype, 'jobs').mockReturnValue([
      { id: 'j1', status: 'cancelled' } as Job,
    ]);
    const stopping = vi.spyOn(TransferQueue.prototype, 'stopping').mockReturnValue(true);
    expect((await restart()).statusCode).toBe(409);
    expect(spy).not.toHaveBeenCalled();
    stopping.mockReturnValue(false);
    expect((await restart()).statusCode).toBe(200);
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

describe('POST /api/session/connect-address', () => {
  const PORT = 4995;
  let demo: DemoApp;
  const connect = (payload: object) =>
    demo.app.server.inject({
      method: 'POST',
      url: '/api/session/connect-address',
      headers: { host: `127.0.0.1:${PORT}`, authorization: `Bearer ${demo.token}` },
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

  it('reads back the remembered address, or null before there is one', async () => {
    const get = () =>
      demo.app.server.inject({
        method: 'GET',
        url: '/api/session/last-address',
        headers: { host: `127.0.0.1:${PORT}`, authorization: `Bearer ${demo.token}` },
      });
    expect((await get()).json()).toEqual({ address: null });
    vi.spyOn(StateStore.prototype, 'lastAddress', 'get').mockReturnValue({
      host: '192.168.1.156',
      port: 37915,
    });
    expect((await get()).json()).toEqual({ address: { host: '192.168.1.156', port: 37915 } });
  });

  it('refuses a missing or malformed address and port, connecting nothing', async () => {
    const spy = vi
      .spyOn(SessionManager.prototype, 'connectAddress')
      .mockResolvedValue({ state: 'connected' } as SessionSnapshot);
    for (const payload of [
      {},
      { host: '192.168.1.156' },
      { host: '192.168.1.156', port: '37115' },
      { host: '192.168.1.156', port: 0 },
      { host: '192.168.1.156', port: 65536 },
      { host: '192.168.1.156', port: 1.5 },
      { host: '', port: 37115 },
      { host: '999.1.1.1', port: 37115 },
      { host: '192.168.1.156; rm -rf /', port: 37115 },
      { host: 42, port: 37115 },
    ]) {
      expect((await connect(payload)).statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('passes a valid IPv4, IPv6 or hostname address through, trimmed and unbracketed', async () => {
    const spy = vi
      .spyOn(SessionManager.prototype, 'connectAddress')
      .mockResolvedValue({ state: 'connected' } as SessionSnapshot);
    for (const [host, want] of [
      [' 192.168.1.156 ', '192.168.1.156'],
      ['[fe80::1]', 'fe80::1'],
      ['pixel.local', 'pixel.local'],
    ]) {
      expect((await connect({ host, port: 37115 })).statusCode, host).toBe(200);
      expect(spy).toHaveBeenLastCalledWith(want, 37115);
    }
  });
});
