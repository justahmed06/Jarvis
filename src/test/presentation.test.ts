import { describe, expect, it } from 'vitest';
import { clampBounds } from '../desktop/presentation.cjs';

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
