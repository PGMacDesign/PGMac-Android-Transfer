import { describe, expect, it } from 'vitest';
import { Adb, traceEntry, type AdbTraceEntry, type ExecResult } from '../src/server/adb/adb.ts';
import {
  EventLog,
  describeAdbPath,
  maskDeviceList,
  maskDiagnostics,
  renderDiagnostics,
  subnetLines,
  traceLine,
  type DiagnosticsInput,
} from '../src/server/diagnostics.ts';

const result = (stdout: string, code = 0): ExecResult => ({
  code,
  stdout,
  stderr: '',
  timedOut: false,
});

/** An Adb whose commands all return `stdout`, recording what it traces. */
function tracedAdb(stdout: string, code = 0) {
  const adb = new Adb('/fake/adb');
  const traced: AdbTraceEntry[] = [];
  adb.onTrace = (e) => traced.push(e);
  (adb as unknown as { run: () => Promise<ExecResult> }).run = async () => result(stdout, code);
  return { adb, traced };
}

describe('adb tracing', () => {
  it('cuts the pairing code or password out of the command and of adb’s output', () => {
    const e = traceEntry(
      ['pair', '192.168.1.51:42599', '483920'],
      result('Failed: pairing 192.168.1.51:42599 with 483920: No route to host', 1),
      3061,
    );
    expect(e.args).toEqual(['pair', '192.168.1.51:42599', '[code]']);
    expect(e.output).not.toContain('483920');
    expect(e.output).toContain('No route to host');
    expect(traceLine(e)).toBe(
      '[adb] pair 192.168.1.51:42599 [code] -> exit 1 in 3061 ms: Failed: pairing 192.168.1.51:42599 with [code]: No route to host',
    );
  });

  it('cuts the code wherever it appears: stderr, or pasted into the address too', () => {
    const e = traceEntry(
      ['pair', '483920:42599', '483920'],
      { code: 1, stdout: '', stderr: 'error: failed to pair with 483920', timedOut: false },
      12,
    );
    expect(e.args).toEqual(['pair', '[code]:42599', '[code]']);
    expect(traceLine(e)).not.toContain('483920');
  });

  it('cuts other hidden values out before shortening, so one straddling the cut is gone too', () => {
    const token = 'tok-0123456789abcdef';
    // The token starts 10 characters before the 400-character cut.
    const stdout = `${'x'.repeat(390)}${token}${'y'.repeat(50)}`;
    const e = traceEntry(['version'], result(stdout), 3, [token]);
    expect(e.output).not.toContain(token.slice(0, 10));
    expect(e.output).toContain('[hidden]');
  });

  it('traces pair, connect and adb checks with their timing, and nothing polled or on the device', async () => {
    const { adb, traced } = tracedAdb('connected to 192.168.1.51:37115');
    await adb.connect('192.168.1.51:37115');
    await adb.pair('192.168.1.51:42599', 'secret-pw');
    await adb.exec(['mdns', 'check']);
    await adb.exec(['devices', '-l']);
    await adb.exec(['mdns', 'services']);
    await adb.exec(['-s', 'abc', 'get-state']);
    await adb.shell('abc', "find -H '/sdcard/Private photos' -maxdepth 1");
    expect(traced.map((e) => e.args.slice(0, 2).join(' '))).toEqual([
      'connect 192.168.1.51:37115',
      'pair 192.168.1.51:42599',
      'mdns check',
    ]);
    expect(traced[1]!.args).toContain('[code]');
    expect(JSON.stringify(traced)).not.toContain('secret-pw');
    expect(traced.every((e) => e.ms >= 0)).toBe(true);
  });

  it('runs commands untraced when no one listens', async () => {
    const { adb, traced } = tracedAdb('ok');
    adb.onTrace = null;
    expect((await adb.exec(['version'])).stdout).toBe('ok');
    expect(traced).toEqual([]);
  });

  it('traces a command that could not run, then still fails it', async () => {
    const adb = new Adb(null);
    const traced: AdbTraceEntry[] = [];
    adb.onTrace = (e) => traced.push(e);
    await expect(adb.exec(['connect', '1.2.3.4:5555'])).rejects.toThrow(/adb was not found/);
    expect(traceLine(traced[0]!)).toMatch(/^\[adb\] connect 1\.2\.3\.4:5555 -> did not run in/);
  });
});

describe('masking', () => {
  it('hides the home folder, the last part of IPv4 addresses and phone serials', () => {
    const text = maskDiagnostics(
      'adb: /home/alice/Android/Sdk/platform-tools/adb\n' +
        'Found adb-4B271FDAP00A1B-Xyz12a at 192.168.1.51:42599 via 127.0.0.1',
      '/home/alice',
    );
    expect(text).toBe(
      'adb: ~/Android/Sdk/platform-tools/adb\nFound adb-<serial>-Xyz12a at 192.168.1.x:42599 via 127.0.0.1',
    );
  });

  it('keeps bracketed text that is not an IPv6 address, and masks a bare one whole', () => {
    expect(
      maskDiagnostics('[17:55:54] [transport.cpp:123] [fe80::1%en0]:5555 fd12::42:5555', '/h'),
    ).toBe('[17:55:54] [transport.cpp:123] [ipv6]:5555 <ipv6>');
    // No part of a bare address is kept as if it were a port.
    expect(maskDiagnostics('connect fd12::42', '/h')).toBe('connect <ipv6>');
  });

  it('hides bare IPv6 addresses but not times', () => {
    expect(
      maskDiagnostics('2026-12-11T17:55:54.488Z pair fe80::1c2b:3aff:fe4d:5e6f%en0 at 17:55', '/h'),
    ).toBe('2026-12-11T17:55:54.488Z pair <ipv6>%en0 at 17:55');
  });

  it('hides IPv6 addresses and .local host names', () => {
    expect(maskDiagnostics('connect [fd12:3456::42]:5555 and alice-phone.local:5555', '/h')).toBe(
      'connect [ipv6]:5555 and <host>.local:5555',
    );
    // Not a host name: the Linux log folder.
    expect(maskDiagnostics('~/.local/state/pgmac', '/h')).toBe('~/.local/state/pgmac');
  });

  it('replaces serials and host names in adb devices, keeping ports, IPv4 and emulators', () => {
    expect(
      maskDeviceList(
        'alice-phone.local:5555 device\nadb-4B27-Xy._adb-tls-connect._tcp device model:Pixel_9\n',
      ),
    ).toBe('<device 1>:5555 device; <device 2> (found by mDNS) device model:Pixel_9');
  });

  it('replaces USB serials in adb devices and keeps addresses and emulators', () => {
    expect(
      maskDeviceList(
        'List of devices attached\n4B271FDAP00A1B device usb:1-2 model:Pixel_9_Pro\n192.168.1.51:37115 device model:Pixel_9_Pro\nemulator-5554 offline\n',
      ),
    ).toBe(
      '<device 1> device usb:1-2 model:Pixel_9_Pro; 192.168.1.51:37115 device model:Pixel_9_Pro; emulator-5554 offline',
    );
    expect(maskDeviceList('List of devices attached\n\n')).toBe('none attached');
  });
});

describe('adb location', () => {
  it('shows standard install folders and hides any other path', () => {
    expect(describeAdbPath('/home/alice/Android/Sdk/platform-tools/adb', '/home/alice')).toBe(
      '~/Android/Sdk/platform-tools/adb',
    );
    expect(describeAdbPath('/opt/homebrew/bin/adb', '/Users/alice')).toBe('/opt/homebrew/bin/adb');
    expect(describeAdbPath('/Users/alice/Clients/Acme/adb-wrapper', '/Users/alice')).toBe(
      'a custom location',
    );
    expect(describeAdbPath('/Volumes/alice/tools/adb', '/Users/alice')).toBe('a custom location');
    // A renamed wrapper in a standard folder still names something private.
    expect(describeAdbPath('/usr/local/bin/acme-client-adb', '/Users/alice')).toBe(
      'a custom location',
    );
  });
});

describe('subnets', () => {
  const ifaces = [
    { name: 'en0', address: '192.168.1.10', prefix: 25 },
    { name: 'en1', address: '10.0.0.5', prefix: 8 },
  ];
  it('decides from the real addresses, so a /25 split shows even though masking hides it', () => {
    expect(subnetLines(['192.168.1.20', '192.168.1.200', '10.9.9.9'], ifaces)).toEqual([
      '192.168.1.20: same subnet as en0',
      "192.168.1.200: not on any of this computer's subnets",
      '10.9.9.9: same subnet as en1',
    ]);
  });

  it('only checks IPv4 addresses', () => {
    expect(subnetLines(['phone.corp.example', 'fd12::42', '300.1.1.1'], ifaces)).toEqual([]);
  });
});

describe('EventLog', () => {
  it('keeps only the most recent lines, oldest first', () => {
    const log = new EventLog(2);
    log.add('one', 0);
    log.add('two', 1000);
    log.add('three', 2000);
    expect(log.lines()).toEqual(['1970-01-01T00:00:01.000Z two', '1970-01-01T00:00:02.000Z three']);
  });
});

describe('renderDiagnostics', () => {
  const input: DiagnosticsInput = {
    generatedAt: new Date('2026-12-11T18:00:00Z'),
    appVersion: '0.3.1',
    runtime: 'desktop app (Electron 44.7.0, Node 24.0.0)',
    os: 'Pop!_OS 24.04 LTS (linux x64, kernel 6.8.0), COSMIC on wayland',
    home: '/home/alice',
    adb: {
      path: '/home/alice/Android/Sdk/platform-tools/adb',
      source: 'automatic',
      version: '37.0.3',
      mdnsCheck: 'mdns daemon version [Openscreen discovery 0.0.0]',
      devices: 'none attached',
    },
    session: { state: 'idle', transport: null, host: null, error: null },
    pairing: { mode: 'qr', status: 'error', error: 'Could not reach the phone at that address.' },
    settings: { defaultDeviceIp: '192.168.1.51', maxConcurrent: 3 },
    interfaces: [{ name: 'enp7s0', address: '192.168.1.56', prefix: 22 }],
    events: ['2026-12-11T17:55:57.552Z [adb] pair 192.168.1.51:42599 [code] -> exit 1 in 3061 ms'],
    secrets: ['tok-123'],
    user: 'alice',
  };

  it('lays out every section, masked', () => {
    const text = renderDiagnostics(input);
    for (const want of [
      'App: 0.3.1, desktop app (Electron 44.7.0, Node 24.0.0)',
      'System: Pop!_OS 24.04 LTS',
      'adb: ~/Android/Sdk/platform-tools/adb (automatic)',
      'Phone addresses tried:',
      '  192.168.1.x: same subnet as enp7s0',
      'adb mdns check: mdns daemon version',
      'Pairing: qr, error: Could not reach the phone at that address.',
      'default device IP 192.168.1.x',
      '  enp7s0 192.168.1.x/22',
      'pair 192.168.1.x:42599 [code] -> exit 1 in 3061 ms',
    ]) {
      expect(text).toContain(want);
    }
    expect(text).not.toContain('/home/alice');
    expect(text).not.toContain('192.168.1.51');
  });

  it('hides secrets and a custom adb path, including where adb’s own output repeats it', () => {
    const text = renderDiagnostics({
      ...input,
      adb: { ...input.adb, path: '/home/alice/Clients/Acme/adb', source: 'settings' },
      events: [
        '[adb] version -> exit 0 in 4 ms: Version 37.0.3 | Installed as /home/alice/Clients/Acme/adb',
        '[adb] connect 192.168.1.51:5555 -> exit 1 in 9 ms: env API_TOKEN=tok-123',
      ],
    });
    expect(text).toContain('adb: a custom location (settings)');
    expect(text).toContain('Installed as a custom location');
    expect(text).not.toContain('Acme');
    expect(text).not.toContain('tok-123');
    expect(text).toContain('API_TOKEN=[hidden]');
  });

  it('hides a host name setting and adb paths from earlier events', () => {
    const text = renderDiagnostics({
      ...input,
      settings: { defaultDeviceIp: 'phone.corp.example', maxConcurrent: 3 },
      events: ['[adb] version -> exit 0 in 4 ms: Version 37 | Installed as /opt/acme/old-adb'],
    });
    expect(text).toContain('default device IP <host name>');
    expect(text).toContain('Installed as a custom location');
    expect(text).not.toContain('corp.example');
    expect(text).not.toContain('acme');
  });

  it('hides the account name where adb mentions it', () => {
    const text = renderDiagnostics({
      ...input,
      adb: {
        ...input.adb,
        devices: 'error: insufficient permissions; user alice is not in the plugdev group',
      },
    });
    expect(text).toContain('user <user> is not in the plugdev group');
    expect(text).not.toMatch(/\balice\b/);
  });

  it('leaves the account name inside other words, such as a package name', () => {
    const text = renderDiagnostics({
      ...input,
      user: 'android',
      adb: {
        ...input.adb,
        devices:
          'user android is not in the plugdev group; install android-sdk-platform-tools-common',
      },
    });
    expect(text).toContain('user <user> is not in the plugdev group');
    expect(text).toContain('android-sdk-platform-tools-common');
  });

  it('says plainly when there is nothing to report', () => {
    const text = renderDiagnostics({
      ...input,
      adb: { path: null, source: 'automatic', version: null, mdnsCheck: null, devices: null },
      pairing: null,
      interfaces: [],
      events: [],
    });
    expect(text).toContain('adb: not found (automatic)');
    expect(text).toContain('Pairing: none');
    expect(text).toContain('  none found');
    expect(text).toContain('  none yet');
  });
});
