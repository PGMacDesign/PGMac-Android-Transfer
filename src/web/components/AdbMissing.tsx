import { useState } from 'react';
import type { AdbStatus, Platform } from '../../shared/protocol.ts';
import { DownloadAdb } from './DownloadAdb.tsx';
import { adbInstall, thisComputer } from '../wording.ts';
import { Icon, Spinner } from './ui.tsx';

export function AdbMissing({
  platform,
  download,
  onCheck,
  onInstall,
  onInstalled,
}: {
  platform: Platform;
  download: AdbStatus['download'];
  onCheck: () => Promise<void>;
  onInstall: () => Promise<AdbStatus>;
  onInstalled: (status: AdbStatus) => void;
}) {
  const { how, cmd } = adbInstall(platform);
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(false);
  return (
    <div className="setup">
      <div className="setup-inner">
        <div className="setup-tile">
          <Icon name="terminal" />
        </div>
        <h1>Android platform tools are required</h1>
        <p>
          PGMac Transfer talks to your phone through adb, which ships with Android’s platform tools.
          It isn’t installed on {thisComputer(platform)}, or isn’t on your PATH.{' '}
          {download ? 'The app can download Google’s platform tools for you:' : how}
        </p>
        {download ? (
          <>
            <DownloadAdb download={download} install={onInstall} onInstalled={onInstalled} />
            <p>Or download them yourself:</p>
          </>
        ) : null}
        <div className="codeline">
          <span className="muted">$</span>
          <span className="cmd">{cmd}</span>
          <button
            className="btn sm"
            onClick={() => {
              navigator.clipboard?.writeText(cmd).catch(() => undefined);
              setCopied(true);
              setTimeout(() => setCopied(false), 1600);
            }}
          >
            <Icon name={copied ? 'check' : 'content_copy'} />
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <p className="small">
          Installed somewhere else? Set ADB_PATH in your .env, or add the folder containing adb to
          your PATH, then check again.
        </p>
        <div>
          <button
            className="btn primary"
            disabled={checking}
            onClick={async () => {
              setChecking(true);
              try {
                await onCheck();
              } finally {
                setChecking(false);
              }
            }}
          >
            {checking ? <Spinner /> : null}
            {checking ? 'Checking…' : 'Check again'}
          </button>
        </div>
      </div>
    </div>
  );
}
