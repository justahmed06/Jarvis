import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  approvalDialogOptions, classify, EXECUTION_LIMITS, ExecutionController, showApproval,
  type ActionResponse, type ApprovalRequest, type ExecutionOptions,
} from '../desktop/execution.cjs';
import { catalogEntry, type CatalogEntry, type LaunchTarget, type ProcessSample } from '../desktop/windows-launch.cjs';

// Operation Execution controller: gates, approval, A2 re-authorization, A1 evidence (AC-E2, E3, E6, E7, E8, E9).
type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };
const deferred = <T,>(): Deferred<T> => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const targetOf = (entry: CatalogEntry): LaunchTarget => ({ app: entry.id, file: `C:\\Windows\\System32\\${entry.id}.exe`, args: [], location: `C:\\Windows\\System32\\${entry.id}.exe` });

function harness(manual = false) {
  const state = { enabled: 'enabled' as ReturnType<ExecutionOptions['enabled']>, session: 7, visible: true, locked: false, spoke: true, now: 1_000_000 };
  const responses: { session: number; id: string; response: ActionResponse }[] = [];
  const confirms: { request: ApprovalRequest; signal: AbortSignal; answer: (approved: boolean) => void }[] = [];
  const resolves: Deferred<LaunchTarget | null>[] = [];
  const observes: Deferred<ProcessSample[] | null>[] = [];
  const observed: (ProcessSample[] | null)[] = [];
  const ops = {
    resolve: vi.fn((entry: CatalogEntry) => {
      if (!manual) return Promise.resolve(targetOf(entry));
      const next = deferred<LaunchTarget | null>(); resolves.push(next); return next.promise;
    }),
    observe: vi.fn((_image: string, _options?: { windows: boolean }) => {
      if (!manual) return Promise.resolve(observed.length ? observed.shift()! : []);
      const next = deferred<ProcessSample[] | null>(); observes.push(next); return next.promise;
    }),
    spawn: vi.fn(async (_target: LaunchTarget) => true),
    elevation: vi.fn(async () => 'standard' as const),
  };
  const confirm = vi.fn((request: ApprovalRequest, signal: AbortSignal) => new Promise<boolean>(resolve => {
    confirms.push({ request, signal, answer: resolve });
    signal.addEventListener('abort', () => resolve(false), { once: true });
  }));
  const changed = vi.fn();
  const controller = new ExecutionController({
    ops, confirm, changed,
    enabled: () => state.enabled,
    liveSession: () => state.session,
    visible: () => state.visible,
    locked: () => state.locked,
    userSpoke: () => state.spoke,
    respond: (session, id, response) => responses.push({ session, id, response }),
    now: () => state.now,
    wait: async ms => { state.now += ms; },
  });
  const call = (args: unknown = { app: 'notepad' }, id: string | undefined = 'c1', name = 'open_application', session = state.session) =>
    controller.handleCalls(session, [{ id, name, args: args as Record<string, unknown> }]);
  return { state, responses, confirms, resolves, observes, observed, ops, confirm, controller, call, changed };
}
afterEach(() => vi.useRealTimers());

describe('proposal gates (AC-E2)', () => {
  const cases: [string, (h: ReturnType<typeof harness>) => void, string, string?][] = [
    ['unknown function', h => h.call({ app: 'notepad' }, 'c1', 'run_command'), 'refused', 'unknown_function'],
    ['extra argument', h => h.call({ app: 'notepad', args: '--evil' }), 'refused', 'invalid_request'],
    ['path instead of id', h => h.call({ app: 'C:\\Windows\\System32\\cmd.exe' }), 'refused', 'invalid_request'],
    ['missing app', h => h.call({}), 'refused', 'invalid_request'],
    ['non-string app', h => h.call({ app: ['notepad'] }), 'refused', 'invalid_request'],
    ['actions disabled', h => { h.state.enabled = 'disabled'; h.call(); }, 'refused', 'disabled'],
    ['elevation unverified', h => { h.state.enabled = 'unverified'; h.call(); }, 'refused', 'disabled'],
    ['running elevated', h => { h.state.enabled = 'elevated'; h.call(); }, 'refused', 'elevated'],
    ['desktop locked', h => { h.state.locked = true; h.call(); }, 'refused', 'locked'],
    ['Jarvis hidden', h => { h.state.visible = false; h.call(); }, 'refused', 'hidden'],
    ['no recent user speech (A6)', h => { h.state.spoke = false; h.call(); }, 'refused', 'not_requested'],
  ];
  it.each(cases)('%s: one response, no dialog, no spawn', async (_name, act, status, reason) => {
    const h = harness();
    act(h);
    await flush();
    expect(h.responses).toHaveLength(1);
    expect(h.responses[0]).toMatchObject({ session: 7, id: 'c1', response: { status, reason, launch: 'not_attempted' } });
    expect(h.responses[0].response.detail).toMatch(/Nothing was opened\.$/);
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.ops.spawn).not.toHaveBeenCalled();
  });

  it('ignores calls from another session and calls without an id', async () => {
    const h = harness();
    h.call({ app: 'notepad' }, 'c1', 'open_application', 6);
    h.controller.handleCalls(7, [{ name: 'open_application', args: { app: 'notepad' } }]);
    h.controller.handleCalls(7, [{ id: '', name: 'open_application', args: { app: 'notepad' } }]);
    await flush();
    expect(h.responses).toEqual([]);
    expect(h.confirm).not.toHaveBeenCalled();
  });

  it('answers a second call busy while one is pending, including parallel calls in one message', async () => {
    const h = harness();
    h.controller.handleCalls(7, [{ id: 'a', name: 'open_application', args: { app: 'notepad' } }, { id: 'b', name: 'open_application', args: { app: 'paint' } }]);
    await flush();
    h.call({ app: 'calculator' }, 'c');
    expect(h.confirm).toHaveBeenCalledTimes(1);
    expect(h.responses.map(r => [r.id, r.response.status])).toEqual([['b', 'busy'], ['c', 'busy']]);
  });

  it('limits proposals per minute and pauses after two declines (AC-E9)', async () => {
    const h = harness();
    for (let i = 0; i < 2; i++) {
      h.call({ app: 'notepad' }, `d${i}`);
      await flush();
      h.confirms.at(-1)!.answer(false);
      await flush();
    }
    h.call({ app: 'notepad' }, 'cool');
    await flush();
    expect(h.responses.at(-1)!.response).toMatchObject({ status: 'refused', reason: 'cooldown' });
    h.state.now += EXECUTION_LIMITS.cooldownMs;
    for (let i = 0; i < 2; i++) {
      h.call({ app: 'notepad' }, `ok${i}`);
      await flush();
      h.confirms.at(-1)!.answer(true);
      await flush();
    }
    h.call({ app: 'notepad' }, 'rate');
    await flush();
    expect(h.responses.at(-1)!.response).toMatchObject({ status: 'refused', reason: 'rate_limited' });
    h.state.now += 60_000;
    h.call({ app: 'notepad' }, 'later');
    await flush();
    expect(h.confirms).toHaveLength(5);
  });
});

describe('approval (AC-E3)', () => {
  it('launches exactly the catalog target only after the approve answer and reports the evidence', async () => {
    const h = harness();
    h.observed.push([], [], [{ pid: 41, window: false }], [{ pid: 41, window: true }]);
    h.call({ app: 'calculator' });
    await flush();
    expect(h.ops.spawn).not.toHaveBeenCalled();
    expect(h.controller.status.pending).toMatchObject({ app: 'calculator', label: 'Calculator', stage: 'approval' });
    expect(h.confirms[0].request).toEqual({ id: h.controller.status.pending!.id, app: 'calculator', label: 'Calculator', kind: 'windows',
      location: 'C:\\Windows\\System32\\calculator.exe', expiresInSeconds: 30 });
    h.confirms[0].answer(true);
    await flush();
    expect(h.ops.spawn).toHaveBeenCalledTimes(1);
    expect(h.ops.spawn).toHaveBeenCalledWith(targetOf(catalogEntry('calculator')));
    expect(h.responses).toEqual([{ session: 7, id: 'c1', response: {
      status: 'started_window_detected', app: 'calculator', launch: 'accepted', process: 'new', window: 'detected',
      detail: 'Windows started a new Calculator process and reports a titled main window for it. Jarvis did not check whether it is in front.',
    } }]);
    expect(h.controller.status.pending).toBeUndefined();
    expect(h.controller.status.history[0]).toMatchObject({ app: 'calculator', status: 'started_window_detected', process: 'new', window: 'detected' });
  });

  it('declines without launching when the dialog returns anything but approve', async () => {
    const h = harness();
    h.call();
    await flush();
    h.confirms[0].answer(false);
    await flush();
    expect(h.ops.spawn).not.toHaveBeenCalled();
    expect(h.responses[0].response).toMatchObject({ status: 'declined', launch: 'not_attempted' });
  });

  it('reports a failed approval dialog as an approval failure, never as the user declining (re-review P2)', async () => {
    const h = harness();
    h.confirm.mockImplementationOnce(() => Promise.reject(new Error('dialog failed')));
    h.call();
    await flush();
    expect(h.ops.spawn).not.toHaveBeenCalled();
    expect(h.responses).toHaveLength(1);
    expect(h.responses[0].response).toEqual({ status: 'approval_failed', app: 'notepad', launch: 'not_attempted', process: 'unknown', window: 'unknown',
      detail: 'Jarvis could not show or read the approval dialog for Notepad, so it did not open it. The user did not decide. Nothing was opened.' });
    expect(h.controller.status.history.map(entry => entry.status)).toEqual(['approval_failed']);
  });

  it('expires after thirty seconds, closing the dialog and launching nothing', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.call();
    await flush();
    vi.advanceTimersByTime(EXECUTION_LIMITS.approvalMs);
    await flush();
    expect(h.confirms[0].signal.aborted).toBe(true);
    h.confirms[0].answer(true); // A late click after expiry must not count.
    await flush();
    expect(h.ops.spawn).not.toHaveBeenCalled();
    expect(h.responses).toHaveLength(1);
    expect(h.responses[0].response.status).toBe('expired');
  });

  it('reports an application missing from its location without showing a dialog', async () => {
    const h = harness();
    h.ops.resolve.mockResolvedValueOnce(null);
    h.call({ app: 'chrome' });
    await flush();
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.responses[0].response).toMatchObject({ status: 'unavailable', app: 'chrome' });
  });

  it('does not launch when Windows cannot be queried before launch', async () => {
    const h = harness();
    h.observed.push(null);
    h.call();
    await flush();
    h.confirms[0].answer(true);
    await flush();
    expect(h.ops.spawn).not.toHaveBeenCalled();
    expect(h.responses[0].response).toMatchObject({ status: 'failed', launch: 'not_attempted' });
  });

  it('reports a refused spawn as failed', async () => {
    const h = harness();
    h.ops.spawn.mockResolvedValueOnce(false);
    h.call();
    await flush();
    h.confirms[0].answer(true);
    await flush();
    expect(h.responses[0].response).toMatchObject({ status: 'failed', launch: 'failed', detail: 'Windows did not start Notepad. Nothing was opened.' });
  });

  it('refuses a target that changed between the dialog and launch', async () => {
    const h = harness();
    h.ops.resolve.mockResolvedValueOnce(targetOf(catalogEntry('notepad')))
      .mockResolvedValueOnce({ ...targetOf(catalogEntry('notepad')), file: 'C:\\Users\\Fixture\\notepad.exe' });
    h.call();
    await flush();
    h.confirms[0].answer(true);
    await flush();
    expect(h.ops.spawn).not.toHaveBeenCalled();
    expect(h.responses[0].response.status).toBe('unavailable');
  });
});

describe('A2: authorization re-checked after every pre-launch await (AC-E6)', () => {
  // The four awaits before spawn, in order: initial resolve, the dialog, the pre-launch process snapshot, and the
  // final resolution (review P1-03: final target validation follows the snapshot; spawn follows synchronously).
  const checkpoints = ['resolve', 'dialog', 'snapshot', 'final resolve'] as const;
  type Invalidation = { name: string; apply: (h: ReturnType<typeof harness>) => void; status: 'cancelled' | 'expired'; answered: boolean };
  const invalidations: Invalidation[] = [
    { name: 'renderer cancel', apply: h => h.controller.cancel(h.controller.status.pending!.id), status: 'cancelled', answered: true },
    { name: 'Gemini cancellation', apply: h => h.controller.cancelCalls(7, ['c1']), status: 'cancelled', answered: false },
    { name: 'expiry', apply: h => { h.state.now += 60_000; }, status: 'expired', answered: true },
    { name: 'lock', apply: h => { h.state.locked = true; }, status: 'cancelled', answered: true },
    { name: 'hide', apply: h => { h.state.visible = false; }, status: 'cancelled', answered: true },
    { name: 'Stop', apply: h => { h.state.session = 0; }, status: 'cancelled', answered: false },
    { name: 'session change', apply: h => { h.state.session = 8; }, status: 'cancelled', answered: false },
    { name: 'actions turned off', apply: h => { h.state.enabled = 'disabled'; }, status: 'cancelled', answered: true },
    { name: 'shutdown', apply: h => h.controller.shutdown(), status: 'cancelled', answered: true },
  ];
  const cases = checkpoints.flatMap(point => invalidations.flatMap(invalidation =>
    [false, true].map(prompt => [point, invalidation.name, prompt, invalidation] as const)));

  it.each(cases)('at %s, %s (revalidate called: %s) launches nothing', async (point, _name, prompt, invalidation) => {
    const h = harness(true);
    h.call();
    await flush();
    const advanceTo = async (target: typeof point) => {
      h.resolves[0].resolve(targetOf(catalogEntry('notepad')));
      await flush();
      if (target === 'resolve') return;
      if (target === 'dialog') return;
      h.confirms[0].answer(true);
      await flush();
      if (target === 'snapshot') return;
      h.observes[0].resolve([]);
      await flush();
    };
    if (point === 'resolve') {
      invalidation.apply(h);
      if (prompt) h.controller.revalidate();
      h.resolves[0].resolve(targetOf(catalogEntry('notepad')));
    } else {
      await advanceTo(point);
      invalidation.apply(h);
      if (prompt) h.controller.revalidate();
      if (point === 'dialog') h.confirms[0]?.answer(true);
      if (point === 'snapshot') h.observes[0]?.resolve([]);
      if (point === 'final resolve') h.resolves[1]?.resolve(targetOf(catalogEntry('notepad')));
    }
    await flush();
    // Resolve anything still outstanding, as late native results would.
    h.confirms.forEach(c => c.answer(true));
    h.resolves.forEach(r => r.resolve(targetOf(catalogEntry('notepad'))));
    h.observes.forEach(o => o.resolve([]));
    await flush();
    expect(h.ops.spawn).not.toHaveBeenCalled();
    expect(h.controller.status.pending).toBeUndefined();
    expect(h.controller.status.history).toHaveLength(1);
    // Review P2-02: an expiry after approval is a pre-launch timeout, not an unapproved expiry.
    const status = invalidation.status === 'expired' && (point === 'snapshot' || point === 'final resolve') ? 'timed_out' : invalidation.status;
    expect(h.controller.status.history[0]).toMatchObject({ status, launch: 'not_attempted' });
    expect(h.responses).toHaveLength(invalidation.answered ? 1 : 0);
    if (invalidation.answered) expect(h.responses[0].response.status).toBe(status);
    if (h.confirms[0]) expect(h.confirms[0].signal.aborted).toBe(true);
  });

  it('closes an open dialog immediately when revalidated after Stop', async () => {
    const h = harness();
    h.call();
    await flush();
    h.state.session = 0;
    h.controller.revalidate();
    expect(h.confirms[0].signal.aborted).toBe(true);
  });

  it('after spawn, invalidation cannot cancel; the outcome is recorded but only answered to a live session', async () => {
    const h = harness(true);
    h.call();
    await flush();
    h.resolves[0].resolve(targetOf(catalogEntry('notepad')));
    await flush();
    h.confirms[0].answer(true);
    await flush();
    h.observes[0].resolve([]);
    await flush();
    h.resolves[1].resolve(targetOf(catalogEntry('notepad')));
    await flush();
    expect(h.ops.spawn).toHaveBeenCalledTimes(1);
    h.state.session = 0;
    h.controller.revalidate();
    h.controller.cancel(h.controller.status.pending?.id ?? '');
    h.observes[1].resolve([{ pid: 5, window: true }]);
    await flush();
    expect(h.responses).toEqual([]);
    expect(h.controller.status.history[0]).toMatchObject({ status: 'started_window_detected', launch: 'accepted' });
  });
});

describe('A1: evidence-bound outcomes', () => {
  const notepad = catalogEntry('notepad');
  const edge = catalogEntry('edge');
  it.each([
    ['new process with a titled window', notepad, [], [{ pid: 1, window: true }], 'started_window_detected', 'new', 'detected'],
    ['new process without a window', notepad, [], [{ pid: 1, window: false }], 'started_no_window_detected', 'new', 'not_detected'],
    ['nothing observed', notepad, [], [], 'not_confirmed', 'none', 'not_detected'],
    ['query failed afterwards', notepad, [], null, 'not_confirmed', 'unknown', 'unknown'],
    ['already running, browser child processes only', edge, [{ pid: 9, window: true }], [{ pid: 9, window: true }, { pid: 10, window: false }], 'already_running', 'existing', 'not_detected'],
    ['already running, new titled window', edge, [{ pid: 9, window: true }], [{ pid: 9, window: true }, { pid: 10, window: true }], 'already_running', 'existing', 'detected'],
    ['already running, nothing new', notepad, [{ pid: 3, window: true }], [{ pid: 3, window: true }], 'already_running', 'existing', 'not_detected'],
  ] as const)('%s', (_name, entry, before, after, status, process, window) => {
    const result = classify(entry, [...before], after ? [...after] : null);
    expect(result).toMatchObject({ status, process, window, launch: 'accepted', app: entry.id });
    // Never claim focus or visibility, and claim opening only as an inability to confirm.
    const claims = result.detail.replace('Jarvis did not check whether it is in front.', '');
    expect(claims).not.toMatch(/\bhas focus\b|\bis (now )?(open|visible|focused|in front)\b|\bin the foreground\b/i);
    // "opened" may appear only as an inability to confirm.
    expect(claims.replace(/cannot confirm that [\w ]+ opened/, '')).not.toMatch(/\bopened\b/);
    if (window === 'detected') expect(result.detail).toMatch(/Jarvis did not check whether it is in front\.$/);
  });

  it('stops polling early once a new titled window appears, and otherwise within ten seconds', async () => {
    const h = harness();
    h.observed.push([], [{ pid: 2, window: true }]);
    h.call();
    await flush();
    h.confirms[0].answer(true);
    await flush();
    expect(h.ops.observe).toHaveBeenCalledTimes(2);
    const slow = harness();
    slow.call();
    await flush();
    slow.confirms[0].answer(true);
    await flush();
    expect(slow.ops.observe.mock.calls.length).toBeLessThanOrEqual(1 + EXECUTION_LIMITS.polls.length);
    expect(slow.responses[0].response.status).toBe('not_confirmed');
  });
});

describe('ledger and dialog content (AC-E7, AC-E9)', () => {
  it('keeps at most twenty entries without paths, titles or details, and clears on request', async () => {
    const h = harness();
    for (let i = 0; i < 25; i++) {
      h.state.now += 60_000;
      h.call({ app: 'notepad' }, `c${i}`);
      await flush();
      h.confirms.at(-1)!.answer(i % 2 === 0);
      await flush();
      h.state.now += EXECUTION_LIMITS.cooldownMs;
    }
    const history = h.controller.status.history;
    expect(history).toHaveLength(EXECUTION_LIMITS.history);
    for (const entry of history) {
      expect(Object.keys(entry).sort()).toEqual(['app', 'durationMs', 'id', 'label', 'launch', 'process', 'requestedAt', 'status', 'window']);
    }
    expect(JSON.stringify(history)).not.toMatch(/\\\\|System32|detail/);
    h.controller.clearHistory();
    expect(h.controller.status.history).toEqual([]);
  });

  it('builds the dialog only from catalog constants, defaulting to "Don\'t open"', () => {
    const signal = new AbortController().signal;
    const options = approvalDialogOptions({ id: 'x', app: 'vscode', label: 'Visual Studio Code', kind: 'installed', location: 'C:\\Code.exe', expiresInSeconds: 30 }, signal);
    expect(options).toMatchObject({ buttons: ["Don't open", 'Open Visual Studio Code'], defaultId: 0, cancelId: 0, noLink: true, signal, message: 'Open Visual Studio Code?' });
    expect(options.detail).toContain('Installed app: C:\\Code.exe');
    expect(options.detail).toContain('expires in 30 seconds');
  });

  it('approves only for the approve button of a signal that was not aborted', async () => {
    const request = { id: 'x', app: 'notepad', label: 'Notepad', kind: 'windows', location: 'C:\\n.exe', expiresInSeconds: 30 } as const;
    const host = { showMessageBox: vi.fn(async () => ({ response: 1 })) };
    expect(await showApproval(host, request, new AbortController().signal)).toBe(true);
    host.showMessageBox.mockResolvedValueOnce({ response: 0 });
    expect(await showApproval(host, request, new AbortController().signal)).toBe(false);
    const aborted = new AbortController();
    aborted.abort();
    host.showMessageBox.mockClear();
    expect(await showApproval(host, request, aborted.signal)).toBe(false);
    expect(host.showMessageBox).not.toHaveBeenCalled();
    const late = new AbortController();
    host.showMessageBox.mockImplementationOnce(async () => { late.abort(); return { response: 1 }; });
    expect(await showApproval(host, request, late.signal)).toBe(false);
  });

  it('lists available applications from fixed resolution only', async () => {
    const h = harness();
    h.ops.resolve.mockImplementation(async entry => entry.kind === 'installed' && entry.id !== 'edge' ? null : targetOf(entry));
    expect(await h.controller.available()).toEqual(['notepad', 'calculator', 'paint', 'snipping_tool', 'settings', 'edge']);
  });
});

// Independent review of bf8b50e: regressions written before the corrections.
describe('review remediation', () => {
  const approveFirst = async (h: ReturnType<typeof harness>) => { await flush(); h.confirms.at(-1)!.answer(true); await flush(); };

  it('P1-02: the approval dialog has no parent window, so Jarvis controls stay usable while it is open', async () => {
    const request = { id: 'x', app: 'notepad', label: 'Notepad', kind: 'windows', location: 'C:\\n.exe', expiresInSeconds: 30 } as const;
    const host = { showMessageBox: vi.fn(async (..._args: unknown[]) => ({ response: 1 })) };
    const signal = new AbortController().signal;
    expect(await showApproval(host, request, signal)).toBe(true);
    expect(host.showMessageBox).toHaveBeenCalledTimes(1);
    expect(host.showMessageBox.mock.calls[0]).toEqual([approvalDialogOptions(request, signal)]);
  });

  it('P1-03: a target that disappears during the pre-launch snapshot is not launched', async () => {
    const h = harness();
    let gone = false;
    h.ops.resolve.mockImplementation(async entry => gone ? null : targetOf(entry));
    h.ops.observe.mockImplementationOnce(async () => { gone = true; return []; });
    h.call();
    await approveFirst(h);
    expect(h.ops.spawn).not.toHaveBeenCalled();
    expect(h.responses[0].response).toMatchObject({ status: 'unavailable', launch: 'not_attempted' });
  });

  it('P1-03: a target swapped during the pre-launch snapshot is not launched, and the final resolution follows the snapshot', async () => {
    const h = harness();
    const order: string[] = [];
    let swapped = false;
    h.ops.resolve.mockImplementation(async entry => { order.push('resolve'); return swapped ? { ...targetOf(entry), file: 'C:\\Users\\Fixture\\notepad.exe' } : targetOf(entry); });
    h.ops.observe.mockImplementationOnce(async () => { order.push('observe'); swapped = true; return []; });
    h.call();
    await approveFirst(h);
    expect(order.slice(-2)).toEqual(['observe', 'resolve']);
    expect(h.ops.spawn).not.toHaveBeenCalled();
    expect(h.responses[0].response.status).toBe('unavailable');
  });

  it('P2-01: a replayed call id while pending is ignored: no busy reply, no second dialog', async () => {
    const h = harness();
    h.call({ app: 'notepad' }, 'same');
    await flush();
    h.call({ app: 'notepad' }, 'same');
    await flush();
    expect(h.confirm).toHaveBeenCalledTimes(1);
    expect(h.responses).toEqual([]);
    h.confirms[0].answer(true);
    await flush();
    expect(h.responses.map(r => r.id)).toEqual(['same']);
  });

  it('P2-01: a replayed call id after completion gets no second dialog, launch or response', async () => {
    const h = harness();
    h.call({ app: 'notepad' }, 'same');
    await approveFirst(h);
    h.state.now += 60_000;
    h.call({ app: 'calculator' }, 'same');
    await flush();
    expect(h.confirm).toHaveBeenCalledTimes(1);
    expect(h.ops.spawn).toHaveBeenCalledTimes(1);
    expect(h.responses).toHaveLength(1);
  });

  it('P2-01: call ids are scoped to their session', async () => {
    const h = harness();
    h.call({ app: 'notepad' }, 'same');
    await approveFirst(h);
    h.state.session = 8;
    h.state.now += 60_000;
    h.call({ app: 'notepad' }, 'same', 'open_application', 8);
    await flush();
    expect(h.confirm).toHaveBeenCalledTimes(2);
  });

  it('P2-01: a call withdrawn after launch gets no response, and history keeps the launch evidence', async () => {
    const h = harness(true);
    h.call();
    await flush();
    h.resolves[0].resolve(targetOf(catalogEntry('notepad')));
    await flush();
    h.confirms[0].answer(true);
    await flush();
    h.observes[0].resolve([]);
    await flush();
    h.resolves[1].resolve(targetOf(catalogEntry('notepad')));
    await flush();
    expect(h.ops.spawn).toHaveBeenCalledTimes(1);
    h.controller.cancelCalls(7, ['c1']);
    h.observes[1].resolve([{ pid: 5, window: true }]);
    await flush();
    expect(h.responses).toEqual([]);
    expect(h.controller.status.history).toHaveLength(1);
    expect(h.controller.status.history[0]).toMatchObject({ status: 'started_window_detected', launch: 'accepted' });
  });

  it('P2-01: a lookup that rejects after cancellation leaves exactly one history row', async () => {
    const h = harness(true);
    h.call();
    await flush();
    h.controller.cancel(h.controller.status.pending!.id);
    h.resolves[0].promise.catch(() => {});
    (h.resolves[0] as unknown as { resolve: (v: unknown) => void }).resolve(Promise.reject(new Error('lstat failed')));
    await flush();
    expect(h.controller.status.history.map(entry => entry.status)).toEqual(['cancelled']);
    expect(h.responses).toHaveLength(1);
  });

  it('P2-02: a timeout after approval is reported as a post-approval timeout, not as unapproved expiry', async () => {
    const h = harness();
    h.ops.observe.mockImplementationOnce(async () => { h.state.now += EXECUTION_LIMITS.prelaunchMs + 1; return []; });
    h.call();
    await approveFirst(h);
    expect(h.ops.spawn).not.toHaveBeenCalled();
    expect(h.responses[0].response.status).toBe('timed_out');
    expect(h.responses[0].response.detail).not.toMatch(/Nobody approved/);
    expect(h.responses[0].response.detail).toMatch(/Nothing was opened\.$/);
  });

  it('P2-02: an already running app is reported within the short existing-process budget, without claiming a window', async () => {
    const h = harness();
    h.observed.push([{ pid: 3, window: true }]);
    h.ops.observe.mockImplementation(async () => h.observed.length ? h.observed.shift()! : [{ pid: 3, window: true }]);
    h.call();
    await flush();
    const approvedAt = h.state.now;
    h.confirms[0].answer(true);
    await flush();
    expect(h.responses[0].response).toMatchObject({ status: 'already_running', process: 'existing', window: 'not_detected' });
    expect(h.state.now - approvedAt).toBeLessThanOrEqual(EXECUTION_LIMITS.existingMs);
  });

  it('P2-02: the pre-launch snapshot does not ask Windows for window titles', async () => {
    const h = harness();
    h.call();
    await approveFirst(h);
    expect(h.ops.observe.mock.calls[0]).toEqual(['Notepad.exe', { windows: false }]);
    expect(h.ops.observe.mock.calls.slice(1).every(args => args[1] === undefined || (args[1] as { windows: boolean }).windows)).toBe(true);
  });
});

// Independent re-review of bf59b01: regressions written before the corrections.
describe('re-review remediation', () => {
  const INTERVENING = 513;
  const flood = (h: ReturnType<typeof harness>, prefix: string, count = INTERVENING) => {
    for (let i = 0; i < count; i++) h.call({}, `${prefix}-${i}`);
  };
  const rejected = () => Promise.reject(new Error('dialog failed'));

  it('a pending call id stays de-duplicated after 513 intervening calls', async () => {
    const h = harness();
    h.call({ app: 'notepad' }, 'A');
    await flush();
    flood(h, 'p');
    h.call({ app: 'notepad' }, 'A');
    await flush();
    expect(h.confirm).toHaveBeenCalledTimes(1);
    expect(h.responses.filter(r => r.id === 'A')).toEqual([]);
    h.confirms[0].answer(false);
    await flush();
    expect(h.responses.filter(r => r.id === 'A').map(r => r.response.status)).toEqual(['declined']);
    expect(h.controller.status.history.map(entry => entry.status)).toEqual(['declined']);
  });

  it('a withdrawn call id stays de-duplicated after 513 intervening calls', async () => {
    const h = harness();
    h.call({ app: 'notepad' }, 'A');
    await flush();
    h.controller.cancelCalls(7, ['A']);
    flood(h, 'w');
    h.call({ app: 'notepad' }, 'A');
    await flush();
    h.confirms.forEach(c => c.answer(false));
    await flush();
    expect(h.confirm).toHaveBeenCalledTimes(1);
    expect(h.responses.filter(r => r.id === 'A')).toEqual([]);
    expect(h.controller.status.history.map(entry => entry.status)).toEqual(['cancelled']);
    expect(h.ops.spawn).not.toHaveBeenCalled();
  });

  it('a finished call id stays de-duplicated after 513 intervening calls', async () => {
    const h = harness();
    h.call({ app: 'notepad' }, 'A');
    await flush();
    h.confirms[0].answer(true);
    await flush();
    flood(h, 'f');
    h.state.now += 60_000;
    h.call({ app: 'notepad' }, 'A');
    await flush();
    expect(h.confirm).toHaveBeenCalledTimes(1);
    expect(h.ops.spawn).toHaveBeenCalledTimes(1);
    expect(h.responses.filter(r => r.id === 'A')).toHaveLength(1);
  });

  it('fails closed once the session id bound is reached, until a new session begins', async () => {
    const h = harness();
    flood(h, 'x', EXECUTION_LIMITS.callIds);
    const answered = h.responses.length;
    h.call({ app: 'notepad' }, 'fresh');
    h.call({ app: 'notepad' }, 'x-0');
    await flush();
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.responses).toHaveLength(answered);
    expect(h.controller.status.message).toMatch(/Stop/);
    h.state.session = 8;
    h.call({ app: 'notepad' }, 'fresh', 'open_application', 8);
    await flush();
    expect(h.confirm).toHaveBeenCalledTimes(1);
    expect(h.controller.status.message).toBeUndefined();
  });

  it('withdrawal still cancels a pending request when the bound is reached', async () => {
    const h = harness();
    h.call({ app: 'notepad' }, 'A');
    await flush();
    flood(h, 'y', EXECUTION_LIMITS.callIds);
    h.controller.cancelCalls(7, ['A', 'unseen']);
    await flush();
    expect(h.confirms[0].signal.aborted).toBe(true);
    expect(h.controller.status.history.map(entry => entry.status)).toEqual(['cancelled']);
    expect(h.responses.filter(r => r.id === 'A')).toEqual([]);
  });

  it('dialog errors launch nothing and neither count as declines nor trigger the cooldown', async () => {
    const h = harness();
    for (let i = 0; i < 3; i++) {
      h.confirm.mockImplementationOnce(rejected);
      h.call({ app: 'notepad' }, `err-${i}`);
      await flush();
    }
    h.call({ app: 'notepad' }, 'after');
    await flush();
    expect(h.confirm).toHaveBeenCalledTimes(4);
    expect(h.responses.filter(r => r.id.startsWith('err-')).map(r => r.response.status)).toEqual(['approval_failed', 'approval_failed', 'approval_failed']);
    expect(h.ops.spawn).not.toHaveBeenCalled();
    expect(h.responses.some(r => r.response.reason === 'cooldown')).toBe(false);
  });

  it('a dialog error after cancellation leaves the cancellation as the only outcome', async () => {
    const h = harness();
    let reject!: (error: Error) => void;
    h.confirm.mockImplementationOnce(() => new Promise<boolean>((_resolve, fail) => { reject = fail; }));
    h.call();
    await flush();
    h.controller.cancel(h.controller.status.pending!.id);
    reject(new Error('dialog failed late'));
    await flush();
    expect(h.controller.status.history.map(entry => entry.status)).toEqual(['cancelled']);
    expect(h.responses.map(r => r.response.status)).toEqual(['cancelled']);
  });

  it('a dialog error after the session ended sends no response', async () => {
    const h = harness();
    let reject!: (error: Error) => void;
    h.confirm.mockImplementationOnce(() => new Promise<boolean>((_resolve, fail) => { reject = fail; }));
    h.call();
    await flush();
    h.state.session = 0;
    reject(new Error('dialog failed late'));
    await flush();
    expect(h.responses).toEqual([]);
    expect(h.controller.status.history).toHaveLength(1);
    expect(h.ops.spawn).not.toHaveBeenCalled();
  });
});
