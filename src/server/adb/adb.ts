import { platformToolsAvailable, platformToolsDir } from '../platformTools.ts';
import { spawn, type ChildProcess } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { bonjourAvailable, bonjourServices } from './bonjour.ts';
import { retryOnNoRoute } from './retry.ts';
import {
  isNoRoute,
  parseBattery,
  parseConnectOutcome,
  parseDevices,
  adbTooOldError,
  noPairCommand,
  parseMdnsServices,
  parsePairResult,
  parseStatfs,
  type AttachedDevice,
  type ConnectResult,
  type MdnsService,
  staleServer,
  type PairCheck,
} from './parse.ts';
import type { BatteryInfo, Platform, StorageInfo } from '../../shared/protocol.ts';
import { currentPlatform } from '../platform.ts';

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export class AdbError extends Error {
  readonly result: ExecResult | null;
  constructor(message: string, result: ExecResult | null = null) {
    super(message);
    this.name = 'AdbError';
    this.result = result;
  }
}

/** Quotes a string for a POSIX shell (the device's `sh`). */
export function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

async function isExecutable(p: string): Promise<boolean> {
  try {
    await access(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Where to look for adb. Injectable so the search order can be tested without the real filesystem. */
export interface AdbSearch {
  env?: NodeJS.ProcessEnv;
  home?: string;
  /** Fixed install folders holding `adb`, checked after PATH. */
  fixedBins?: string[];
  /** Whether to include the app's own platform tools download; defaults to Linux x64. */
  appDownload?: boolean;
  /** Decides the order (see `adbCandidates`); defaults to this computer's. */
  platform?: Platform;
}

// A Dock or Finder launch gets launchd's PATH (/usr/bin:/bin:/usr/sbin:/sbin), which misses
// Homebrew, so its bin folders (Apple silicon, then Intel) are checked explicitly.
export const HOMEBREW_BINS = ['/opt/homebrew/bin', '/usr/local/bin'];

/**
 * Lists adb candidates in priority order: the explicit path, then PATH, Homebrew, $ANDROID_HOME
 * and $ANDROID_SDK_ROOT, the default SDK locations and (Linux x64) the app's own platform tools
 * download. On Linux the SDK folders come before PATH: a distribution's adb package (in
 * /usr/bin) is often too old to pair over WiFi, and someone who also put Google's platform tools
 * in an SDK folder wants those. On macOS Homebrew's adb is current, so PATH stays first.
 */
export function adbCandidates(explicit: string | undefined, search: AdbSearch = {}): string[] {
  const env = search.env ?? process.env;
  const home = search.home ?? os.homedir();
  const onPath = (env.PATH ?? '')
    .split(path.delimiter)
    .filter(Boolean)
    .map((dir) => path.join(dir, 'adb'));
  const fixed = (search.fixedBins ?? HOMEBREW_BINS).map((dir) => path.join(dir, 'adb'));
  const sdks: string[] = [];
  for (const name of ['ANDROID_HOME', 'ANDROID_SDK_ROOT']) {
    const v = env[name];
    if (v) sdks.push(path.join(v, 'platform-tools', 'adb'));
  }
  sdks.push(path.join(home, 'Library', 'Android', 'sdk', 'platform-tools', 'adb'));
  sdks.push(path.join(home, 'Android', 'Sdk', 'platform-tools', 'adb'));
  if (search.appDownload ?? platformToolsAvailable()) {
    sdks.push(path.join(platformToolsDir(env, home), 'adb'));
  }
  const ordered =
    (search.platform ?? currentPlatform()) === 'linux'
      ? [...sdks, ...onPath, ...fixed]
      : [...onPath, ...fixed, ...sdks];
  return explicit ? [explicit, ...ordered] : ordered;
}

/** Returns the first executable candidate from `adbCandidates`, or null. */
export async function resolveAdbPath(
  explicit: string | undefined,
  search: AdbSearch = {},
): Promise<string | null> {
  for (const c of adbCandidates(explicit, search)) {
    if (await isExecutable(c)) return c;
  }
  return null;
}

export interface ExecOptions {
  timeoutMs?: number;
  maxBuffer?: number;
  /** Kills the adb client when aborted. */
  signal?: AbortSignal;
}

/** One finished adb command, as kept for diagnostics. Secrets are already cut out. */
export interface AdbTraceEntry {
  /** The command after `adb`, with a pairing code or password replaced by `[code]`. */
  args: string[];
  code: number | null;
  timedOut: boolean;
  ms: number;
  /** stdout and stderr, trimmed and cut to a few hundred characters. */
  output: string;
}

/**
 * Commands worth keeping: the ones that pair and connect phones, and the adb checks. Polled
 * commands (`devices`, `mdns services`, `get-state`) would flood the log, and device commands
 * (`-s <serial> shell ...`) carry file names, so they're left out.
 */
const traced = (args: string[]) =>
  args[0] === 'pair' ||
  args[0] === 'connect' ||
  args[0] === 'disconnect' ||
  args[0] === 'version' ||
  (args[0] === 'mdns' && args[1] === 'check') ||
  args[0] === 'kill-server' ||
  args[0] === 'start-server';

/** Cuts a pairing secret (the third argument of `adb pair`) out of a command and its output. */
export function traceEntry(
  args: string[],
  r: { code: number | null; stdout: string; stderr: string; timedOut: boolean },
  ms: number,
  /** Other values to cut out everywhere, such as the API token. */
  hidden: string[] = [],
): AdbTraceEntry {
  const code = args[0] === 'pair' ? args[2] : undefined;
  const secrets: [string, string][] = [
    ...(code ? [[code, '[code]'] as [string, string]] : []),
    ...hidden.filter(Boolean).map((v): [string, string] => [v, '[hidden]']),
  ];
  // Applied to every argument and to the whole output before it's shortened, so a secret
  // pasted into another field or straddling the cut still disappears.
  const hide = (t: string) => secrets.reduce((s, [v, label]) => s.split(v).join(label), t);
  const output = hide(`${r.stdout}\n${r.stderr}`.trim().replace(/\s*\n\s*/g, ' | '));
  return {
    args: args.map(hide),
    code: r.code,
    timedOut: r.timedOut,
    ms,
    output: output.length > 400 ? `${output.slice(0, 400)}…` : output,
  };
}

/**
 * Thin wrapper over the adb CLI. Arguments are passed as an argv array (never through a
 * local shell); commands that run on the device go through `shell()` with explicit quoting.
 */
export class Adb {
  /** Decides whether "No route to host" is retried; tests set it to cover each platform. */
  platform: Platform = currentPlatform();
  /** Null until adb is found; `POST /api/adb/recheck` can set it later. */
  bin: string | null;
  /** Called after each pairing, connecting or adb check command (see `traced`). */
  onTrace: ((entry: AdbTraceEntry) => void) | null = null;
  /** Values traced entries must never contain, such as the API token. */
  traceHidden: string[] = [];
  constructor(bin: string | null) {
    this.bin = bin;
  }

  private requireBin(): string {
    if (!this.bin) throw new AdbError('adb was not found. Install Android platform tools.');
    return this.bin;
  }

  exec(args: string[], opts: ExecOptions = {}): Promise<ExecResult> {
    const trace = this.onTrace;
    if (!trace || !traced(args)) return this.run(args, opts);
    const started = performance.now();
    return this.run(args, opts).then(
      (r) => {
        trace(traceEntry(args, r, Math.round(performance.now() - started), this.traceHidden));
        return r;
      },
      (err: Error) => {
        const r = { code: null, stdout: '', stderr: err.message, timedOut: false };
        trace(traceEntry(args, r, Math.round(performance.now() - started), this.traceHidden));
        throw err;
      },
    );
  }

  private run(args: string[], opts: ExecOptions): Promise<ExecResult> {
    let bin: string;
    try {
      bin = this.requireBin();
    } catch (err) {
      return Promise.reject(err);
    }
    const timeoutMs = opts.timeoutMs ?? 15_000;
    const maxBuffer = opts.maxBuffer ?? 64 * 1024 * 1024;
    return new Promise((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], signal: opts.signal });
      } catch (err) {
        reject(new AdbError(`Could not run adb: ${(err as Error).message}`));
        return;
      }
      const out: Buffer[] = [];
      const errChunks: Buffer[] = [];
      let size = 0;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);
      child.stdout?.on('data', (d: Buffer) => {
        size += d.length;
        if (size > maxBuffer) child.kill('SIGKILL');
        else out.push(d);
      });
      child.stderr?.on('data', (d: Buffer) => errChunks.push(d));
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(new AdbError(`Could not run adb: ${err.message}`));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({
          code,
          stdout: Buffer.concat(out).toString('utf8'),
          stderr: Buffer.concat(errChunks).toString('utf8'),
          timedOut,
        });
      });
    });
  }

  /** Spawns a long-running adb command (push/pull). */
  spawn(args: string[]): ChildProcess {
    return spawn(this.requireBin(), args, { stdio: ['ignore', 'pipe', 'pipe'] });
  }

  async version(): Promise<string | null> {
    try {
      const r = await this.exec(['version'], { timeoutMs: 5000 });
      return /Version\s+(\S+)/.exec(r.stdout)?.[1] ?? /version\s+(\S+)/.exec(r.stdout)?.[1] ?? null;
    } catch {
      return null;
    }
  }

  async devices(): Promise<AttachedDevice[]> {
    const r = await this.exec(['devices', '-l'], { timeoutMs: 8000 });
    return parseDevices(r.stdout);
  }

  async mdnsServices(): Promise<MdnsService[]> {
    const [fromAdb, fromBonjour] = await Promise.all([
      this.exec(['mdns', 'services'], { timeoutMs: 8000 }).then((r) => parseMdnsServices(r.stdout)),
      bonjourAvailable() ? bonjourServices().catch(() => []) : [],
    ]);
    const seen = new Set(fromAdb.map((s) => `${s.kind}:${s.instance}`));
    return [...fromAdb, ...fromBonjour.filter((s) => !seen.has(`${s.kind}:${s.instance}`))];
  }

  /**
   * `retry` retries on Linux after "No route to host" (see `retryOnNoRoute`). Callers with their
   * own retry timing (a guessed address, the reconnect loop) leave it off.
   */
  async connect(
    addr: string,
    timeoutMs = 15_000,
    retry?: { stillWanted?: () => boolean },
  ): Promise<ConnectResult> {
    const once = async () => {
      const r = await this.exec(['connect', addr], { timeoutMs });
      const out = r.stdout + r.stderr;
      const value = parseConnectOutcome(out);
      return { value, noRoute: !value.ok && isNoRoute(out) };
    };
    if (!retry) return (await once()).value;
    return retryOnNoRoute(once, { platform: this.platform, stillWanted: retry.stillWanted });
  }

  async disconnect(serial: string): Promise<void> {
    await this.exec(['disconnect', serial], { timeoutMs: 5000 }).catch(() => undefined);
  }

  /**
   * False for an adb without the `pair` command (older than platform tools 30). Asked each
   * time rather than remembered: the user can replace adb at the same path. Running `adb pair`
   * with no arguments only prints usage, or "unknown command" on an old adb.
   */
  async supportsPair(): Promise<PairCheck> {
    if (!this.bin) return { ok: true };
    // Bounded on its own too: a wrapper's child can hold adb's output open past the kill.
    const deadline = new Promise<'late'>((resolve) =>
      setTimeout(() => resolve('late'), 6000).unref(),
    );
    const r = await Promise.race([
      this.exec(['pair'], { timeoutMs: 5000 }).catch((e: Error) => e),
      deadline,
    ]);
    // Unknown, not refused: pairing itself will report what's wrong.
    if (r === 'late' || (!(r instanceof Error) && r.timedOut)) return { ok: true };
    if (r instanceof Error) return { ok: false, error: r.message };
    // A shell wrapper reports the adb it runs as not executable (126) or missing (127).
    if (r.code === 126 || r.code === 127) {
      const said = `${r.stderr}\n${r.stdout}`.trim().split('\n')[0];
      return { ok: false, error: `Could not run adb (exit ${r.code})${said ? `: ${said}` : ''}` };
    }
    if (noPairCommand(`${r.stdout}\n${r.stderr}`)) {
      return { ok: false, error: adbTooOldError(this.platform), tooOld: true };
    }
    return { ok: true };
  }

  /**
   * Whether QR pairing can't work because the adb server refuses mDNS ("unknown host service")
   * and there's no Bonjour fallback. That is either a server an older adb started or an adb
   * built without mDNS; restarting the server fixes the first, pairing by code works for both.
   * Unknown (late, or any other answer) is not refused.
   */
  async qrUnavailable(): Promise<boolean> {
    if (!this.bin || bonjourAvailable()) return false;
    const m = await Promise.race([
      this.exec(['mdns', 'check'], { timeoutMs: 5000 }).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000).unref()),
    ]);
    return !!m && !m.timedOut && staleServer(`${m.stdout}\n${m.stderr}`);
  }

  /**
   * Stops the adb server and starts a new one from this adb, failing if the old one won't stop. Other tools using adb lose their
   * connections, so this runs only when the user asks for it (`POST /api/adb/restart-server`).
   */
  async restartServer(): Promise<void> {
    // Each step is bounded on its own too: a wrapper's child can hold adb's output open past the
    // kill, and a restart that never settles would keep sessions refused (see the route).
    const bounded = (args: string[], ms: number) =>
      Promise.race([
        this.exec(args, { timeoutMs: ms }),
        new Promise<ExecResult>((resolve) =>
          setTimeout(
            () => resolve({ code: null, stdout: '', stderr: '', timedOut: true }),
            ms + 1000,
          ).unref(),
        ),
      ]);
    const stop = await bounded(['kill-server'], 10_000);
    const stopped = `${stop.stderr}\n${stop.stdout}`;
    // kill-server also fails when no server is listening (connection refused), which is what
    // it was for; any other failure may mean the old server is still there.
    if (stop.timedOut || (stop.code !== 0 && !/connection refused/i.test(stopped))) {
      const said = stopped.trim().split('\n')[0];
      throw new AdbError(`Could not stop the adb server${said ? `: ${said}` : ''}.`, stop);
    }
    const start = await bounded(['start-server'], 15_000);
    if (start.timedOut || start.code !== 0) {
      const said = `${start.stderr}\n${start.stdout}`.trim().split('\n')[0];
      throw new AdbError(`Could not start the adb server${said ? `: ${said}` : ''}.`, start);
    }
  }

  /** Retries on Linux after "No route to host" while `stillWanted` holds (see `retryOnNoRoute`). */
  async pair(addr: string, code: string, stillWanted?: () => boolean) {
    return retryOnNoRoute(
      async () => {
        const r = await this.exec(['pair', addr, code], { timeoutMs: 30_000 });
        const out = r.stdout + '\n' + r.stderr;
        const value = parsePairResult(out);
        return { value, noRoute: !value.ok && isNoRoute(out) };
      },
      { platform: this.platform, stillWanted },
    );
  }

  async getState(serial: string, timeoutMs = 2500): Promise<string | null> {
    try {
      const r = await this.exec(['-s', serial, 'get-state'], { timeoutMs });
      if (r.code !== 0 || r.timedOut) return null;
      return r.stdout.trim() || null;
    } catch {
      return null;
    }
  }

  /** Runs `cmd` with the device's shell. Callers quote paths with `shQuote`. */
  shell(serial: string, cmd: string, opts: ExecOptions = {}): Promise<ExecResult> {
    return this.exec(['-s', serial, 'shell', cmd], opts);
  }

  async getprop(serial: string, key: string): Promise<string> {
    const r = await this.shell(serial, `getprop ${shQuote(key)}`, { timeoutMs: 5000 });
    return r.stdout.trim();
  }

  async battery(serial: string): Promise<BatteryInfo | null> {
    const r = await this.shell(serial, 'dumpsys battery', { timeoutMs: 8000 });
    return r.code === 0 ? parseBattery(r.stdout) : null;
  }

  async storage(serial: string, dir = '/sdcard/'): Promise<StorageInfo | null> {
    const r = await this.shell(serial, `stat -f -c '%a %b %S' ${shQuote(dir)}`, {
      timeoutMs: 8000,
    });
    return r.code === 0 ? parseStatfs(r.stdout) : null;
  }
}
