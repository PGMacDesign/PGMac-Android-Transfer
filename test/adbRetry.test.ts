import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Adb } from '../src/server/adb/adb.ts';

const NO_ROUTE_PAIR =
  'Failed: Unable to start pairing client: unable to connect to 192.168.1.51:42599: No route to host';
const NO_ROUTE_CONNECT = 'failed to connect to 192.168.1.51:37115: No route to host';

/** An Adb whose exec returns the scripted outputs in order, repeating the last. */
function adbWith(platform: 'linux' | 'darwin', outputs: string[]) {
  const adb = new Adb('/fake/adb');
  adb.platform = platform;
  let i = 0;
  const exec = vi.spyOn(adb, 'exec').mockImplementation(async () => {
    const stdout = outputs[Math.min(i++, outputs.length - 1)]!;
    return { code: 0, stdout, stderr: '', timedOut: false };
  });
  return { adb, exec };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Adb.pair', () => {
  it('retries No route to host on Linux until it pairs', async () => {
    const { adb, exec } = adbWith('linux', [
      NO_ROUTE_PAIR,
      'Successfully paired to 192.168.1.51:42599',
    ]);
    const p = adb.pair('192.168.1.51:42599', '123456');
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toEqual({ ok: true });
    expect(exec).toHaveBeenCalledTimes(2);
  });

  it('runs once on macOS, where No route to host is the Local Network block', async () => {
    const { adb, exec } = adbWith('darwin', [NO_ROUTE_PAIR, 'Successfully paired']);
    const res = await adb.pair('192.168.1.51:42599', '123456');
    expect(res.ok).toBe(false);
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it('stops retrying when the caller cancels during the pause between attempts', async () => {
    const { adb, exec } = adbWith('linux', [NO_ROUTE_PAIR, 'Successfully paired']);
    let wanted = true;
    const p = adb.pair('192.168.1.51:42599', '123456', () => wanted);
    // The first attempt failed with no-route and the retry is waiting out its pause.
    await vi.advanceTimersByTimeAsync(0);
    expect(exec).toHaveBeenCalledTimes(1);
    wanted = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect((await p).ok).toBe(false);
    expect(exec).toHaveBeenCalledTimes(1);
  });
});

describe('Adb.connect', () => {
  it('retries No route to host on Linux only when asked to', async () => {
    const asked = adbWith('linux', [NO_ROUTE_CONNECT, 'connected to 192.168.1.51:37115']);
    const p = asked.adb.connect('192.168.1.51:37115', undefined, {});
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toEqual({ ok: true });
    expect(asked.exec).toHaveBeenCalledTimes(2);

    // The guessed :5555 address and the reconnect loop call without the option.
    const plain = adbWith('linux', [NO_ROUTE_CONNECT, 'connected to 192.168.1.51:37115']);
    expect((await plain.adb.connect('192.168.1.51:37115')).ok).toBe(false);
    expect(plain.exec).toHaveBeenCalledTimes(1);
  });

  it('runs once on macOS even when asked to retry', async () => {
    const { adb, exec } = adbWith('darwin', [NO_ROUTE_CONNECT, 'connected to 192.168.1.51:37115']);
    expect((await adb.connect('192.168.1.51:37115', undefined, {})).ok).toBe(false);
    expect(exec).toHaveBeenCalledTimes(1);
  });
});
