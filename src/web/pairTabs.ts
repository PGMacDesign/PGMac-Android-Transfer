import type { PairingSnapshot } from '../shared/protocol.ts';

export type PairTab = 'qr' | 'code' | 'address';

/**
 * Whether switching the pairing window to `tab` cancels the current attempt. A QR code still
 * waiting for a scan stops on the other tabs; one the phone has already started pairing with
 * finishes on the Pairing code tab. Connect by address stops any attempt that hasn't finished,
 * since its phone would otherwise connect over the address being typed in.
 */
export function cancelsPairingOnTab(tab: PairTab, pairing: PairingSnapshot | null): boolean {
  if (tab === 'qr') return false;
  if (!pairing) return true;
  if (tab === 'code') return pairing.mode === 'qr' && pairing.status === 'waiting';
  return pairing.status === 'waiting' || pairing.status === 'pairing';
}
