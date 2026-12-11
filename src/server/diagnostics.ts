import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import type { AdbTraceEntry } from './adb/adb.ts';

/**
 * The recent pairing and connection history, kept in memory so a user can copy it from the app
 * even when the log file is out of reach (browser mode has none).
 */
export class EventLog {
  private readonly max: number;
  private readonly entries: { at: number; text: string }[] = [];
  constructor(max = 200) {
    this.max = max;
  }
  add(text: string, at = Date.now()) {
    this.entries.push({ at, text });
    if (this.entries.length > this.max) this.entries.splice(0, this.entries.length - this.max);
  }
  lines(): string[] {
    return this.entries.map((e) => `${new Date(e.at).toISOString()} ${e.text}`);
  }
}

/** How an adb command reads in the log: what ran, how it ended, how long it took, what adb said. */
export function traceLine(e: AdbTraceEntry): string {
  const end = e.timedOut ? 'timed out' : e.code === null ? 'did not run' : `exit ${e.code}`;
  return `[adb] ${e.args.join(' ')} -> ${end} in ${e.ms} ms${e.output ? `: ${e.output}` : ''}`;
}

export interface DiagnosticsInput {
  generatedAt: Date;
  appVersion: string;
  runtime: string;
  os: string;
  home: string;
  adb: {
    path: string | null;
    version: string | null;
    /** `adb mdns check`, which says whether this adb can discover phones itself. */
    mdnsCheck: string | null;
    devices: string | null;
  };
  session: { state: string; transport: string | null; error: string | null };
  pairing: { mode: string; status: string; error: string | null } | null;
  settings: { defaultDeviceIp: string | null; adbPath: string | null; maxConcurrent: number };
  interfaces: string[];
  events: string[];
}

export function renderDiagnostics(d: DiagnosticsInput): string {
  const lines = [
    'PGMac Android Transfer diagnostics',
    `Generated: ${d.generatedAt.toISOString()}`,
    '',
    `App: ${d.appVersion}, ${d.runtime}`,
    `System: ${d.os}`,
    '',
    `adb: ${d.adb.path ?? 'not found'}`,
    `adb version: ${d.adb.version ?? 'unknown'}`,
    `adb mdns check: ${d.adb.mdnsCheck ?? 'not run'}`,
    `adb devices: ${d.adb.devices ?? 'not run'}`,
    '',
    `Session: ${d.session.state}${d.session.transport ? ` over ${d.session.transport}` : ''}`,
    `Session error: ${d.session.error ?? 'none'}`,
    d.pairing
      ? `Pairing: ${d.pairing.mode}, ${d.pairing.status}${d.pairing.error ? `: ${d.pairing.error}` : ''}`
      : 'Pairing: none',
    '',
    `Settings: default device IP ${d.settings.defaultDeviceIp ?? 'unset'}, adb path ${d.settings.adbPath ?? 'automatic'}, ${d.settings.maxConcurrent} parallel transfers`,
    '',
    'Network interfaces:',
    ...(d.interfaces.length ? d.interfaces.map((i) => `  ${i}`) : ['  none found']),
    '',
    `Recent pairing and connection events (${d.events.length}):`,
    ...(d.events.length ? d.events.map((e) => `  ${e}`) : ['  none yet']),
  ];
  return maskDiagnostics(lines.join('\n'), d.home) + '\n';
}

/**
 * Hides what identifies the user or their network before the text leaves the app: the home
 * folder (it holds the user name), the last part of every IPv4 address except loopback, and
 * phone serial numbers. The rest of an address is kept so a subnet mismatch still shows.
 */
export function maskDiagnostics(text: string, home: string): string {
  let out = text;
  if (home.length > 1) out = out.split(home).join('~');
  out = out.replace(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g, (m, a: string, b, c) =>
    a === '127' ? m : `${a}.${b}.${c}.x`,
  );
  // adb's mDNS names embed the serial: adb-<serial>-<random>.
  out = out.replace(/\badb-[A-Za-z0-9]+-([A-Za-z0-9]+)\b/g, 'adb-<serial>-$1');
  return out;
}

/** `adb devices -l` with each USB serial replaced, keeping the state, transport and model. */
export function maskDeviceList(out: string): string {
  const rows = out
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('List of') && !l.startsWith('*'));
  if (!rows.length) return 'none attached';
  return rows
    .map((row, i) => {
      const [serial = '', ...rest] = row.split(/\s+/);
      const keep =
        /^emulator-\d+$/.test(serial) || serial.includes(':') || serial.startsWith('adb-');
      return [keep ? serial : `<device ${i + 1}>`, ...rest].join(' ');
    })
    .join('; ');
}

export function interfaceLines(): string[] {
  const out: string[] = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      out.push(`${name} ${a.cidr ?? a.address}`);
    }
  }
  return out;
}

const run = (file: string, args: string[]) =>
  new Promise<string | null>((resolve) => {
    execFile(file, args, { timeout: 3000 }, (err, stdout) =>
      resolve(err ? null : stdout.trim() || null),
    );
  });

/** The OS by name and version, plus the Linux desktop session type, which affects docks. */
export async function describeOs(): Promise<string> {
  const base = `${process.platform} ${os.arch()}, kernel ${os.release()}`;
  if (process.platform === 'darwin') {
    const v = await run('/usr/bin/sw_vers', ['-productVersion']);
    return `macOS ${v ?? 'unknown'} (${base})`;
  }
  if (process.platform === 'linux') {
    const release = await readFile('/etc/os-release', 'utf8').catch(() => '');
    const name = /^PRETTY_NAME="?([^"\n]*)"?/m.exec(release)?.[1] ?? 'Linux';
    const session = [process.env.XDG_CURRENT_DESKTOP, process.env.XDG_SESSION_TYPE]
      .filter(Boolean)
      .join(' on ');
    return `${name} (${base})${session ? `, ${session}` : ''}`;
  }
  return base;
}

/** Browser mode or the desktop app, with the runtime versions that matter for bug reports. */
export function describeRuntime(): string {
  const electron = process.versions.electron;
  return electron
    ? `desktop app (Electron ${electron}, Node ${process.versions.node})`
    : `browser mode (Node ${process.versions.node})`;
}
