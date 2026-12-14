import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

// Re-review of bf59b01: the native probe may terminate only processes it demonstrably created. It must never kill a
// process because its image name or PID appears in a later snapshot (a user may start the same app meanwhile).
const require = createRequire(import.meta.url);
const probe = require('../../scripts/execution-native-probe.cjs') as {
  cleanupOwned(children: Array<{ exitCode: number | null; signalCode: string | null; killed: boolean; kill(): boolean }>): { killed: number; exited: number };
  recordLaunches(): { children: unknown[]; restore(): void };
};

const child = (state: Partial<{ exitCode: number | null; signalCode: string | null; killed: boolean }> = {}) =>
  ({ exitCode: null, signalCode: null, killed: false, ...state, kill: vi.fn(() => true) });

describe('native probe cleanup', () => {
  it('terminates only probe-spawned children that are still running, through their own handle', () => {
    const running = child();
    const exited = child({ exitCode: 0 });
    const signalled = child({ signalCode: 'SIGTERM' });
    const alreadyKilled = child({ killed: true });
    expect(probe.cleanupOwned([running, exited, signalled, alreadyKilled])).toEqual({ killed: 1, exited: 3 });
    expect(running.kill).toHaveBeenCalledTimes(1);
    for (const other of [exited, signalled, alreadyKilled]) expect(other.kill).not.toHaveBeenCalled();
  });

  it('records the processes the launcher spawns and restores child_process afterwards', () => {
    const childProcess = require('node:child_process') as typeof import('node:child_process');
    const original = childProcess.spawn;
    const recorder = probe.recordLaunches();
    expect(childProcess.spawn).not.toBe(original);
    const spawned = childProcess.spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    expect(recorder.children).toEqual([spawned]);
    recorder.restore();
    expect(childProcess.spawn).toBe(original);
  });

  it('never terminates by PID or image name', () => {
    const source = readFileSync('scripts/execution-native-probe.cjs', 'utf8');
    expect(source).not.toMatch(/process\.kill\s*\(/);
    expect(source).not.toMatch(/taskkill/i);
  });
});
