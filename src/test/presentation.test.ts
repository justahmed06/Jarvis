import type { BaseWindow, Screen, WebContentsView } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { clampBounds, WindowPresentation } from '../desktop/presentation.cjs';

describe('Primary window display recovery', () => {
  const bounds = { x: 2200, y: 100, width: 960, height: 680 };
  const workArea = { x: 0, y: 0, width: 1920, height: 1040 };

  function fixture(maximized = false, destroyed = false, current = bounds) {
    const window = {
      on: vi.fn(),
      contentView: { addChildView: vi.fn() },
      getContentBounds: () => ({ width: 960, height: 680 }),
      isMaximized: () => maximized,
      isDestroyed: () => destroyed,
      getBounds: vi.fn(() => current),
      setBounds: vi.fn(),
    };
    const screen = { getDisplayMatching: vi.fn(() => ({ workArea })) };
    const host = window as unknown as BaseWindow;
    const view = { setBounds: vi.fn() } as unknown as WebContentsView;
    const presentation = new WindowPresentation(host, host, view, screen as unknown as Screen);
    return { window, presentation };
  }

  it.each(['command', 'companion'] as const)('recovers an off-screen %s window', mode => {
    const { window, presentation } = fixture();
    presentation.mode = mode;
    presentation.recoverPosition();
    expect(window.setBounds).toHaveBeenCalledExactlyOnceWith({ ...bounds, x: 960 });
  });

  it('keeps maximized or destroyed windows out of the repositioning path', () => {
    for (const { window, presentation } of [fixture(true), fixture(false, true)]) {
      presentation.recoverPosition();
      expect(window.getBounds).not.toHaveBeenCalled();
      expect(window.setBounds).not.toHaveBeenCalled();
    }
  });

  it('does not resize a window already within its work area', () => {
    const { window, presentation } = fixture(false, false, { ...bounds, x: 100 });
    presentation.recoverPosition();
    expect(window.setBounds).not.toHaveBeenCalled();
  });
});

describe('Windows work-area coordinates', () => {
  const left = { x: -1920, y: -200, width: 1920, height: 1040 };
  it('preserves a valid position on a display left of primary', () => {
    const bounds = { x: -810, y: 75, width: 400, height: 276 };
    expect(clampBounds(bounds, left)).toEqual(bounds);
  });
  it('recovers a removed monitor and keeps taskbar space clear', () => {
    expect(clampBounds({ x: 3200, y: 1400, width: 400, height: 276 }, left))
      .toEqual({ x: -400, y: 564, width: 400, height: 276 });
  });
  it('fits a restored oversized window to a smaller work area', () => {
    expect(clampBounds({ x: -2200, y: -400, width: 3000, height: 1800 }, left)).toEqual(left);
  });
});
