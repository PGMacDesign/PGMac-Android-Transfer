import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Adb, type ExecResult } from '../src/server/adb/adb.ts';
import { ADB_TOO_OLD_ERROR, noPairCommand, parsePairResult } from '../src/server/adb/parse.ts';
import { PairingManager, type PairingAdb, type PairingSession } from '../src/server/pairing.ts';
import type { MdnsService } from '../src/server/adb/parse.ts';
import type { SessionSnapshot } from '../src/shared/protocol.ts';
import { recordingHub } from './helpers.ts';

const OLD = 'adb: unknown command pair';
const NEW = 'adb: usage: adb pair [--qr | HOST[:PORT] [PAIRING_CODE]]';

/** An Adb whose every command prints `out` and exits 1, as `adb pair` with no arguments does. */
function adbPrinting(out: string, bin: string | null = '/fake/adb') {
  const adb = new Adb(bin);
  const calls: string[][] = [];
  (adb as unknown as { run: (a: string[]) => Promise<ExecResult> }).run = async (a) => {
    calls.push(a);
    return { code: 1, stdout: '', stderr: out, timedOut: false };
  };
  return { adb, calls };
}

describe('an adb without the pair command', () => {
  it('is recognised from what it prints', () => {
    expect(noPairCommand(OLD)).toBe(true);
    expect(noPairCommand(NEW)).toBe(false);
    expect(noPairCommand('adb: unknown command pairing-thing')).toBe(false);
    expect(parsePairResult(OLD, 'linux')).toEqual({ ok: false, error: ADB_TOO_OLD_ERROR });
  });

  it('is detected by running adb pair with no arguments', async () => {
    const old = adbPrinting(OLD);
    expect(await old.adb.supportsPair()).toBe(false);
    expect(old.calls).toEqual([['pair']]);
    expect(await adbPrinting(NEW).adb.supportsPair()).toBe(true);
    // Without adb there's nothing to judge; other checks report it missing.
    expect(await adbPrinting(OLD, null).adb.supportsPair()).toBe(true);
  });
});

class FakeAdb implements PairingAdb {
  canPair = true;
  pairs: string[] = [];
  mdnsCalls = 0;
  async supportsPair() {
    return this.canPair;
  }
  async mdnsServices(): Promise<MdnsService[]> {
    this.mdnsCalls++;
    return [];
  }
  async pair(addr: string) {
    this.pairs.push(addr);
    return { ok: true as const };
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

describe('pairing with an adb that has no pair command', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
  afterEach(() => vi.useRealTimers());

  it('fails a QR attempt at once with the reason, showing no code and polling nothing', async () => {
    const t = setup();
    t.adb.canPair = false;
    const snap = await t.pairing.startQr();
    expect(snap).toMatchObject({
      mode: 'qr',
      status: 'error',
      error: ADB_TOO_OLD_ERROR,
      qrSvg: null,
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.adb.mdnsCalls).toBe(0);
    expect(t.logs.join('\n')).toContain('no pair command');
  });

  it('fails a code attempt at once without running adb pair', async () => {
    const t = setup();
    t.adb.canPair = false;
    const snap = await t.pairing.pairWithCode({ host: '10.0.0.2', port: 41827, code: '123456' });
    expect(snap).toMatchObject({ mode: 'code', status: 'error', error: ADB_TOO_OLD_ERROR });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.adb.pairs).toEqual([]);
  });

  it('pairs normally once adb can pair, including after a failed check', async () => {
    const t = setup();
    t.adb.canPair = false;
    await t.pairing.pairWithCode({ host: '10.0.0.2', port: 41827, code: '123456' });
    t.adb.canPair = true;
    await t.pairing.pairWithCode({ host: '10.0.0.2', port: 41827, code: '123456' });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.adb.pairs).toEqual(['10.0.0.2:41827']);
    expect(t.pairing.snapshot()?.status).toBe('success');
  });
});
