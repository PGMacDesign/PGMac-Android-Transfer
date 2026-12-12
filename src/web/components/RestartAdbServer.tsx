import { useState } from 'react';
import { Icon, Spinner } from './ui.tsx';

/**
 * Offers to restart the adb server when the one already running is what stops pairing. It cuts
 * off other tools using adb, so nothing runs until the user has read that and confirmed.
 */
export function RestartAdbServer({ restart }: { restart: () => Promise<unknown> }) {
  const [step, setStep] = useState<'offer' | 'confirm' | 'busy' | 'done'>('offer');
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setStep('busy');
    setError(null);
    try {
      await restart();
      setStep('done');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStep('confirm');
    }
  };

  if (step === 'done') {
    // Pairing isn't restarted from here: the user starts the next attempt with the controls
    // already shown, so nothing happens in a dialog they may have moved on from.
    return (
      <div className="download-adb">
        <div className="pair-status ok" role="status">
          <Icon name="check" />
          Restarted the adb server. Try pairing again.
        </div>
      </div>
    );
  }
  if (step === 'offer') {
    return (
      <div className="download-adb">
        <button className="btn primary" onClick={() => setStep('confirm')}>
          <Icon name="restart_alt" />
          Restart adb server
        </button>
      </div>
    );
  }
  return (
    <div className="download-adb confirm" role="group" aria-label="Restart the adb server">
      <p>
        This stops adb’s background server and starts it again from the adb this app uses. Any other
        tool using adb right now, such as Android Studio, scrcpy or a terminal, loses its connection
        to devices until it reconnects.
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
          {step === 'busy' ? <Spinner /> : <Icon name="restart_alt" />}
          {step === 'busy' ? 'Restarting…' : 'Restart adb server'}
        </button>
      </div>
    </div>
  );
}
