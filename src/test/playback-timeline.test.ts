import { describe, expect, it } from 'vitest';
import { PlaybackTimeline } from '../desktop/renderer/playback-timeline.js';

describe('Gemini playback timing', () => {
  it('keeps jittered chunks contiguous when each arrives before the buffered tail', () => {
    const playback = new PlaybackTimeline();
    expect(playback.schedule(0, 0.02)).toBeCloseTo(0.045);
    // The old max(tail, now + 15 ms) rule inserted a gap here despite queued audio.
    expect(playback.schedule(0.06, 0.02)).toBeCloseTo(0.065);
    expect(playback.schedule(0.08, 0.02)).toBeCloseTo(0.085);
    expect(playback.snapshot().underruns).toBe(0);
  });

  it('preserves all four seconds of a burst that used to clear the entire queue', () => {
    const playback = new PlaybackTimeline();
    for (let chunk = 0; chunk < 100; chunk++) {
      expect(playback.schedule(0, 0.04)).toBeCloseTo(0.045 + chunk * 0.04);
    }
    expect(playback.snapshot()).toMatchObject({ peakQueuedMs: 4045, droppedChunks: 0, overflowTurns: 0 });
  });

  it('counts an in-turn underrun and leaves a normal silence between turns uncounted', () => {
    const playback = new PlaybackTimeline();
    playback.schedule(0, 0.02);
    expect(playback.schedule(0.09, 0.02)).toBeCloseTo(0.135);
    playback.finishTurn();
    expect(playback.schedule(1, 0.02)).toBeCloseTo(1.045);
    expect(playback.snapshot()).toMatchObject({ underruns: 1, longestGapMs: 25 });
  });

  it('keeps the scheduled beginning of an over-budget turn and rejects only its tail', () => {
    const playback = new PlaybackTimeline();
    playback.schedule(0, 5);
    expect(playback.schedule(0, 2)).toBeUndefined();
    expect(playback.schedule(1, 0.04)).toBeUndefined();
    playback.finishTurn();
    expect(playback.schedule(1, 0.04)).toBeCloseTo(5.045);
    expect(playback.snapshot()).toMatchObject({ overflowTurns: 1, droppedChunks: 2 });
    playback.clear();
    expect(playback.schedule(1.1, 0.04)).toBeCloseTo(1.145);
    expect(playback.snapshot().underruns).toBe(0);
  });
});
