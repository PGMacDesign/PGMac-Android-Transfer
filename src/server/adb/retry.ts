import type { Platform } from '../../shared/protocol.ts';

/** How long Linux keeps retrying a command that failed with "No route to host". */
export const NO_ROUTE_RETRY_MS = 10_000;
/** The pause between those attempts. */
export const NO_ROUTE_RETRY_GAP_MS = 1_000;

export interface NoRouteRetryOptions {
  platform: Platform;
  /** False once the caller no longer wants the result (a cancelled or superseded attempt). */
  stillWanted?: () => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  windowMs?: number;
  gapMs?: number;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
// Monotonic, so a wall-clock change can't stretch or cut the window.
const monotonicNow = () => performance.now();

/**
 * Runs `attempt`, and on Linux runs it again while it fails with "No route to host", until it
 * succeeds or fails another way, `stillWanted` turns false, or no further attempt could start
 * within `windowMs` of the first. Returns the last attempt's value.
 *
 * A phone on WiFi power save can miss the computer's broadcast ARP request, so the first
 * connection gets "No route to host" even though the phone is there; each new attempt makes the
 * kernel ask again. On macOS the same error means the Local Network permission is missing, which
 * retrying can't fix, so other platforms run once.
 */
export async function retryOnNoRoute<T>(
  attempt: () => Promise<{ value: T; noRoute: boolean }>,
  opts: NoRouteRetryOptions,
): Promise<T> {
  const now = opts.now ?? monotonicNow;
  const sleep = opts.sleep ?? wait;
  const windowMs = opts.windowMs ?? NO_ROUTE_RETRY_MS;
  const gapMs = opts.gapMs ?? NO_ROUTE_RETRY_GAP_MS;
  const wanted = opts.stillWanted ?? (() => true);
  const start = now();
  for (;;) {
    const { value, noRoute } = await attempt();
    if (!noRoute || opts.platform !== 'linux') return value;
    if (now() + gapMs - start >= windowMs || !wanted()) return value;
    await sleep(gapMs);
    // A timer can fire late, so the window is checked again before starting another attempt.
    if (!wanted() || now() - start >= windowMs) return value;
  }
}
