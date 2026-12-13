import { describe, expect, it } from 'vitest';
import { cancelsPairingOnTab } from '../../src/web/pairTabs.ts';
import type { PairingSnapshot } from '../../src/shared/protocol.ts';

const snap = (mode: 'qr' | 'code', status: PairingSnapshot['status']) =>
  ({ mode, status }) as PairingSnapshot;

describe('cancelsPairingOnTab', () => {
  it('Connect by address stops any attempt that has not finished', () => {
    expect(cancelsPairingOnTab('address', null)).toBe(true);
    for (const mode of ['qr', 'code'] as const) {
      expect(cancelsPairingOnTab('address', snap(mode, 'waiting')), mode).toBe(true);
      expect(cancelsPairingOnTab('address', snap(mode, 'pairing')), mode).toBe(true);
    }
  });

  it('Connect by address stops a failed attempt too, since a retry may be running unseen', () => {
    for (const status of ['error', 'timeout'] as const) {
      expect(cancelsPairingOnTab('address', snap('code', status)), status).toBe(true);
    }
  });

  it('Connect by address leaves a successful pairing alone', () => {
    expect(cancelsPairingOnTab('address', snap('code', 'success'))).toBe(false);
    expect(cancelsPairingOnTab('address', snap('qr', 'success'))).toBe(false);
  });

  it('keeps the Pairing code and QR tabs as they were', () => {
    expect(cancelsPairingOnTab('code', null)).toBe(true);
    expect(cancelsPairingOnTab('code', snap('qr', 'waiting'))).toBe(true);
    // The phone already started pairing with this QR code, so it finishes.
    expect(cancelsPairingOnTab('code', snap('qr', 'pairing'))).toBe(false);
    expect(cancelsPairingOnTab('code', snap('code', 'pairing'))).toBe(false);
    expect(cancelsPairingOnTab('qr', snap('code', 'pairing'))).toBe(false);
    expect(cancelsPairingOnTab('qr', null)).toBe(false);
  });
});
