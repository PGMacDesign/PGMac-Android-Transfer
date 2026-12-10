import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CANCEL_BUTTON,
  closeDecision,
  closePrompt,
  confirmPrompt,
  COUNT_TIMEOUT_MS,
  FORCE_STOP_AT_MS,
  KILL_AT_MS,
  QUIT_BUTTON,
  QuitController,
  quitPrompt,
} from '../../electron/quit.ts';

/** A server that records what main sends and answers only when the test says so. */
function harness(opts: { running?: boolean; noServer?: boolean } = {}) {
  let running = opts.running ?? true;
  const posted: string[] = [];
  let lastCountId = 0;
  const kill = vi.fn(() => {
    running = false;
  });
  const quit = vi.fn();
  let answer: ((quit: boolean) => void) | null = null;
  let dialogSignal: AbortSignal | null = null;
  const confirm = vi.fn((_count: number, signal: AbortSignal) => {
    dialogSignal = signal;
    return new Promise<boolean>((resolve, reject) => {
      answer = resolve;
      // Electron closes an aborted dialog; the answer is then ignored either way.
      signal.addEventListener('abort', () => reject(new Error('aborted')));
    });
  });
  const controller = new QuitController({
    server: () =>
      opts.noServer
        ? null
        : {
            running: () => running,
            post: (m) => {
              if (m.type === 'countActive') lastCountId = m.id;
              posted.push(m.type);
            },
            kill,
          },
    confirm,
    quit,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
  });
  return {
    controller,
    posted,
    kill,
    quit,
    confirm,
    answer: (q: boolean) => answer!(q),
    dialogSignal: () => dialogSignal,
    /** The server process exits: the controller hears about it as main would. */
    exit: () => {
      running = false;
      controller.onServerExit();
    },
    /** The server's reply; a count reply without an id answers the latest count request. */
    reply: (m: unknown) => {
      const r = m as { type?: unknown; id?: unknown } | null;
      if (r && typeof r === 'object' && r.type === 'activeCount' && r.id === undefined) {
        controller.onServerMessage({ ...r, id: lastCountId });
      } else {
        controller.onServerMessage(m);
      }
    },
    countId: () => lastCountId,
  };
}

/** Lets promise callbacks (the dialog's answer) run without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('quitPrompt', () => {
  it('names one transfer, or several, and makes Quit the default', () => {
    expect(quitPrompt(1)).toMatchObject({
      message: 'Quit PGMac Android Transfer?',
      detail: '1 transfer in progress will be cancelled.',
      buttons: ['Quit', 'Cancel'],
      defaultId: QUIT_BUTTON,
      cancelId: CANCEL_BUTTON,
    });
    expect(quitPrompt(3).detail).toBe('3 transfers in progress will be cancelled.');
    expect(quitPrompt(1).buttons[QUIT_BUTTON]).toBe('Quit');
    expect(quitPrompt(1).buttons[CANCEL_BUTTON]).toBe('Cancel');
  });
});

describe('QuitController', () => {
  it('holds the quit and asks the server, not the user, how many jobs are active', () => {
    const h = harness();
    expect(h.controller.allowQuit()).toBe(false);
    expect(h.posted).toEqual(['countActive']);
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.controller.shuttingDown).toBe(false);
  });

  it('with nothing active, shuts the server down with no prompt and quits on its exit', async () => {
    const h = harness();
    h.controller.allowQuit();
    h.reply({ type: 'activeCount', count: 0 });
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.posted).toEqual(['countActive', 'shutdown']);
    expect(h.controller.shuttingDown).toBe(true);
    await vi.advanceTimersByTimeAsync(300);
    h.reply({ type: 'shutdownDone' });
    expect(h.quit).not.toHaveBeenCalled();
    h.exit();
    expect(h.quit).toHaveBeenCalledOnce();
    // The quit() call re-enters before-quit, which must now let it through.
    expect(h.controller.allowQuit()).toBe(true);
    await vi.advanceTimersByTimeAsync(KILL_AT_MS);
    expect(h.kill).not.toHaveBeenCalled();
    expect(h.posted).toEqual(['countActive', 'shutdown']);
  });

  it('with jobs active, asks first and shuts down on Quit', async () => {
    const h = harness();
    h.controller.allowQuit();
    h.reply({ type: 'activeCount', count: 2 });
    expect(h.confirm).toHaveBeenCalledExactlyOnceWith(2, expect.any(AbortSignal));
    expect(h.posted).toEqual(['countActive']);
    h.answer(true);
    await settle();
    expect(h.posted).toEqual(['countActive', 'shutdown']);
    h.exit();
    expect(h.quit).toHaveBeenCalledOnce();
    expect(h.kill).not.toHaveBeenCalled();
  });

  it('on Cancel changes nothing: no message, no kill, no quit, and the app can quit later', async () => {
    const h = harness();
    h.controller.allowQuit();
    h.reply({ type: 'activeCount', count: 1 });
    h.answer(false);
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.posted).toEqual(['countActive']);
    expect(h.kill).not.toHaveBeenCalled();
    expect(h.quit).not.toHaveBeenCalled();
    expect(h.controller.shuttingDown).toBe(false);
    // A later quit starts afresh.
    expect(h.controller.allowQuit()).toBe(false);
    expect(h.posted).toEqual(['countActive', 'countActive']);
  });

  it('ignores a second Cmd+Q while the dialog is open', async () => {
    const h = harness();
    h.controller.allowQuit();
    h.reply({ type: 'activeCount', count: 1 });
    expect(h.controller.allowQuit()).toBe(false);
    expect(h.controller.allowQuit()).toBe(false);
    expect(h.confirm).toHaveBeenCalledOnce();
    expect(h.posted).toEqual(['countActive']);
    expect(h.dialogSignal()!.aborted).toBe(false);
    h.answer(false);
    await settle();
    expect(h.posted).toEqual(['countActive']);
    expect(h.quit).not.toHaveBeenCalled();
  });

  it('treats no answer within 2 seconds as nothing active', async () => {
    const h = harness();
    h.controller.allowQuit();
    await vi.advanceTimersByTimeAsync(COUNT_TIMEOUT_MS - 1);
    expect(h.posted).toEqual(['countActive']);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.posted).toEqual(['countActive', 'shutdown']);
    // A late answer doesn't bring up the dialog.
    h.reply({ type: 'activeCount', count: 4 });
    expect(h.confirm).not.toHaveBeenCalled();
  });

  it('quits within 10 seconds when the server ignores every message', async () => {
    const h = harness();
    h.controller.allowQuit();
    await vi.advanceTimersByTimeAsync(COUNT_TIMEOUT_MS);
    // Confirmation (here, the count timeout) is t = 0 for the shutdown timeline.
    await vi.advanceTimersByTimeAsync(FORCE_STOP_AT_MS - 1);
    expect(h.posted).toEqual(['countActive', 'shutdown']);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.posted).toEqual(['countActive', 'shutdown', 'forceStop']);
    expect(h.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(KILL_AT_MS - FORCE_STOP_AT_MS - 1);
    expect(h.kill).not.toHaveBeenCalled();
    expect(h.quit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.kill).toHaveBeenCalledOnce();
    expect(h.quit).toHaveBeenCalledOnce();
    expect(h.kill.mock.invocationCallOrder[0]).toBeLessThan(h.quit.mock.invocationCallOrder[0]!);
  });

  it('quits on the exit that follows forceStop, without killing', async () => {
    const h = harness();
    h.controller.allowQuit();
    h.reply({ type: 'activeCount', count: 0 });
    await vi.advanceTimersByTimeAsync(FORCE_STOP_AT_MS);
    expect(h.posted).toContain('forceStop');
    await vi.advanceTimersByTimeAsync(200);
    h.exit();
    expect(h.quit).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(KILL_AT_MS);
    expect(h.kill).not.toHaveBeenCalled();
  });

  it('kills a server that never exits after forceStop at 9.5 seconds', async () => {
    const h = harness();
    h.controller.allowQuit();
    h.reply({ type: 'activeCount', count: 3 });
    h.answer(true);
    await settle();
    await vi.advanceTimersByTimeAsync(KILL_AT_MS - 1);
    expect(h.posted).toEqual(['countActive', 'shutdown', 'forceStop']);
    expect(h.quit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.kill).toHaveBeenCalledOnce();
    expect(h.quit).toHaveBeenCalledOnce();
  });

  it('never forces a graceful reply: shutdownDone at 1 s and exit at 1.2 s quits at 1.2 s', async () => {
    const h = harness();
    h.controller.allowQuit();
    h.reply({ type: 'activeCount', count: 1 });
    h.answer(true);
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    h.reply({ type: 'shutdownDone' });
    await vi.advanceTimersByTimeAsync(200);
    expect(h.quit).not.toHaveBeenCalled();
    h.exit();
    expect(h.quit).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(KILL_AT_MS);
    expect(h.posted).not.toContain('forceStop');
    expect(h.kill).not.toHaveBeenCalled();
    expect(h.quit).toHaveBeenCalledOnce();
  });

  it('never forces a graceful reply: shutdownDone at 1 s and no exit kills at 9.5 s only', async () => {
    const h = harness();
    h.controller.allowQuit();
    h.reply({ type: 'activeCount', count: 1 });
    h.answer(true);
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    h.reply({ type: 'shutdownDone' });
    await vi.advanceTimersByTimeAsync(KILL_AT_MS - 1000 - 1);
    expect(h.posted).not.toContain('forceStop');
    expect(h.kill).not.toHaveBeenCalled();
    expect(h.quit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.kill).toHaveBeenCalledOnce();
    expect(h.quit).toHaveBeenCalledOnce();
    expect(h.posted).not.toContain('forceStop');
  });

  it('a signal while the dialog is open aborts it and quits within the same cap', async () => {
    const h = harness();
    h.controller.allowQuit();
    h.reply({ type: 'activeCount', count: 2 });
    await vi.advanceTimersByTimeAsync(5000);
    h.controller.signal();
    expect(h.dialogSignal()!.aborted).toBe(true);
    expect(h.posted).toEqual(['countActive', 'shutdown']);
    await settle();
    // The aborted dialog's late answer, whatever it is, changes nothing.
    h.answer(false);
    await settle();
    expect(h.controller.shuttingDown).toBe(true);
    await vi.advanceTimersByTimeAsync(KILL_AT_MS);
    expect(h.posted).toEqual(['countActive', 'shutdown', 'forceStop']);
    expect(h.kill).toHaveBeenCalledOnce();
    expect(h.quit).toHaveBeenCalledOnce();
  });

  it('a signal with no quit under way shuts down without asking', () => {
    const h = harness();
    h.controller.signal();
    expect(h.posted).toEqual(['shutdown']);
    expect(h.confirm).not.toHaveBeenCalled();
    h.controller.signal();
    expect(h.posted).toEqual(['shutdown']);
    h.exit();
    expect(h.quit).toHaveBeenCalledOnce();
  });

  it('a signal while counting skips the dialog', () => {
    const h = harness();
    h.controller.allowQuit();
    h.controller.signal();
    h.reply({ type: 'activeCount', count: 5 });
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.posted).toEqual(['countActive', 'shutdown']);
  });

  it('lets the quit through at once when there is no server', () => {
    for (const h of [harness({ noServer: true }), harness({ running: false })]) {
      expect(h.controller.allowQuit()).toBe(true);
      expect(h.posted).toEqual([]);
      // before-quit is already quitting; calling quit() again from inside it would recurse.
      expect(h.quit).not.toHaveBeenCalled();
    }
  });

  it('a signal with no server quits straight away', () => {
    const h = harness({ noServer: true });
    h.controller.signal();
    expect(h.quit).toHaveBeenCalledOnce();
  });

  it('quits when the server exits before answering the count', () => {
    const h = harness();
    h.controller.allowQuit();
    h.exit();
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.quit).toHaveBeenCalledOnce();
    expect(h.posted).toEqual(['countActive']);
  });

  it('closes the dialog and quits when the server exits while it is open', async () => {
    const h = harness();
    h.controller.allowQuit();
    h.reply({ type: 'activeCount', count: 2 });
    expect(h.dialogSignal()!.aborted).toBe(false);
    // Another client's POST /api/quit, say: the server shuts itself down and exits.
    h.exit();
    expect(h.dialogSignal()!.aborted).toBe(true);
    expect(h.quit).toHaveBeenCalledOnce();
    expect(h.posted).toEqual(['countActive']);
    expect(h.controller.allowQuit()).toBe(true);
    await settle();
    await vi.advanceTimersByTimeAsync(KILL_AT_MS);
    expect(h.kill).not.toHaveBeenCalled();
    expect(h.quit).toHaveBeenCalledOnce();
  });

  it('treats a dialog that fails to show as Cancel', async () => {
    const h = harness();
    h.confirm.mockRejectedValueOnce(new Error('no dialog'));
    h.controller.allowQuit();
    h.reply({ type: 'activeCount', count: 1 });
    await settle();
    expect(h.controller.shuttingDown).toBe(false);
    expect(h.posted).toEqual(['countActive']);
    expect(h.quit).not.toHaveBeenCalled();
  });

  it('ignores a late count reply from an abandoned close once Ctrl+Q starts a new count', async () => {
    const h = harness();
    h.controller.requestClose();
    const firstId = h.countId();
    await vi.advanceTimersByTimeAsync(COUNT_TIMEOUT_MS);
    expect(h.confirm).toHaveBeenLastCalledWith(null, expect.anything());
    h.answer(false);
    await settle();
    expect(h.controller.allowQuit()).toBe(false);
    expect(h.countId()).not.toBe(firstId);
    // The first request's zero arrives now; taking it would shut down without asking.
    h.reply({ type: 'activeCount', id: firstId, count: 0 });
    await settle();
    expect(h.posted).toEqual(['countActive', 'countActive']);
    expect(h.confirm).toHaveBeenCalledTimes(1);
    h.reply({ type: 'activeCount', id: h.countId(), count: 2 });
    await settle();
    expect(h.confirm).toHaveBeenLastCalledWith(2, expect.anything());
    expect(h.posted).toEqual(['countActive', 'countActive']);
    expect(h.controller.shuttingDown).toBe(false);
  });

  it('ignores a count reply with no id or a wrong id', async () => {
    const h = harness();
    h.controller.allowQuit();
    h.controller.onServerMessage({ type: 'activeCount', count: 0 });
    h.controller.onServerMessage({ type: 'activeCount', id: h.countId() + 1, count: 0 });
    await settle();
    expect(h.posted).toEqual(['countActive']);
    expect(h.controller.shuttingDown).toBe(false);
    h.reply({ type: 'activeCount', id: h.countId(), count: 0 });
    expect(h.posted).toEqual(['countActive', 'shutdown']);
  });

  it('ignores messages that are not quit replies', () => {
    const h = harness();
    h.controller.allowQuit();
    for (const m of [null, 'activeCount', { type: 'listening', port: 1 }, { type: 'other' }]) {
      h.reply(m);
    }
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.posted).toEqual(['countActive']);
  });
});

describe('closePrompt and confirmPrompt', () => {
  it('asks before a close quits, with the same buttons as the transfer prompt', () => {
    expect(closePrompt()).toMatchObject({
      message: 'Quit PGMac Android Transfer?',
      detail: 'Closing the window quits the app.',
      buttons: ['Quit', 'Cancel'],
      defaultId: QUIT_BUTTON,
      cancelId: CANCEL_BUTTON,
    });
  });

  it('warns that transfers are cancelled when the count is unknown', () => {
    expect(closePrompt(true)).toMatchObject({
      type: 'warning',
      message: 'Quit PGMac Android Transfer?',
      detail: 'Closing the window quits the app and cancels any transfers in progress.',
      buttons: ['Quit', 'Cancel'],
      defaultId: QUIT_BUTTON,
      cancelId: CANCEL_BUTTON,
    });
    expect(confirmPrompt(null)).toEqual(closePrompt(true));
    expect(closePrompt().type).toBe('question');
  });

  it('shows the close prompt for a count of 0 and the transfer prompt otherwise', () => {
    expect(confirmPrompt(0)).toEqual(closePrompt());
    expect(confirmPrompt(1)).toEqual(quitPrompt(1));
    expect(confirmPrompt(4)).toEqual(quitPrompt(4));
  });
});

describe('closeDecision', () => {
  it.each([
    // platform, shuttingDown, serverRunning, decision
    ['darwin', false, true, 'allow'],
    ['darwin', false, false, 'allow'],
    ['darwin', true, true, 'allow'],
    ['darwin', true, false, 'allow'],
    ['win32', false, true, 'allow'],
    ['win32', false, false, 'allow'],
    ['linux', false, true, 'confirm'],
    ['linux', false, false, 'quit'],
    ['linux', true, true, 'allow'],
    ['linux', true, false, 'allow'],
  ] as const)('%s, shuttingDown %s, server running %s: %s', (platform, down, running, want) => {
    expect(closeDecision(platform, down, running)).toBe(want);
  });

  it('follows the controller: prevented before the shutdown starts, let through after', async () => {
    const h = harness();
    const decide = (platform: string) => closeDecision(platform, h.controller.shuttingDown, true);
    // idle
    expect(decide('linux')).toBe('confirm');
    expect(decide('darwin')).toBe('allow');
    h.controller.requestClose();
    // counting
    expect(decide('linux')).toBe('confirm');
    expect(decide('darwin')).toBe('allow');
    h.reply({ type: 'activeCount', count: 0 });
    // confirming
    expect(decide('linux')).toBe('confirm');
    expect(decide('darwin')).toBe('allow');
    h.answer(true);
    await settle();
    // stopping
    expect(decide('linux')).toBe('allow');
    h.exit();
    // done
    expect(decide('linux')).toBe('allow');
    expect(decide('darwin')).toBe('allow');
  });
});

describe('QuitController close-initiated quit', () => {
  it('with nothing active, shows the close prompt and posts nothing until it is answered', async () => {
    const h = harness();
    h.controller.requestClose();
    expect(h.posted).toEqual(['countActive']);
    h.reply({ type: 'activeCount', count: 0 });
    expect(h.confirm).toHaveBeenCalledExactlyOnceWith(0, expect.any(AbortSignal));
    expect(confirmPrompt(h.confirm.mock.calls[0]![0])).toEqual(closePrompt());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.posted).toEqual(['countActive']);
    expect(h.controller.shuttingDown).toBe(false);
    h.answer(true);
    await settle();
    expect(h.posted).toEqual(['countActive', 'shutdown']);
    h.exit();
    expect(h.quit).toHaveBeenCalledOnce();
    expect(h.controller.allowQuit()).toBe(true);
  });

  it('Cancel at the close prompt posts no shutdown and leaves the app running', async () => {
    const h = harness();
    h.controller.requestClose();
    h.reply({ type: 'activeCount', count: 0 });
    h.answer(false);
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.posted).toEqual(['countActive']);
    expect(h.kill).not.toHaveBeenCalled();
    expect(h.quit).not.toHaveBeenCalled();
    expect(h.controller.shuttingDown).toBe(false);
  });

  it('a count that never arrives shows the close prompt warning about transfers, not a quit', async () => {
    const h = harness();
    h.controller.requestClose();
    await vi.advanceTimersByTimeAsync(COUNT_TIMEOUT_MS);
    expect(h.confirm).toHaveBeenCalledExactlyOnceWith(null, expect.any(AbortSignal));
    expect(confirmPrompt(null)).toEqual(closePrompt(true));
    expect(h.posted).toEqual(['countActive']);
    // A late count doesn't bring up a second dialog.
    h.reply({ type: 'activeCount', count: 3 });
    expect(h.confirm).toHaveBeenCalledOnce();
  });

  it('with transfers active, shows the transfer prompt instead, never both', async () => {
    const h = harness();
    h.controller.requestClose();
    h.reply({ type: 'activeCount', count: 2 });
    expect(h.confirm).toHaveBeenCalledExactlyOnceWith(2, expect.any(AbortSignal));
    expect(confirmPrompt(h.confirm.mock.calls[0]![0])).toEqual(quitPrompt(2));
    h.answer(true);
    await settle();
    expect(h.confirm).toHaveBeenCalledOnce();
    expect(h.posted).toEqual(['countActive', 'shutdown']);
  });

  it('a close during counting, confirming or stopping starts nothing new', async () => {
    const h = harness();
    h.controller.requestClose();
    h.controller.requestClose();
    expect(h.posted).toEqual(['countActive']);
    h.reply({ type: 'activeCount', count: 0 });
    h.controller.requestClose();
    h.controller.requestClose();
    expect(h.confirm).toHaveBeenCalledOnce();
    expect(h.dialogSignal()!.aborted).toBe(false);
    h.answer(true);
    await settle();
    h.controller.requestClose();
    expect(h.confirm).toHaveBeenCalledOnce();
    expect(h.posted).toEqual(['countActive', 'shutdown']);
    h.exit();
    h.controller.requestClose();
    expect(h.quit).toHaveBeenCalledOnce();
    expect(h.posted).toEqual(['countActive', 'shutdown']);
  });

  it('Ctrl+Q while the close prompt is open changes nothing', async () => {
    const h = harness();
    h.controller.requestClose();
    h.reply({ type: 'activeCount', count: 0 });
    expect(h.controller.allowQuit()).toBe(false);
    expect(h.controller.allowQuit()).toBe(false);
    expect(h.confirm).toHaveBeenCalledOnce();
    expect(h.dialogSignal()!.aborted).toBe(false);
    expect(h.posted).toEqual(['countActive']);
    h.answer(false);
    await settle();
    expect(h.posted).toEqual(['countActive']);
    expect(h.quit).not.toHaveBeenCalled();
  });

  it('a close during a quit started by Ctrl+Q keeps that quit as it was', () => {
    const h = harness();
    h.controller.allowQuit();
    h.controller.requestClose();
    h.reply({ type: 'activeCount', count: 0 });
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.posted).toEqual(['countActive', 'shutdown']);
  });

  it('after Cancel, the next close asks again', async () => {
    const h = harness();
    h.controller.requestClose();
    h.reply({ type: 'activeCount', count: 0 });
    h.answer(false);
    await settle();
    h.controller.requestClose();
    expect(h.posted).toEqual(['countActive', 'countActive']);
    h.reply({ type: 'activeCount', count: 0 });
    expect(h.confirm).toHaveBeenCalledTimes(2);
  });

  it('a close prompt that fails to show is a Cancel, and the next close asks again', async () => {
    const h = harness();
    h.confirm.mockRejectedValueOnce(new Error('no dialog'));
    h.controller.requestClose();
    h.reply({ type: 'activeCount', count: 0 });
    await settle();
    expect(h.controller.shuttingDown).toBe(false);
    expect(h.posted).toEqual(['countActive']);
    expect(h.quit).not.toHaveBeenCalled();
    h.controller.requestClose();
    h.reply({ type: 'activeCount', count: 0 });
    expect(h.confirm).toHaveBeenCalledTimes(2);
  });

  it('after Cancel, Ctrl+Q with nothing active quits without asking, as before', async () => {
    const h = harness();
    h.controller.requestClose();
    h.reply({ type: 'activeCount', count: 0 });
    h.answer(false);
    await settle();
    expect(h.controller.allowQuit()).toBe(false);
    h.reply({ type: 'activeCount', count: 0 });
    expect(h.confirm).toHaveBeenCalledOnce();
    expect(h.posted).toEqual(['countActive', 'countActive', 'shutdown']);
  });

  it('once Quit is chosen, quits exactly once by 9.5 seconds with no reply or exit', async () => {
    const h = harness();
    h.controller.requestClose();
    h.reply({ type: 'activeCount', count: 0 });
    h.answer(true);
    await settle();
    expect(closeDecision('linux', h.controller.shuttingDown, true)).toBe('allow');
    await vi.advanceTimersByTimeAsync(FORCE_STOP_AT_MS - 1);
    expect(h.posted).toEqual(['countActive', 'shutdown']);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.posted).toEqual(['countActive', 'shutdown', 'forceStop']);
    await vi.advanceTimersByTimeAsync(KILL_AT_MS - FORCE_STOP_AT_MS - 1);
    expect(h.kill).not.toHaveBeenCalled();
    expect(h.quit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.kill).toHaveBeenCalledOnce();
    expect(h.quit).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.quit).toHaveBeenCalledOnce();
    expect(closeDecision('linux', h.controller.shuttingDown, false)).toBe('allow');
  });

  it('a signal while the close prompt is open quits, and the late Cancel changes nothing', async () => {
    const h = harness();
    h.controller.requestClose();
    h.reply({ type: 'activeCount', count: 0 });
    h.controller.signal();
    expect(h.dialogSignal()!.aborted).toBe(true);
    expect(h.posted).toEqual(['countActive', 'shutdown']);
    await settle();
    h.answer(false);
    await settle();
    expect(h.controller.shuttingDown).toBe(true);
    // Not reset to idle: a close or Ctrl+Q now starts nothing new.
    h.controller.requestClose();
    expect(h.controller.allowQuit()).toBe(false);
    expect(h.posted).toEqual(['countActive', 'shutdown']);
    await vi.advanceTimersByTimeAsync(KILL_AT_MS);
    expect(h.kill).toHaveBeenCalledOnce();
    expect(h.quit).toHaveBeenCalledOnce();
  });

  it('closes the prompt and quits when the server exits while it is open', async () => {
    const h = harness();
    h.controller.requestClose();
    h.reply({ type: 'activeCount', count: 0 });
    h.exit();
    expect(h.dialogSignal()!.aborted).toBe(true);
    expect(h.quit).toHaveBeenCalledOnce();
    expect(h.posted).toEqual(['countActive']);
    await settle();
    h.answer(false);
    await settle();
    expect(h.controller.allowQuit()).toBe(true);
    await vi.advanceTimersByTimeAsync(KILL_AT_MS);
    expect(h.kill).not.toHaveBeenCalled();
    expect(h.quit).toHaveBeenCalledOnce();
  });

  it('a signal while a close is counting quits without asking', () => {
    const h = harness();
    h.controller.requestClose();
    h.controller.signal();
    h.reply({ type: 'activeCount', count: 0 });
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.posted).toEqual(['countActive', 'shutdown']);
  });

  it('with no server running, a close quits straight away without a dialog', () => {
    for (const h of [harness({ noServer: true }), harness({ running: false })]) {
      h.controller.requestClose();
      expect(h.confirm).not.toHaveBeenCalled();
      expect(h.posted).toEqual([]);
      expect(h.quit).toHaveBeenCalledOnce();
      // The quit() call re-enters before-quit, which lets it through.
      expect(h.controller.allowQuit()).toBe(true);
    }
  });
});

describe('requestClose with the server gone', () => {
  it('quits once however many closes arrive', () => {
    const h = harness({ running: false });
    h.controller.requestClose();
    h.controller.requestClose();
    h.controller.requestClose();
    expect(h.quit).toHaveBeenCalledOnce();
    expect(h.confirm).not.toHaveBeenCalled();
  });
});

describe('window close wiring in main', () => {
  it('decides from process.platform, keeps the bounds save, and quits or asks only when prevented', () => {
    const main = readFileSync(
      path.join(import.meta.dirname, '..', '..', 'electron', 'main.ts'),
      'utf8',
    );
    expect(main).toMatch(
      /win\.on\('close', \(event\) => \{\s*clearTimeout\(saveTimer\);\s*saveBounds\(win\);\s*const decision = closeDecision\(process\.platform, quitter\.shuttingDown, serverRunning\);\s*if \(decision === 'allow'\) return;\s*event\.preventDefault\(\);\s*(?:\/\/.*\s*)*if \(decision === 'quit'\) setImmediate\(\(\) => quitter\.requestClose\(\)\);\s*else quitter\.requestClose\(\);\s*\}\);/,
    );
    expect(main).toMatch(/dialog\.showMessageBox\(\{ \.\.\.confirmPrompt\(count\), signal \}\)/);
  });
});
