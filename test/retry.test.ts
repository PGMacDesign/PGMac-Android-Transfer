import { describe, expect, it } from 'vitest';
import {
  NO_ROUTE_RETRY_GAP_MS,
  NO_ROUTE_RETRY_MS,
  retryOnNoRoute,
} from '../src/server/adb/retry.ts';
import { isNoRoute } from '../src/server/adb/parse.ts';
import type { Platform } from '../src/shared/protocol.ts';

/** A clock that only moves when an attempt "takes" time or the retry sleeps. */
function fakeClock() {
  let t = 0;
  const sleeps: number[] = [];
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
    sleep: async (ms: number) => {
      sleeps.push(ms);
      t += ms;
    },
    sleeps,
  };
}

type Outcome = { ok: boolean; noRoute: boolean };

/** Attempts that return the scripted outcomes in order, repeating the last, each taking `costMs`. */
function scripted(outcomes: Outcome[], clock: ReturnType<typeof fakeClock>, costMs = 0) {
  let calls = 0;
  const attempt = async () => {
    const o = outcomes[Math.min(calls, outcomes.length - 1)]!;
    calls++;
    clock.advance(costMs);
    return { value: { ok: o.ok, n: calls }, noRoute: o.noRoute };
  };
  return { attempt, calls: () => calls };
}

const NO_ROUTE: Outcome = { ok: false, noRoute: true };
const OK: Outcome = { ok: true, noRoute: false };
const OTHER_FAILURE: Outcome = { ok: false, noRoute: false };

const run = (
  a: ReturnType<typeof scripted>,
  clock: ReturnType<typeof fakeClock>,
  platform: Platform = 'linux',
  stillWanted?: () => boolean,
) => retryOnNoRoute(a.attempt, { platform, now: clock.now, sleep: clock.sleep, stillWanted });

describe('retryOnNoRoute', () => {
  it('is bounded: stops before the window ends and returns the last failure', async () => {
    const clock = fakeClock();
    const a = scripted([NO_ROUTE], clock);
    const result = await run(a, clock);
    // Instant failures: attempts at 0s, 1s, ... while the next start stays inside 10s.
    expect(a.calls()).toBe(NO_ROUTE_RETRY_MS / NO_ROUTE_RETRY_GAP_MS);
    expect(result).toEqual({ ok: false, n: a.calls() });
    expect(clock.now()).toBeLessThan(NO_ROUTE_RETRY_MS);
  });

  it('counts each attempt’s own duration against the window', async () => {
    const clock = fakeClock();
    // Linux's ARP wait makes each failing connect take about 3 seconds.
    const a = scripted([NO_ROUTE], clock, 3000);
    await run(a, clock);
    // Starts at 0, 4s and 8s; a fourth would start at 12s.
    expect(a.calls()).toBe(3);
  });

  it('starts nothing after the window when a pause runs late', async () => {
    const clock = fakeClock();
    const a = scripted([NO_ROUTE], clock, 8500);
    const p = retryOnNoRoute(a.attempt, {
      platform: 'linux',
      now: clock.now,
      // Asked for 1s at 8.5s, woke at 10.2s.
      sleep: async () => clock.advance(1700),
    });
    await p;
    expect(a.calls()).toBe(1);
  });

  it('returns the first success at once', async () => {
    const clock = fakeClock();
    const a = scripted([NO_ROUTE, NO_ROUTE, OK], clock);
    expect(await run(a, clock)).toEqual({ ok: true, n: 3 });
    expect(a.calls()).toBe(3);
    expect(clock.sleeps).toEqual([NO_ROUTE_RETRY_GAP_MS, NO_ROUTE_RETRY_GAP_MS]);
  });

  it('returns a different failure at once, without retrying', async () => {
    const clock = fakeClock();
    const a = scripted([NO_ROUTE, OTHER_FAILURE, OK], clock);
    expect(await run(a, clock)).toEqual({ ok: false, n: 2 });
    expect(a.calls()).toBe(2);
  });

  it('never retries a failure that is not no-route, even on Linux', async () => {
    const clock = fakeClock();
    const a = scripted([OTHER_FAILURE, OK], clock);
    await run(a, clock);
    expect(a.calls()).toBe(1);
    expect(clock.sleeps).toEqual([]);
  });

  it('runs once on macOS and other platforms, where no-route has another cause', async () => {
    for (const platform of ['darwin', 'other'] as const) {
      const clock = fakeClock();
      const a = scripted([NO_ROUTE, OK], clock);
      expect(await run(a, clock, platform)).toEqual({ ok: false, n: 1 });
      expect(a.calls()).toBe(1);
    }
  });

  it('stops when the caller no longer wants the result', async () => {
    const clock = fakeClock();
    const a = scripted([NO_ROUTE, OK], clock);
    let wanted = true;
    const p = retryOnNoRoute(a.attempt, {
      platform: 'linux',
      now: clock.now,
      sleep: async (ms) => {
        // Cancelled while waiting between attempts.
        wanted = false;
        await clock.sleep(ms);
      },
      stillWanted: () => wanted,
    });
    expect(await p).toEqual({ ok: false, n: 1 });
    expect(a.calls()).toBe(1);
  });

  it('does not wait at all when already cancelled after the first failure', async () => {
    const clock = fakeClock();
    const a = scripted([NO_ROUTE, OK], clock);
    await run(a, clock, 'linux', () => false);
    expect(a.calls()).toBe(1);
    expect(clock.sleeps).toEqual([]);
  });
});

describe('isNoRoute', () => {
  it('spots adb’s no-route output, case-insensitively', () => {
    expect(
      isNoRoute(
        'Failed: Unable to start pairing client: unable to connect to 192.168.1.51:42599: No route to host',
      ),
    ).toBe(true);
    expect(isNoRoute('failed to connect to 192.168.1.51:37115: no route to host')).toBe(true);
    expect(isNoRoute("failed to connect to '192.168.1.51:37115': Connection refused")).toBe(false);
    expect(isNoRoute('Failed: Wrong password or connection was dropped.')).toBe(false);
  });
});
