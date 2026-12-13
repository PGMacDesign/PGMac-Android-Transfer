import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { PairTab } from '../pairTabs.ts';
import type {
  AdbStatus,
  Candidate,
  Conflict,
  ConflictDecision,
  LastAddressResponse,
  PairCodeRequest,
  PairingSnapshot,
  Settings,
} from '../../shared/protocol.ts';
import { fmtBytes, fmtCountdown, fmtDate, iconFor } from '../format.ts';
import {
  adbPlaceholder,
  deviceIpHint,
  deviceIpPlaceholder,
  editField,
  initialSettingsForm,
  settingsDialog,
  type SettingsField,
} from '../settingsForm.ts';
import { DownloadAdb } from './DownloadAdb.tsx';
import { RestartAdbServer } from './RestartAdbServer.tsx';
import { Icon, Modal, Spinner, useNow } from './ui.tsx';

// ------------------------------------------------------------ searching

export function SearchingModal({ onCancel }: { onCancel: () => void }) {
  return (
    <Modal onDismiss={onCancel}>
      <div
        className="dialog padded searching"
        role="dialog"
        aria-modal="true"
        aria-label="Searching for devices"
      >
        <div className="lead">
          <Spinner size={18} />
          <h2>Looking for devices on your network…</h2>
        </div>
        <div className="muted" style={{ lineHeight: 1.5 }}>
          Checking paired devices over Wireless debugging and USB. This usually takes a few seconds.
        </div>
        <div className="row-end">
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------ device picker

const TYPE = {
  wifi: { label: 'WiFi', icon: 'wifi' },
  usb: { label: 'USB', icon: 'usb' },
  emulator: { label: 'Emulator', icon: 'memory' },
} as const;

export function DevicePickerModal({
  candidates,
  connectingId,
  onConnect,
  onPair,
  onCancel,
}: {
  candidates: Candidate[];
  connectingId: string | null;
  onConnect: (id: string) => void;
  onPair: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal onDismiss={onCancel}>
      <div className="dialog picker" role="dialog" aria-modal="true" aria-label="Choose a device">
        <div className="picker-head">
          <h2>Choose a device</h2>
          <div className="dlg-sub">
            {candidates.length === 1 ? '1 device found' : `${candidates.length} devices found`} on
            your network and USB.
          </div>
        </div>
        <div className="picker-list">
          {candidates.map((c) => {
            const t = TYPE[c.transport];
            const connecting = connectingId === c.id;
            return (
              <div className="device" key={c.id}>
                <div className="glyph">
                  <Icon name={c.transport === 'emulator' ? 'developer_board' : 'smartphone'} />
                </div>
                <div className="info">
                  <div className="model">
                    <span>{c.model ?? 'Android device'}</span>
                    {c.lastUsed ? <span className="last">Last used</span> : null}
                  </div>
                  <div className="addr">{c.address}</div>
                </div>
                <span className="chip">
                  <Icon name={t.icon} />
                  {t.label}
                </span>
                <button
                  className="btn primary"
                  disabled={connectingId !== null}
                  onClick={() => onConnect(c.id)}
                >
                  {connecting ? <Spinner /> : null}
                  {connecting ? 'Connecting' : 'Connect'}
                </button>
              </div>
            );
          })}
        </div>
        <div className="picker-foot">
          <button className="btn link" onClick={onPair}>
            <Icon name="add" />
            Pair a new device
          </button>
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------ pairing

export function PairModal({
  pairing,
  tab,
  onTab,
  onRetryQr,
  onSubmitCode,
  onClose,
  download,
  onInstallAdb,
  onAdbInstalled,
  onRestartAdbServer,
  onConnectAddress,
  onLoadLastAddress,
}: {
  pairing: PairingSnapshot | null;
  tab: PairTab;
  onTab: (t: PairTab) => void;
  onRetryQr: () => void;
  onSubmitCode: (req: PairCodeRequest) => Promise<void>;
  onClose: () => void;
  download: AdbStatus['download'];
  onInstallAdb: () => Promise<AdbStatus>;
  onAdbInstalled: (status: AdbStatus) => void;
  onRestartAdbServer: () => Promise<unknown>;
  onConnectAddress: (host: string, port: number) => Promise<void>;
  onLoadLastAddress: () => Promise<LastAddressResponse>;
}) {
  const success = pairing?.status === 'success';
  return (
    <Modal onDismiss={onClose}>
      <div className="dialog pair" role="dialog" aria-modal="true" aria-label="Pair a new device">
        <div className="pair-head">
          <h2>Pair a new device</h2>
          <button className="icon-btn" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        {success ? (
          <div className="pair-success">
            <div className="ok">
              <Icon name="check" />
            </div>
            <h2>{pairing.deviceName ? `Paired with ${pairing.deviceName}.` : 'Paired.'}</h2>
            <div className="connecting">
              <Spinner />
              Connecting…
            </div>
          </div>
        ) : (
          <>
            <div className="tabs" role="tablist">
              <button
                role="tab"
                aria-selected={tab === 'qr'}
                className={`tab${tab === 'qr' ? ' on' : ''}`}
                onClick={() => onTab('qr')}
              >
                <Icon name="qr_code_2" />
                QR code
              </button>
              <button
                role="tab"
                aria-selected={tab === 'code'}
                className={`tab${tab === 'code' ? ' on' : ''}`}
                onClick={() => onTab('code')}
              >
                <Icon name="pin" />
                Pairing code
              </button>
              <button
                role="tab"
                aria-selected={tab === 'address'}
                className={`tab${tab === 'address' ? ' on' : ''}`}
                onClick={() => onTab('address')}
              >
                <Icon name="lan" />
                Connect by address
              </button>
            </div>
            {tab === 'qr' ? (
              <QrPane pairing={pairing?.mode === 'qr' ? pairing : null} onRetry={onRetryQr} />
            ) : tab === 'code' ? (
              <CodePane
                pairing={pairing?.mode === 'code' ? pairing : null}
                onSubmit={onSubmitCode}
              />
            ) : (
              <AddressPane onConnect={onConnectAddress} loadLast={onLoadLastAddress} />
            )}
            {/* Only for an adb too old to pair: a newer one is the whole fix. */}
            {tab !== 'address' &&
            pairing?.status === 'error' &&
            pairing.needsNewerAdb &&
            download ? (
              <DownloadAdb
                download={download}
                install={onInstallAdb}
                onInstalled={onAdbInstalled}
              />
            ) : null}
            {tab !== 'address' && pairing?.status === 'error' && pairing.connectByAddress ? (
              <div className="pair-actions">
                <button className="btn primary" onClick={() => onTab('address')}>
                  <Icon name="lan" />
                  Connect by address
                </button>
              </div>
            ) : null}
            {tab !== 'address' && pairing?.status === 'error' && pairing.restartAdbServer ? (
              <RestartAdbServer restart={onRestartAdbServer} />
            ) : null}
          </>
        )}
      </div>
    </Modal>
  );
}

function QrPane({ pairing, onRetry }: { pairing: PairingSnapshot | null; onRetry: () => void }) {
  const waiting = pairing?.status === 'waiting' || pairing?.status === 'pairing';
  const now = useNow(500, waiting);
  const timedOut = pairing?.status === 'timeout';
  const failed = pairing?.status === 'error';
  return (
    <div className="pair-qr">
      <div className={`qr-box${timedOut || failed ? ' expired' : ''}`}>
        {pairing?.qrSvg ? (
          // Server-generated SVG from the qrcode library; contains no user input.
          <div
            className="qr"
            aria-label="Pairing QR code"
            role="img"
            dangerouslySetInnerHTML={{ __html: pairing.qrSvg }}
          />
        ) : (
          // No code when the attempt failed before showing one (an adb that can't pair).
          <div className="placeholder">{failed ? null : <Spinner size={18} />}</div>
        )}
        {timedOut || failed ? (
          <div className="overlay">
            <div>{timedOut ? 'Code expired' : 'Pairing failed'}</div>
            <button className="btn primary" onClick={onRetry}>
              <Icon name="replay" />
              Try again
            </button>
          </div>
        ) : null}
      </div>
      <div className="steps">
        {/* No scanning steps when there was never a code to scan. */}
        {failed && !pairing?.qrSvg ? null : (
          <>
            <Step n={1}>
              On your phone, open Settings › Developer options › Wireless debugging.
            </Step>
            <Step n={2}>Tap Pair device with QR code.</Step>
            <Step n={3}>Scan this code with the scanner that opens (not the Camera app).</Step>
          </>
        )}
        <div className="spacer" />
        {waiting && pairing ? (
          <div className="pair-status">
            <span style={{ color: 'var(--accent-ink)', display: 'flex' }}>
              <Spinner size={14} />
            </span>
            <span className="grow">
              {pairing.status === 'pairing' ? 'Pairing…' : 'Waiting for your phone…'}
            </span>
            <span className="num">{fmtCountdown(pairing.expiresAt - now)}</span>
          </div>
        ) : null}
        {timedOut ? (
          <div className="pair-status bad">
            <Icon name="timer_off" />
            Timed out. Nothing scanned the code.
          </div>
        ) : null}
        {failed ? (
          <div className="pair-status bad">
            <Icon name="error" />
            {pairing.error ?? 'Pairing failed.'}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <div className="step">
      <span className="step-n">{n}</span>
      <span style={{ textWrap: 'pretty' }}>{children}</span>
    </div>
  );
}

function CodePane({
  pairing,
  onSubmit,
}: {
  pairing: PairingSnapshot | null;
  onSubmit: (req: PairCodeRequest) => Promise<void>;
}) {
  const [ip, setIp] = useState('');
  const [port, setPort] = useState('');
  const [code, setCode] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const busy = submitting || pairing?.status === 'pairing';
  const serverError =
    pairing?.status === 'error' || pairing?.status === 'timeout'
      ? (pairing.error ?? 'Pairing failed.')
      : null;
  const error = localError ?? serverError;

  const submit = async () => {
    const host = ip.trim();
    const p = Number(port.trim());
    if (!/^\d{6}$/.test(code)) return setLocalError('Enter the 6-digit code shown on your phone.');
    if (!host || !Number.isInteger(p) || p <= 0 || p > 65535)
      return setLocalError(
        'Enter the IP address and port shown under “Pair device with pairing code”.',
      );
    setLocalError(null);
    setSubmitting(true);
    try {
      await onSubmit({ host, port: p, code });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="pair-code">
      <Step n={1}>
        On your phone, open Wireless debugging and tap Pair device with pairing code.
      </Step>
      <Step n={2}>Enter the IP address, port and 6-digit code it shows.</Step>
      <div className="field-grid">
        <label className="field">
          IP address
          <input
            value={ip}
            onChange={(e) => setIp(e.target.value)}
            placeholder="192.168.1.42"
            inputMode="decimal"
          />
        </label>
        <label className="field">
          Port
          <input
            value={port}
            onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))}
            placeholder="41827"
            inputMode="numeric"
          />
        </label>
      </div>
      <label className="field">
        Pairing code
        <input
          className={`code${error ? ' invalid' : ''}`}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submit();
          }}
          placeholder="••••••"
          maxLength={6}
          inputMode="numeric"
          autoComplete="one-time-code"
        />
      </label>
      {error ? (
        <div className="alert" role="alert">
          <Icon name="error" fill />
          <span>{error}</span>
        </div>
      ) : null}
      <div className="pair-actions">
        <button className="btn primary" onClick={() => void submit()} disabled={busy}>
          {busy ? <Spinner /> : null}
          {busy ? 'Pairing…' : 'Pair'}
        </button>
      </div>
    </div>
  );
}

/**
 * Connects to a phone that is already paired, by the address on its Wireless debugging screen.
 * For networks where mDNS never shows the phone, so Start Session and pairing can't find it.
 */
function AddressPane({
  onConnect,
  loadLast,
}: {
  onConnect: (host: string, port: number) => Promise<void>;
  loadLast: () => Promise<LastAddressResponse>;
}) {
  const [ip, setIp] = useState('');
  const [port, setPort] = useState('');
  // The saved host and port belong together: once the user types either, neither is filled in.
  const edited = useRef(false);
  useEffect(() => {
    let live = true;
    loadLast()
      .then(({ address }) => {
        if (!live || !address || edited.current) return;
        setIp(address.host);
        setPort(address.port === null ? '' : String(address.port));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [loadLast]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Enter isn't blocked by the disabled button, and state lags a fast second press.
  const inFlight = useRef(false);

  const submit = async () => {
    if (inFlight.current) return;
    const host = ip.trim();
    const p = Number(port.trim());
    if (!host || !Number.isInteger(p) || p <= 0 || p > 65535) {
      return setError('Enter the IP address and port shown under “IP address & Port”.');
    }
    setError(null);
    inFlight.current = true;
    setBusy(true);
    try {
      await onConnect(host, p);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="pair-code">
      <Step n={1}>
        Pair the phone first, if you haven’t. Then open Wireless debugging on the phone.
      </Step>
      <Step n={2}>
        Enter the IP address and port shown under IP address &amp; Port at the top of that screen
        (not the pairing port).
      </Step>
      <div className="field-grid">
        <label className="field">
          IP address
          <input
            value={ip}
            onChange={(e) => {
              edited.current = true;
              setIp(e.target.value);
            }}
            placeholder="192.168.1.42"
            inputMode="decimal"
          />
        </label>
        <label className="field">
          Port
          <input
            value={port}
            onChange={(e) => {
              edited.current = true;
              setPort(e.target.value.replace(/\D/g, ''));
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void submit();
            }}
            placeholder="37115"
            inputMode="numeric"
          />
        </label>
      </div>
      {error ? (
        <div className="alert" role="alert">
          <Icon name="error" fill />
          <span>{error}</span>
        </div>
      ) : null}
      <div className="pair-actions">
        <button className="btn primary" onClick={() => void submit()} disabled={busy}>
          {busy ? <Spinner /> : null}
          {busy ? 'Connecting…' : 'Connect'}
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ conflicts

export interface ConflictState {
  batchId: string;
  destLabel: string;
  itemCount: number;
  conflicts: Conflict[];
  /** "On Pixel 8 Pro" / "On This Mac". */
  existingLabel: string;
  incomingLabel: string;
}

function metaText(isDir: boolean, size: number): string {
  if (isDir) return size > 0 ? `Folder · ${fmtBytes(size)}` : 'Folder';
  return fmtBytes(size);
}

export function ConflictModal({
  state,
  now,
  onResolve,
  onCancel,
}: {
  state: ConflictState;
  now: number;
  onResolve: (decisions: Record<string, ConflictDecision>) => void;
  onCancel: () => void;
}) {
  const [applyAll, setApplyAll] = useState(true);
  const [idx, setIdx] = useState(0);
  const [decisions, setDecisions] = useState<Record<string, ConflictDecision>>({});
  const { conflicts, itemCount } = state;
  const n = conflicts.length;
  const cur = conflicts[Math.min(idx, n - 1)]!;

  const choose = (choice: ConflictDecision) => {
    const next = { ...decisions };
    if (applyAll) {
      for (const c of conflicts.slice(idx)) next[c.name] = choice;
      return onResolve(next);
    }
    next[cur.name] = choice;
    if (idx + 1 < n) {
      setDecisions(next);
      setIdx(idx + 1);
      return;
    }
    onResolve(next);
  };

  const title =
    itemCount === 1
      ? `“${cur.name}” already exists in ${state.destLabel}.`
      : `${n} of ${itemCount} items already exist in ${state.destLabel}.`;
  const sub = applyAll
    ? itemCount > n
      ? `The other ${itemCount - n} will be copied as usual.`
      : 'Choose what to do with them.'
    : 'Choose what to do with each one.';
  const keepHint = `Keep both saves the incoming copy as “${(applyAll ? conflicts[idx] : cur)?.keepBothName}”${applyAll && n - idx > 1 ? ', and so on' : ''}.`;

  return (
    <Modal onDismiss={onCancel}>
      <div
        className="dialog padded conflict"
        role="dialog"
        aria-modal="true"
        aria-label="File conflicts"
      >
        <div className="dlg-head">
          <div className="tile amber">
            <Icon name="difference" />
          </div>
          <div>
            <h2>{title}</h2>
            <div className="dlg-sub">{sub}</div>
          </div>
        </div>
        {applyAll ? (
          <div className="conflict-list">
            {conflicts.slice(idx).map((c) => (
              <div className="conflict-item" key={c.name}>
                <Icon
                  name={iconFor(c.name, c.incoming.isDir)}
                  fill={c.incoming.isDir}
                  className={c.incoming.isDir ? 'folder-icon' : ''}
                />
                <span className="name">{c.name}</span>
                <span className="meta">{metaText(c.incoming.isDir, c.incoming.size)}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="stepper">
            <div className="count">
              Conflict {idx + 1} of {n}
            </div>
            <div className="cur">
              <Icon
                name={iconFor(cur.name, cur.incoming.isDir)}
                fill={cur.incoming.isDir}
                className={cur.incoming.isDir ? 'folder-icon' : ''}
              />
              <span className="name">{cur.name}</span>
            </div>
            <div className="sides">
              <SideCard
                label={state.existingLabel}
                size={metaText(cur.existing.isDir, cur.existing.size)}
                date={fmtDate(cur.existing.mtimeMs, now)}
                newer={cur.existing.mtimeMs > cur.incoming.mtimeMs}
              />
              <SideCard
                label={state.incomingLabel}
                size={metaText(cur.incoming.isDir, cur.incoming.size)}
                date={fmtDate(cur.incoming.mtimeMs, now)}
                newer={cur.incoming.mtimeMs > cur.existing.mtimeMs}
              />
            </div>
          </div>
        )}
        <div className="hint">{keepHint}</div>
        <label className="check">
          <input type="checkbox" checked={applyAll} onChange={() => setApplyAll(!applyAll)} />
          Apply to all conflicts in this batch
        </label>
        <div className="conflict-actions">
          <button className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
          <div className="spacer" />
          <button className="btn" onClick={() => choose('skip')}>
            Skip
          </button>
          <button className="btn" onClick={() => choose('keep')}>
            Keep both
          </button>
          <button className="btn primary" onClick={() => choose('replace')}>
            Replace
          </button>
        </div>
      </div>
    </Modal>
  );
}

function SideCard({
  label,
  size,
  date,
  newer,
}: {
  label: string;
  size: string;
  date: string;
  newer: boolean;
}) {
  return (
    <div className="side-card">
      <div className="lbl">
        <span>{label}</span>
        {newer ? <span className="newer">Newer</span> : null}
      </div>
      <div className="size">{size}</div>
      <div className="date">{date}</div>
    </div>
  );
}

// ------------------------------------------------------------ confirm

export interface ConfirmSpec {
  title: string;
  body: string;
  danger: boolean;
  icon: string;
  tone: 'red' | 'amber' | 'neutral';
  confirm: string;
  cancel: string;
  destructiveButton: boolean;
}

export function ConfirmModal({
  spec,
  busy,
  onConfirm,
  onCancel,
}: {
  spec: ConfirmSpec;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal onDismiss={onCancel} dismissable={false}>
      <div
        className="dialog padded confirm"
        role="alertdialog"
        aria-modal="true"
        aria-label={spec.title}
      >
        <div className="dlg-head">
          <div className={`tile ${spec.tone}`}>
            <Icon name={spec.icon} />
          </div>
          <div>
            <h2>{spec.title}</h2>
            <div className={`body${spec.danger ? ' danger' : ''}`}>{spec.body}</div>
          </div>
        </div>
        <div className="row-end">
          {/* Destructive dialogs focus Cancel so a stray Enter can't delete or disconnect. */}
          <button className="btn" onClick={onCancel} autoFocus={spec.destructiveButton}>
            {spec.cancel}
          </button>
          <button
            className={`btn ${spec.destructiveButton ? 'danger' : 'primary'}`}
            onClick={onConfirm}
            disabled={busy}
            autoFocus={!spec.destructiveButton}
          >
            {busy ? <Spinner /> : null}
            {spec.confirm}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------ downloads folder

export function DownloadsModal({
  current,
  revealLabel,
  onSave,
  onCancel,
}: {
  current: string;
  revealLabel: string;
  onSave: (dir: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [dir, setDir] = useState(current);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const value = dir.trim();
    if (!value.startsWith('/')) return setError('Enter a full path, starting with “/”.');
    setError(null);
    setSaving(true);
    try {
      await onSave(value);
    } catch (e) {
      // The server checks the folder exists; its message says what's wrong.
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal onDismiss={onCancel}>
      <div
        className="dialog padded downloads"
        role="dialog"
        aria-modal="true"
        aria-label="Downloads folder"
      >
        <h2>Downloads folder</h2>
        <div className="dlg-sub">
          {revealLabel} copies items from the phone into this folder on this computer, then shows
          them there.
        </div>
        <label className="field">
          Folder
          <input
            className={error ? 'invalid' : ''}
            value={dir}
            onChange={(e) => setDir(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void save();
            }}
            spellCheck={false}
            autoFocus
          />
        </label>
        {error ? (
          <div className="alert" role="alert">
            <Icon name="error" fill />
            <span>{error}</span>
          </div>
        ) : null}
        <div className="row-end">
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button
            className="btn primary"
            onClick={() => void save()}
            disabled={saving || !dir.trim()}
          >
            {saving ? <Spinner /> : null}
            Save
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------ diagnostics

/**
 * Shows the diagnostics text before it's copied, so the user sees exactly what they'd share.
 * The text stays selectable for copying by hand where the clipboard is refused.
 */
export function DiagnosticsModal({
  load,
  onCopied,
  onClose,
}: {
  load: () => Promise<string>;
  onCopied: () => void;
  onClose: () => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  // Collected once per opening: the parent re-renders on every server update with a new `load`,
  // and Strict Mode runs the effect twice, so the request is started once and kept.
  const loading = useRef<Promise<string> | null>(null);

  useEffect(() => {
    let live = true;
    loading.current ??= load();
    loading.current.then(
      (t) => live && setText(t),
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opening, see above
  }, []);

  // A clipboard permission prompt can outlast the dialog; its answer must not close a later one.
  const open = useRef(true);
  useEffect(() => {
    // Set again on each run: Strict Mode unmounts and remounts once in development.
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const copy = async () => {
    if (text === null) return;
    try {
      await navigator.clipboard.writeText(text);
      if (!open.current) return;
      onCopied();
      onClose();
    } catch {
      if (!open.current) return;
      setCopyFailed(true);
      area.current?.focus();
      area.current?.select();
    }
  };

  return (
    <Modal onDismiss={onClose}>
      <div
        className="dialog padded diagnostics"
        role="dialog"
        aria-modal="true"
        aria-label="Copy diagnostics"
      >
        <h2>Copy diagnostics</h2>
        <div className="dlg-sub">
          Your adb setup, network interfaces and recent pairing and connection attempts, to send
          with a bug report. Your home folder, phone serials and the last part of each IP address
          are hidden, and pairing codes, passwords and file names are never included.
        </div>
        {error ? (
          <div className="alert" role="alert">
            <Icon name="error" fill />
            <span>{error}</span>
          </div>
        ) : text === null ? (
          <div className="diagnostics-loading">
            <Spinner /> Collecting…
          </div>
        ) : (
          <textarea
            ref={area}
            className="diagnostics-text"
            value={text}
            readOnly
            spellCheck={false}
            aria-label="Diagnostics"
          />
        )}
        {copyFailed ? (
          <div className="alert" role="alert">
            <Icon name="info" fill />
            <span>
              Couldn’t copy automatically. The text is selected: copy it with your keyboard.
            </span>
          </div>
        ) : null}
        <div className="row-end">
          {/* Close takes focus: Copy is disabled while the report loads. */}
          <button className="btn" onClick={onClose} autoFocus>
            Close
          </button>
          <button className="btn primary" onClick={() => void copy()} disabled={text === null}>
            Copy
          </button>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------ settings

export function SettingsModal({
  settings,
  adb,
  chooseFile,
  onSave,
  onSaved,
  onCancel,
}: {
  settings: Settings;
  adb: AdbStatus;
  /** The desktop app's native file picker; null in browser mode, which shows no button. */
  chooseFile: (() => Promise<string | null>) | null;
  onSave: (patch: Pick<Settings, SettingsField>) => Promise<unknown>;
  /** Called only if the dialog is still open when the Save succeeds. */
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState(() => initialSettingsForm(settings));
  const [dialog] = useState(() => settingsDialog(setForm));
  useEffect(() => {
    dialog.reopen();
    return () => dialog.close();
  }, [dialog]);
  const { saving } = form;
  const edit = (field: SettingsField, value: string) => setForm((f) => editField(f, field, value));
  const save = () => void dialog.save(form, onSave, onSaved);
  const cancel = () => {
    dialog.close();
    onCancel();
  };

  const onEnter = (e: { key: string }) => {
    if (e.key === 'Enter') save();
  };

  return (
    <Modal onDismiss={cancel}>
      <div className="dialog padded settings" role="dialog" aria-modal="true" aria-label="Settings">
        <h2>Settings</h2>
        <label className="field">
          Default device IP
          <input
            className={form.errors.defaultDeviceIp ? 'invalid' : ''}
            value={form.values.defaultDeviceIp}
            onChange={(e) => edit('defaultDeviceIp', e.target.value)}
            onKeyDown={onEnter}
            placeholder={deviceIpPlaceholder(settings)}
            inputMode="decimal"
            spellCheck={false}
            disabled={saving}
            autoFocus
          />
          <span className="hint">{deviceIpHint(settings)}</span>
        </label>
        <FieldError message={form.errors.defaultDeviceIp} />
        <label className="field">
          adb path
          <span className="field-row">
            <input
              className={form.errors.adbPath ? 'invalid' : ''}
              value={form.values.adbPath}
              onChange={(e) => edit('adbPath', e.target.value)}
              onKeyDown={onEnter}
              placeholder={adbPlaceholder(settings, adb)}
              spellCheck={false}
              disabled={saving}
            />
            {chooseFile ? (
              <button
                type="button"
                className="btn"
                onClick={() => void dialog.locate(chooseFile)}
                disabled={saving}
              >
                Locate adb…
              </button>
            ) : null}
          </span>
          <span className="hint">Leave empty to find adb automatically.</span>
        </label>
        <FieldError message={form.errors.adbPath} />
        <FieldError message={form.pickerError ?? undefined} />
        <FieldError message={form.error ?? undefined} />
        <div className="row-end">
          <button className="btn" onClick={cancel}>
            Cancel
          </button>
          <button className="btn primary" onClick={save} disabled={saving}>
            {saving ? <Spinner /> : null}
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function FieldError({ message }: { message: string | undefined }) {
  if (!message) return null;
  return (
    <div className="alert" role="alert">
      <Icon name="error" fill />
      <span>{message}</span>
    </div>
  );
}
