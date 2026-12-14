import { describe, expect, it } from 'vitest';
import { StartGuard } from '../desktop/start-guard.cjs';

// Review P1-01: the integrated race is covered by the desktop smoke; this pins the guard's semantics.
describe('StartGuard', () => {
  it('a Start stays current until it is cancelled or superseded', () => {
    const guard = new StartGuard();
    const first = guard.begin();
    expect(first()).toBe(true);
    const second = guard.begin();
    expect(first()).toBe(false);
    expect(second()).toBe(true);
    guard.cancel();
    expect(second()).toBe(false);
    expect(guard.begin()()).toBe(true);
  });
});
