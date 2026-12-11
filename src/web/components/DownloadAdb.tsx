import { useState } from 'react';
import type { AdbStatus } from '../../shared/protocol.ts';
import { Icon, Spinner } from './ui.tsx';

type Download = NonNullable<AdbStatus['download']>;

/**
 * Offers to download Google's platform tools and use its adb. Nothing is fetched until the
 * user has seen where it comes from and agreed to Google's license.
 */
export function DownloadAdb({
  download,
  install,
  onInstalled,
}: {
  download: Download;
  install: () => Promise<AdbStatus>;
  onInstalled: (status: AdbStatus) => void;
}) {
  const [step, setStep] = useState<'offer' | 'confirm' | 'busy' | 'done'>('offer');
  const [error, setError] = useState<string | null>(null);
  const mb = (download.bytes / 1_000_000).toFixed(1);

  const run = async () => {
    setStep('busy');
    setError(null);
    try {
      onInstalled(await install());
      setStep('done');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStep('confirm');
    }
  };

  if (step === 'done') {
    // Pairing isn't restarted from here: the attempt that failed may no longer be this
    // window's, so the user starts the next one with the controls already shown.
    return (
      <div className="download-adb">
        <div className="pair-status ok" role="status">
          <Icon name="check" />
          Installed Google’s platform tools. Try pairing again.
        </div>
      </div>
    );
  }
  if (step === 'offer') {
    return (
      <div className="download-adb">
        <button className="btn primary" onClick={() => setStep('confirm')}>
          <Icon name="download" />
          Download Google’s platform tools ({mb} MB)
        </button>
      </div>
    );
  }
  return (
    <div className="download-adb confirm" role="group" aria-label="Download platform tools">
      <p>
        This downloads Android SDK Platform Tools {download.version} from Google (dl.google.com),
        checks it against the checksum Google publishes, and uses its adb. By downloading, you agree
        to the{' '}
        <a href={download.licenseUrl} target="_blank" rel="noreferrer">
          Android SDK License Agreement
        </a>
        .
      </p>
      {error ? (
        <div className="alert" role="alert">
          <Icon name="error" fill />
          <span>{error}</span>
        </div>
      ) : null}
      <div className="row-end">
        <button
          className="btn"
          // The button that opened this panel is gone, so focus moves here rather than to <body>.
          autoFocus
          onClick={() => {
            setError(null);
            setStep('offer');
          }}
          disabled={step === 'busy'}
        >
          Cancel
        </button>
        <button className="btn primary" onClick={() => void run()} disabled={step === 'busy'}>
          {step === 'busy' ? <Spinner /> : <Icon name="download" />}
          {step === 'busy' ? 'Downloading…' : 'Agree and download'}
        </button>
      </div>
    </div>
  );
}
