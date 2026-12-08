import { describe, it, expect, vi } from 'vitest';
import { AdaptiveQuality } from './quality';
import { fixtureSamples, Fixture, rate, duration } from './fixture';

describe('visual spike', () => {
  it('replays identical PCM with isolated pulses, sustain, speech bursts and trailing silence', () => {
    const samples = fixtureSamples();
    expect(samples.length).toBe(rate * duration);
    expect(new Uint8Array(samples.buffer).every((v, i) => v === second[i])).toBe(true);
    function rms(start, end) {
      const slice = samples.slice(start * rate, end * rate);
      return Math.sqrt(slice.reduce((sum, x) => sum + x * x, 0) / slice.length);
    }
    expect(rms(0, .5)).toBe(0);
    expect(rms(.5, .7)).toBeGreaterThan(.03);
    expect(rms(1.55, 2.05)).toBeGreaterThan(.1);
    expect(rms(3, 4)).toBeGreaterThan(.03);
    expect(rms(5, 6)).toBe(0);
  });
  it('preserves pause position and cancels pending playback on interruption', async () => {
    let resume, starts = 0;
    class Context {
      currentTime = 0;
      resume() { return new Promise(resolve => { resume = resolve; }); }
      createBuffer() { return { copyToChannel() { } }; }
      createBufferSource() { return { connect() { }, disconnect() { }, stop() { }, start() { starts++; } }; }
    }
    vi.stubGlobal('AudioContext', Context);
    try {
      const fixture = new Fixture();
      const pending = fixture.play();
      fixture.pause(true); resume(); await pending;
      expect(starts).toBe(0);
      const next = fixture.play(); resume(); await next;
      fixture.context.currentTime = 1.75;
      expect(fixture.level()).toBeGreaterThan(.3);
      fixture.pause(); expect(fixture.position).toBe(1.75);
      expect(fixture.level()).toBe(0);
      fixture.pause(true); expect(fixture.position).toBe(0);
    } finally { vi.unstubAllGlobals(); }
  });
  it('reduces resolution before detail and restores one tier after sustained headroom', () => {
    const quality = new AdaptiveQuality();
    const frames = (count, time) => { for (let i = 0; i < count; i++) quality.observe(time); };
    for (let sample = 0; sample < 3; sample++) {
      frames(1, 46);
      frames(14, 33);
    }
    expect(quality.tier).toBe(0);
    frames(3, 33); expect(quality.tier).toBe(1);
    frames(3, 46);
    frames(45, 33); expect(quality.tier).toBe(2);
    frames(254, 33); expect(quality.tier).toBe(2);
    frames(1, 33); expect(quality.tier).toBe(1);
  });
});
const second = new Uint8Array(fixtureSamples().buffer);
