import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

// Native probe ownership (re-reviews of bf59b01 and ac4f203). The probe may terminate only children it demonstrably
// created for one launcher dispatch, must count a termination only after the process exited, and must leave anything
// of uncertain ownership running and reported. It never kills by PID or image name.
const require = createRequire(import.meta.url);
type Child = EventEmitter & { pid: number; spawnfile: string; spawnargs: string[]; exitCode: number | null; signalCode: string | null; killed: boolean; kill: ReturnType<typeof vi.fn> };
const probe = require('../../scripts/execution-native-probe.cjs') as {
  captureDispatch<T>(target: { file: string; args: string[] }, dispatch: () => T, cp?: { spawn: (...args: unknown[]) => unknown }): { result: T; owned: Child[]; foreign: number };
  terminateOwned(children: Child[], options?: { timeoutMs?: number }): Promise<{ terminated: number; alreadyExited: number; failed: number }>;
  unownedNew(baseline: { pid: number }[], after: { pid: number }[], owned: Child[]): number;
};

let nextPid = 1000;
/** A fake child. With exits true, kill() makes it exit (asynchronously, like a real process). */
function fakeChild(file: string, args: string[] = [], { exits = true, running = true } = {}): Child {
  const child = Object.assign(new EventEmitter(), {
    pid: nextPid++, spawnfile: file, spawnargs: [file, ...args], exitCode: running ? null : 0, signalCode: null as string | null, killed: false,
  }) as Child;
  child.kill = vi.fn(() => {
    child.killed = true;
    if (exits) setTimeout(() => { child.signalCode = 'SIGTERM'; child.emit('exit', null, 'SIGTERM'); }, 5);
    return exits;
  });
  return child;
}
/** A stand-in for node:child_process whose spawn returns fake children. */
function fakeModule() {
  const spawned: Child[] = [];
  const cp = { spawn: (file: unknown, args: unknown) => { const child = fakeChild(String(file), (args as string[]) ?? []); spawned.push(child); return child; } };
  return { cp, spawned };
}
const target = { file: 'C:\\Windows\\System32\\notepad.exe', args: [] as string[] };

describe('native probe ownership', () => {
  it('captures only the child spawned synchronously by the dispatch for its own target', async () => {
    const { cp, spawned } = fakeModule();
    const original = cp.spawn;
    const unrelatedLater: Child[] = [];
    // An unrelated operation that spawns concurrently (next turn of the event loop) during the probe.
    setImmediate(() => unrelatedLater.push(cp.spawn('C:\\Tools\\unrelated.exe', []) as Child));
    const captured = probe.captureDispatch(target, () => { cp.spawn(target.file, target.args); return 'accepted'; }, cp);
    await new Promise(resolve => setImmediate(resolve));
    expect(cp.spawn).toBe(original);
    expect(captured.result).toBe('accepted');
    expect(captured.owned).toEqual([spawned[0]]);
    expect(unrelatedLater).toHaveLength(1);
    expect(captured.owned).not.toContain(unrelatedLater[0]);
  });

  it('does not own a child spawned during the dispatch for a different file or arguments', () => {
    const { cp, spawned } = fakeModule();
    const captured = probe.captureDispatch(target, () => {
      cp.spawn('C:\\Tools\\unrelated.exe', []);
      cp.spawn(target.file, ['--other']);
      cp.spawn(target.file, []);
      return true;
    }, cp);
    expect(captured.owned).toEqual([spawned[2]]);
    expect(captured.foreign).toBe(2);
  });

  it('restores spawn even when the dispatch throws', () => {
    const { cp } = fakeModule();
    const original = cp.spawn;
    expect(() => probe.captureDispatch(target, () => { throw new Error('boom'); }, cp)).toThrow('boom');
    expect(cp.spawn).toBe(original);
  });

  it('counts a termination only after the process exited, and reports failed kills', async () => {
    const exits = fakeChild(target.file);
    const refuses = fakeChild(target.file, [], { exits: false });
    const done = fakeChild(target.file, [], { running: false });
    const result = await probe.terminateOwned([exits, refuses, done], { timeoutMs: 100 });
    expect(result).toEqual({ terminated: 1, alreadyExited: 1, failed: 1 });
    expect(done.kill).not.toHaveBeenCalled();
  });

  it('reports a kill that returns true but never exits as failed', async () => {
    const child = fakeChild(target.file, [], { exits: false });
    child.kill.mockImplementation(() => { child.killed = true; return true; });
    expect(await probe.terminateOwned([child], { timeoutMs: 50 })).toEqual({ terminated: 0, alreadyExited: 0, failed: 1 });
  });

  it('Windows Store delegation: the stub exits, and the app process it delegated to is left running and reported', async () => {
    // explorer.exe shell:AppsFolder (or the System32 Notepad stub) hands off and exits; Windows starts the real app.
    const stub = fakeChild('C:\\Windows\\explorer.exe', ['shell:AppsFolder\\Microsoft.Paint_8wekyb3d8bbwe!App'], { running: false });
    const delegated = { pid: 777 };
    expect(await probe.terminateOwned([stub], { timeoutMs: 50 })).toEqual({ terminated: 0, alreadyExited: 1, failed: 0 });
    expect(stub.kill).not.toHaveBeenCalled();
    expect(probe.unownedNew([{ pid: 1 }], [{ pid: 1 }, delegated], [stub])).toBe(1);
  });

  it('never terminates by PID or image name, and never patches spawn across awaits', () => {
    const source = readFileSync('scripts/execution-native-probe.cjs', 'utf8');
    expect(source).not.toMatch(/process\.kill\s*\(/);
    expect(source).not.toMatch(/taskkill/i);
    expect(source).not.toMatch(/recordLaunches/);
  });
});
