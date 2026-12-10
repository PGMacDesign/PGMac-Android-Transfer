import type { Job, Platform, SessionState } from '../shared/protocol.ts';
import { computerName, fileManagerName } from './wording.ts';

/** "Show in Finder" on macOS; Linux file managers aren't called Finder. */
export const revealLabel = (platform: Platform): string => `Show in ${fileManagerName(platform)}`;

/** Phone items have to be copied to the downloads folder before they can be shown. */
export const downloadRevealLabel = (platform: Platform): string =>
  `Download & ${revealLabel(platform)}`;

/** Where a job's bytes come from and go to, e.g. "Finder → phone". */
export function routeLabel(job: Pick<Job, 'direction' | 'origin'>, platform: Platform): string {
  const computer = computerName(platform);
  const to = job.direction === 'push' ? 'phone' : computer;
  if (job.origin === 'finder') return `${fileManagerName(platform)} → ${to}`;
  if (job.direction === 'pull') return `Phone → ${computer}`;
  return job.direction === 'copy' ? `${computer} → ${computer}` : `${computer} → phone`;
}

/**
 * Second line of a job row. A Finder job first reads the dropped files onto this computer, which
 * needs no device, so that phase says so instead of looking like bytes reaching the phone.
 */
export function jobDetail(
  job: Pick<Job, 'direction' | 'origin' | 'status' | 'destDir'>,
  sessionState: SessionState,
  platform: Platform,
): string {
  const route = routeLabel(job, platform);
  if (job.status !== 'uploading') return `${route} · ${job.destDir}`;
  const reading = `Reading from ${fileManagerName(platform)}`;
  if (job.direction !== 'copy' && sessionState === 'reconnecting') {
    return `${route} · ${reading}; sends when the phone is back`;
  }
  return `${route} · ${reading}`;
}

/** Hover text for a job's name. A Finder job's srcPath is the server's staging copy. */
export const sourceTitle = (job: Pick<Job, 'origin' | 'srcPath'>, platform: Platform): string =>
  job.origin === 'finder' ? `From ${fileManagerName(platform)}` : job.srcPath;

export const isActive = (job: Pick<Job, 'status'>): boolean =>
  job.status === 'running' || job.status === 'queued' || job.status === 'uploading';

export const canRetry = (job: Pick<Job, 'status' | 'retryable'>): boolean =>
  job.status === 'failed' && job.retryable;

/**
 * Why a queued job isn't starting, or null. A network volume wait names the share; a device
 * wait applies only to jobs that need the phone while the session reconnects.
 */
export function waitingLabel(
  job: Pick<Job, 'status' | 'direction' | 'waitingFor'>,
  sessionState: SessionState,
): string | null {
  if (job.status !== 'queued') return null;
  if (job.waitingFor) return `Waiting for ${job.waitingFor}`;
  if (job.direction !== 'copy' && sessionState === 'reconnecting') return 'Waiting for device';
  return null;
}
