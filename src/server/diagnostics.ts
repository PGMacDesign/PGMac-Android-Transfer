import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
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

export interface NetInterface {
  name: string;
  address: string;
  prefix: number;
}

export interface DiagnosticsInput {
  generatedAt: Date;
  appVersion: string;
  runtime: string;
  os: string;
  home: string;
  adb: {
    path: string | null;
    /** Where the path came from: Settings, ADB_PATH, or found automatically. */
    source: 'settings' | 'ADB_PATH' | 'automatic';
    version: string | null;
    /** `adb mdns check`, which says whether this adb can discover phones itself. */
    mdnsCheck: string | null;
    devices: string | null;
  };
  session: {
    state: string;
    transport: string | null;
    host: string | null;
    error: string | null;
  };
  pairing: { mode: string; status: string; error: string | null } | null;
  settings: { defaultDeviceIp: string | null; maxConcurrent: number };
  interfaces: NetInterface[];
  events: string[];
  /** Values that must never appear, such as the API token. */
  secrets: string[];
  /** The account name, which adb's messages can include ("user alice is not in the plugdev group"). */
  user: string;
}

/** Folders adb is commonly installed in, shown as they are; any other path is not shown. */
const KNOWN_ADB_DIRS = [
  '/usr/bin',
  '/usr/local/bin',
  '/opt/homebrew/bin',
  '/bin',
  '~/Android/Sdk/platform-tools',
  '~/Library/Android/sdk/platform-tools',
];

/**
 * adb's location if it's a standard one, or just "a custom location": a path the user chose can
 * name their projects or clients, and the report promises no file names.
 */
export function describeAdbPath(p: string, home: string): string {
  const shown = home.length > 1 && p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p;
  const i = shown.lastIndexOf('/');
  return KNOWN_ADB_DIRS.includes(shown.slice(0, i)) && shown.slice(i + 1) === 'adb'
    ? shown
    : 'a custom location';
}

const isIPv4 = (s: string) =>
  /^(?:\d{1,3}\.){3}\d{1,3}$/.test(s) && s.split('.').every((n) => Number(n) <= 255);

const toInt = (ip: string) => ip.split('.').reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;
const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;

/**
 * For each phone address the app tried, which of this computer's interfaces share its subnet.
 * Worked out from the real addresses, since masking hides the part that decides it.
 */
export function subnetLines(targets: string[], interfaces: NetInterface[]): string[] {
  return [...new Set(targets)]
    .filter((t) => isIPv4(t) && !t.startsWith('127.'))
    .map((t) => {
      const same = interfaces.filter((i) => {
        const mask = i.prefix === 0 ? 0 : (~0 << (32 - i.prefix)) >>> 0;
        return (toInt(t) & mask) >>> 0 === (toInt(i.address) & mask) >>> 0;
      });
      return same.length
        ? `${t}: same subnet as ${same.map((i) => i.name).join(', ')}`
        : `${t}: not on any of this computer's subnets`;
    });
}

/** A host setting shown only if it's an IPv4 address (masked later); a name could identify. */
function maskHost(h: string | null): string | null {
  return h === null || isIPv4(h) ? h : '<host name>';
}

export function renderDiagnostics(d: DiagnosticsInput): string {
  const targets = [
    ...(d.session.host ? [d.session.host] : []),
    ...d.events.flatMap((e) => (/\[adb\] (?:pair|connect) /.test(e) ? (e.match(IPV4) ?? []) : [])),
  ];
  const subnets = subnetLines(targets, d.interfaces);
  const adbPath = d.adb.path ? describeAdbPath(d.adb.path, d.home) : null;
  const lines = [
    'PGMac Android Transfer diagnostics',
    `Generated: ${d.generatedAt.toISOString()}`,
    '',
    `App: ${d.appVersion}, ${d.runtime}`,
    `System: ${d.os}`,
    '',
    `adb: ${adbPath ?? 'not found'} (${d.adb.source})`,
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
    `Settings: default device IP ${maskHost(d.settings.defaultDeviceIp) ?? 'unset'}, ${d.settings.maxConcurrent} parallel transfers`,
    '',
    'Network interfaces:',
    ...(d.interfaces.length
      ? d.interfaces.map((i) => `  ${i.name} ${i.address}/${i.prefix}`)
      : ['  none found']),
    ...(subnets.length ? ['', 'Phone addresses tried:', ...subnets.map((l) => `  ${l}`)] : []),
    '',
    `Recent pairing and connection events (${d.events.length}):`,
    ...(d.events.length ? d.events.map((e) => `  ${e}`) : ['  none yet']),
  ];
  let text = lines.join('\n');
  // `adb version` prints "Installed as <path>", in events from any adb used since the start.
  text = text.replace(
    /Installed as (\S+)/g,
    (_m, p: string) => `Installed as ${describeAdbPath(p, d.home)}`,
  );
  if (d.adb.path && adbPath) text = text.split(d.adb.path).join(adbPath);
  for (const secret of d.secrets) if (secret) text = text.split(secret).join('[hidden]');
  text = maskDiagnostics(text, d.home);
  if (d.user.length > 1) {
    const name = d.user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Only where it's the account (adb's "user <name>", a path segment), not inside other words.
    text = text.replace(new RegExp(`(?<=\\buser |/)${name}(?![\\w-])`, 'g'), '<user>');
  }
  return text + '\n';
}

/**
 * Hides what identifies the user or their network before the text leaves the app: the home
 * folder (it holds the user name), the last part of every IPv4 address except loopback, IPv6
 * addresses and `.local` host names, and phone serial numbers. The rest of an IPv4 address is
 * kept so the subnets still read.
 */
export function maskDiagnostics(text: string, home: string): string {
  let out = text;
  if (home.length > 1) out = out.split(home).join('~');
  out = out.replace(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g, (m, a: string, b, c) =>
    a === '127' ? m : `${a}.${b}.${c}.x`,
  );
  // Bracketed, as adb writes an IPv6 address with a port.
  out = out.replace(/\[([^\]\s]+)\]/g, (m, inner: string) =>
    isIP(inner.replace(/%.*$/, '')) === 6 ? '[ipv6]' : m,
  );
  // Bare: two or more colons with "::" or a hex letter, which times like 17:55:54 never have.
  // A trailing number may be the port the app added (host:port), so it stays visible.
  out = out.replace(/(?<![\w:])(?:[0-9A-Fa-f]{0,4}:){2,}[0-9A-Fa-f]{0,4}(?![\w:])/g, (m) => {
    if (!m.includes('::') && !/[a-fA-F]/.test(m)) return m;
    const port = /:(\d{2,5})$/.exec(m)?.[1];
    return port ? `<ipv6>:${port}` : '<ipv6>';
  });
  out = out.replace(/\b[\w-]+\.local\b/g, '<host>.local');
  // adb's mDNS names embed the serial: adb-<serial>-<random>.
  out = out.replace(/\badb-[A-Za-z0-9]+-([A-Za-z0-9]+)\b/g, 'adb-<serial>-$1');
  return out;
}

/**
 * `adb devices -l` with each serial or host name replaced, keeping IPv4 addresses (masked
 * later), emulators, ports, the state, transport and model.
 */
export function maskDeviceList(out: string): string {
  const rows = out
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('List of') && !l.startsWith('*'));
  if (!rows.length) return 'none attached';
  return rows
    .map((row, i) => {
      const [serial = '', ...rest] = row.split(/\s+/);
      const port = /:(\d+)$/.exec(serial)?.[1];
      const host = port ? serial.slice(0, -(port.length + 1)) : serial;
      const mdns = serial.includes('._adb-tls-connect.') ? ' (found by mDNS)' : '';
      const shown =
        /^emulator-\d+$/.test(serial) || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)
          ? serial
          : `<device ${i + 1}>${port ? `:${port}` : ''}${mdns}`;
      return [shown, ...rest].join(' ');
    })
    .join('; ');
}

export function networkInterfaces(): NetInterface[] {
  const out: NetInterface[] = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const prefix = Number(a.cidr?.split('/')[1] ?? 32);
      out.push({ name, address: a.address, prefix });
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
