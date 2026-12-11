import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Adb, type ExecResult } from '../src/server/adb/adb.ts';
import { adbTooOldError, noPairCommand, parsePairResult } from '../src/server/adb/parse.ts';

const ADB_TOO_OLD_ERROR = adbTooOldError('linux', os.arch());
import { PairingManager, type PairingAdb, type PairingSession } from '../src/server/pairing.ts';
import type { MdnsService } from '../src/server/adb/parse.ts';
import type { SessionSnapshot } from '../src/shared/protocol.ts';
import { recordingHub } from './helpers.ts';

const OLD = 'adb: unknown command pair';
const NEW = 'adb: usage: adb pair [--qr | HOST[:PORT] [PAIRING_CODE]]';

/** An Adb whose commands answer through `run`, as `adb pair` with no arguments would. */
function adbWith(run: (a: string[]) => Promise<ExecResult>, bin: string | null = '/fake/adb') {
  const adb = new Adb(bin);
  const calls: string[][] = [];
  (adb as unknown as { run: (a: string[]) => Promise<ExecResult> }).run = (a) => {
    calls.push(a);
    return run(a);
  };
  return { adb, calls };
}
const printing = (out: string) => async (): Promise<ExecResult> => ({
  code: 1,
  stdout: '',
  stderr: out,
  timedOut: false,
});

describe('the too-old message', () => {
  it('names the download for each platform, not just "platform tools"', () => {
    expect(adbTooOldError('linux', 'x64')).toContain('Platform Tools for Linux');
    expect(adbTooOldError('linux', 'x64')).toContain(
      'developer.android.com/tools/releases/platform-tools',
    );
    const x64 = adbTooOldError('linux', 'x64');
    expect(x64).toContain('~/Android/Sdk/platform-tools/adb');
    // The app picks that adb up by itself after a restart, unless a chosen path outranks it.
    expect(x64).toContain('quit and reopen the app');
    expect(x64).toContain('choose that adb under Settings');
    expect(x64).toContain('realpath ~/Android/Sdk/platform-tools/adb');
    // Google has no arm64 Linux build, so arm64 is pointed at a newer distribution package.
    const arm = adbTooOldError('linux', 'arm64');
    expect(arm).not.toContain('Platform Tools for Linux');
    expect(arm).toContain('sudo apt install adb');
    expect(arm).toContain('pair with a code');
    expect(adbTooOldError('darwin')).toContain('brew upgrade android-platform-tools');
    expect(adbTooOldError('darwin')).toContain('choose that adb under Settings');
  });
});

describe('an adb without the pair command', () => {
  it('is recognised from what it or a wrapper prints, and nothing else', () => {
    for (const out of [OLD, "unknown command 'pair'", 'adb: unknown command: pair']) {
      expect(noPairCommand(out)).toBe(true);
    }
    for (const out of [
      NEW,
      'adb: unknown command pair-device',
      'unknown command pairing',
      "unknown command 'pair.list'",
    ]) {
      expect(noPairCommand(out)).toBe(false);
    }
    expect(parsePairResult(OLD, 'linux')).toEqual({
      ok: false,
      error: ADB_TOO_OLD_ERROR,
      tooOld: true,
    });
  });

  it('is detected by running adb pair with no arguments', async () => {
    const old = adbWith(printing(OLD));
    old.adb.platform = 'linux';
    expect(await old.adb.supportsPair()).toEqual({
      ok: false,
      error: ADB_TOO_OLD_ERROR,
      tooOld: true,
    });
    expect(old.calls).toEqual([['pair']]);
    expect(await adbWith(printing(NEW)).adb.supportsPair()).toEqual({ ok: true });
    // Without adb there's nothing to judge; other checks report it missing.
    expect(await adbWith(printing(OLD), null).adb.supportsPair()).toEqual({ ok: true });
  });

  it('reports an adb that can no longer run, and lets a slow one through to pair', async () => {
    const gone = adbWith(async () => {
      throw new Error('Could not run adb: spawn ENOENT');
    });
    expect(await gone.adb.supportsPair()).toEqual({
      ok: false,
      error: 'Could not run adb: spawn ENOENT',
    });
    const wrapped = adbWith(async () => ({
      code: 127,
      stdout: '',
      stderr: '/opt/tools/adb: line 2: /opt/sdk/adb: No such file or directory',
      timedOut: false,
    }));
    expect(await wrapped.adb.supportsPair()).toEqual({
      ok: false,
      error:
        'Could not run adb (exit 127): /opt/tools/adb: line 2: /opt/sdk/adb: No such file or directory',
    });
    const slow = adbWith(async () => ({ code: null, stdout: '', stderr: '', timedOut: true }));
    expect(await slow.adb.supportsPair()).toEqual({ ok: true });
  });

  it('stops waiting at its own deadline when adb never finishes', async () => {
    vi.useFakeTimers();
    try {
      const stuck = adbWith(() => new Promise<ExecResult>(() => undefined));
      const answer = stuck.adb.supportsPair();
      await vi.advanceTimersByTimeAsync(6000);
      expect(await answer).toEqual({ ok: true });
    } finally {
      vi.useRealTimers();
    }
  });
});

type Check = { ok: true } | { ok: false; error: string; tooOld?: true };

class FakeAdb implements PairingAdb {
  check: () => Promise<Check> = async () => ({ ok: true });
  pairs: string[] = [];
  pairResult: { ok: true } | { ok: false; error: string; tooOld?: true } = { ok: true };
  mdnsCalls = 0;
  supportsPair() {
    return this.check();
  }
  async mdnsServices(): Promise<MdnsService[]> {
    this.mdnsCalls++;
    return [];
  }
  async pair(addr: string) {
    this.pairs.push(addr);
    return this.pairResult;
  }
}

const session: PairingSession = {
  isConnected: () => false,
  connectAfterPairing: async () => ({ device: { model: 'Pixel' } }) as SessionSnapshot,
};

function setup() {
  const adb = new FakeAdb();
  const { hub } = recordingHub();
  const logs: string[] = [];
  const pairing = new PairingManager({
    adb,
    hub,
    session,
    timeoutMs: 3000,
    pollMs: 100,
    log: (l) => logs.push(l),
  });
  return { adb, pairing, logs };
}

/** A check that waits until the test answers it. */
function deferredCheck() {
  let answer: (c: Check) => void = () => undefined;
  const promise = new Promise<Check>((resolve) => (answer = resolve));
  return { promise, answer: (c: Check = { ok: true }) => answer(c) };
}

const CODE = { host: '10.0.0.2', port: 41827, code: '123456' };

describe('pairing with an adb that has no pair command', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
  afterEach(() => vi.useRealTimers());

  it('fails a QR attempt at once with the reason, showing no code and polling nothing', async () => {
    const t = setup();
    t.adb.check = async () => ({ ok: false, error: ADB_TOO_OLD_ERROR });
    const snap = await t.pairing.startQr();
    expect(snap).toMatchObject({
      mode: 'qr',
      status: 'error',
      error: ADB_TOO_OLD_ERROR,
      qrSvg: null,
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.adb.mdnsCalls).toBe(0);
    expect(t.logs.join('\n')).toContain("Can't pair with this adb");
  });

  it('marks a too-old adb as fixable by a newer one, and other failures not', async () => {
    const t = setup();
    t.adb.check = async () => ({ ok: false, error: ADB_TOO_OLD_ERROR, tooOld: true });
    expect((await t.pairing.startQr()).needsNewerAdb).toBe(true);
    t.adb.check = async () => ({ ok: false, error: 'Could not run adb: spawn ENOENT' });
    expect((await t.pairing.startQr()).needsNewerAdb).toBe(false);
  });

  it('marks a code attempt fixable by a newer adb, from the check or from adb pair itself', async () => {
    const t = setup();
    t.adb.check = async () => ({ ok: false, error: ADB_TOO_OLD_ERROR, tooOld: true });
    expect((await t.pairing.pairWithCode(CODE)).needsNewerAdb).toBe(true);
    // The check passed but adb pair still answered that it has no pair command.
    t.adb.check = async () => ({ ok: true });
    t.adb.pairResult = { ok: false, error: ADB_TOO_OLD_ERROR, tooOld: true };
    await t.pairing.pairWithCode(CODE);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.pairing.snapshot()).toMatchObject({ status: 'error', needsNewerAdb: true });
    // Any other pairing failure doesn't offer a newer adb.
    t.adb.pairResult = { ok: false, error: 'Wrong code.' };
    await t.pairing.pairWithCode(CODE);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.pairing.snapshot()).toMatchObject({ status: 'error', needsNewerAdb: false });
  });

  it('fails a code attempt at once without running adb pair', async () => {
    const t = setup();
    t.adb.check = async () => ({ ok: false, error: ADB_TOO_OLD_ERROR });
    const snap = await t.pairing.pairWithCode(CODE);
    expect(snap).toMatchObject({ mode: 'code', status: 'error', error: ADB_TOO_OLD_ERROR });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.adb.pairs).toEqual([]);
  });

  it('pairs normally once adb can pair, including after a failed check', async () => {
    const t = setup();
    t.adb.check = async () => ({ ok: false, error: ADB_TOO_OLD_ERROR });
    await t.pairing.pairWithCode(CODE);
    t.adb.check = async () => ({ ok: true });
    await t.pairing.pairWithCode(CODE);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.adb.pairs).toEqual(['10.0.0.2:41827']);
    expect(t.pairing.snapshot()?.status).toBe('success');
  });
});

describe('a start that waits for the adb check', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
  afterEach(() => vi.useRealTimers());

  it('does nothing once cancelled during the check', async () => {
    const t = setup();
    const d = deferredCheck();
    t.adb.check = () => d.promise;
    const started = t.pairing.pairWithCode(CODE);
    t.pairing.cancel();
    d.answer();
    await started;
    await vi.advanceTimersByTimeAsync(150);
    expect(t.adb.pairs).toEqual([]);
    expect(t.pairing.snapshot()).toBeNull();
  });

  it('lets the newer start win even when the older check finishes last', async () => {
    const t = setup();
    const first = deferredCheck();
    const second = deferredCheck();
    t.adb.check = () => first.promise;
    const older = t.pairing.startQr();
    t.adb.check = () => second.promise;
    const newer = t.pairing.pairWithCode(CODE);
    second.answer();
    await newer;
    first.answer();
    await older;
    // Past the first poll interval, so a stale QR attempt would have polled by now.
    await vi.advanceTimersByTimeAsync(150);
    expect(t.adb.pairs).toEqual(['10.0.0.2:41827']);
    expect(t.pairing.snapshot()).toMatchObject({ mode: 'code', status: 'success' });
    expect(t.adb.mdnsCalls).toBe(0);
  });

  it('still starts when nothing overtakes it (liveness)', async () => {
    const t = setup();
    const d = deferredCheck();
    t.adb.check = () => d.promise;
    const started = t.pairing.startQr();
    d.answer();
    const snap = await started;
    expect(snap).toMatchObject({ mode: 'qr', status: 'waiting' });
    expect(snap.qrSvg).toContain('<svg');
  });
});
