import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { ACTIVE_PERIOD, FramePacer, IDLE_PERIOD } from './pacing.js';

const captureSource = readFileSync(new URL('../../src/desktop/renderer/capture.worklet.js', import.meta.url), 'utf8');

function captureFixture() {
  const packets = [];
  // Mute and Stop loss reports are covered in src/test/microphone-accounting.test.ts.
  const port = { postMessage: message => { if (message.samples) packets.push({ ...message }); } };
  let Processor;
  runInNewContext(captureSource, {
    AudioWorkletProcessor: class { port = port; },
    registerProcessor: (_name, implementation) => { Processor = implementation; },
  });
  const worklet = new Processor();
  const quantum = [[new Float32Array(128)]];
  const frame = () => {
    for (let i = 0; i < 5; i++) worklet.process(quantum);
  };
  return { packets, frame, acknowledge: () => port.onmessage({ data: 'ready' }) };
}

describe('Strike 1 timing', () => {
  it.each([[ACTIVE_PERIOD, 30], [IDLE_PERIOD, 10]])('gates early display ticks for a %s ms target', (period, rate) => {
    const pacer = new FramePacer();
    const drawn = Array.from({length: 600}, (_, i) => i * 1000 / 60)
      .filter(timestamp => pacer.accept(timestamp, period));
    expect(drawn).toHaveLength(rate * 10);
    expect(drawn[1] - drawn[0]).toBeCloseTo(period);
  });

  it('skips missed slots without drawing a catch-up burst', () => {
    const pacer = new FramePacer();
    expect(pacer.accept(0, ACTIVE_PERIOD)).toBe(true);
    expect(pacer.accept(225, ACTIVE_PERIOD)).toBe(true);
    expect(pacer.accept(242, ACTIVE_PERIOD)).toBe(false);
    expect(pacer.accept(259, ACTIVE_PERIOD)).toBe(true);
    pacer.reset();
    expect(pacer.accept(260, IDLE_PERIOD)).toBe(true);
  });

  it.each([5, 6, 11, 46, 52])('accounts for %i capture frames while an acknowledgement is withheld', count => {
    const capture = captureFixture();
    capture.frame();
    expect(capture.packets.map(packet => packet.dropped)).toEqual([0]);
    for (let i = 0; i < count; i++) capture.frame();
    expect(capture.packets).toHaveLength(1);
    // Account for every frame, including overflow of exactly 5 and 46.
    const buffered = Math.min(6, count);
    const lost = count - buffered;
    for (let i = 0; i < buffered; i++) {
      capture.acknowledge();
      expect(capture.packets).toHaveLength(i + 2);
      expect(capture.packets.at(-1).dropped).toBe(lost);
    }
    expect(capture.packets.length - 1 + lost).toBe(count);
    capture.acknowledge();
    capture.frame();
    expect(capture.packets).toHaveLength(buffered + 2);
    expect(capture.packets.at(-1).dropped).toBe(lost);
  });
});
