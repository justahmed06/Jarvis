import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceAudio } from '../desktop/renderer/audio.js';

interface Scheduled {
  start: number;
  duration: number;
  stop: ReturnType<typeof vi.fn>;
}

let clock: number;
let scheduled: Scheduled[];

class PlaybackContext {
  get currentTime() { return clock; }
  destination = {};
  getOutputTimestamp() { return { contextTime: clock, performanceTime: 1 }; }
  createBuffer(_channels: number, samples: number, rate: number) {
    return { duration: samples / rate, getChannelData: () => new Float32Array(samples) };
  }
  createBufferSource() {
    const source = {
      buffer: { duration: 0 },
      connect() {},
      disconnect() {},
      stop: vi.fn(),
      start: (start: number) => scheduled.push({ start, duration: source.buffer.duration, stop: source.stop }),
    };
    return source;
  }
}

function sendBurst(audio: VoiceAudio, count = 100) {
  const pcm = new Uint8Array(960);
  for (let i = 0; i < count; i++) audio.play(pcm);
}

function tick(milliseconds: number) {
  clock += milliseconds / 1000;
  vi.advanceTimersByTime(milliseconds);
}

describe('scheduling around desktop resizing', () => {
  beforeEach(() => {
    clock = 0;
    scheduled = [];
    vi.useFakeTimers();
    vi.stubGlobal('AudioContext', PlaybackContext);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('keeps already queued audio scheduled across a late renderer callback after the initial resize prime', () => {
    const audio = new VoiceAudio(() => {});
    sendBurst(audio);
    audio.prepareForResize();
    for (let step = 0; step < 8; step++) tick(20);

    // Web Audio advances while the renderer cannot service its timer.
    clock += .600;
    vi.advanceTimersByTime(25);
    expect(audio.diagnostics()).toMatchObject({ underruns: 0, droppedChunks: 0, overflowTurns: 0 });
    expect(scheduled[0].start).toBeCloseTo(.045);
    for (let i = 1; i < scheduled.length; i++) {
      expect(scheduled[i].start).toBeCloseTo(scheduled[i - 1].start + scheduled[i - 1].duration, 6);
    }

    for (let step = 0; step < 35; step++) tick(20);
    const tail = scheduled.at(-1)!;
    expect(tail.start + tail.duration - clock).toBeLessThanOrEqual(.17);
  });

  it('primes packets arriving during a move without increasing startup lead and resets on interruption', () => {
    const audio = new VoiceAudio(() => {});
    audio.prepareForResize();
    sendBurst(audio);
    expect(scheduled[0].start).toBeCloseTo(.045);
    expect(scheduled.at(-1)!.start).toBeGreaterThan(.60);

    audio.clear(true);
    expect(scheduled.every(source => source.stop.mock.calls.length === 1)).toBe(true);
    scheduled = [];
    sendBurst(audio);
    expect(scheduled[0].start).toBeCloseTo(.045);
    expect(scheduled.at(-1)!.start + scheduled.at(-1)!.duration).toBeLessThanOrEqual(.17);
  });
});
