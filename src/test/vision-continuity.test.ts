import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';

function microphone() {
  const output: { samples: Float32Array; dropped: number; epoch: number }[] = [];
  const port = {
    // Mute and Stop reports are covered in microphone-accounting.test.ts. Keep audio frames here.
    postMessage: (frame: typeof output[number]) => { if (frame.samples) output.push(structuredClone(frame)); },
    onmessage: (_: { data: unknown }) => {},
  };
  let processor!: { process(input: Float32Array[][]): void };
  runInNewContext(readFileSync('src/desktop/renderer/capture.worklet.js', 'utf8'), {
    AudioWorkletProcessor: class { port = port; },
    registerProcessor: (_: string, Worklet: new () => typeof processor) => { processor = new Worklet(); },
  });
  const post = (data: unknown) => port.onmessage({ data });
  const frame = (n: number) => processor.process([[new Float32Array(640).fill(n)]]);
  return { output, post, frame };
}

it.each([0, 37, 109, 120, 156])('preserves ordered PCM over a %i ms main stall at 40 alignments', stall => {
  for (let phase = 0; phase < 40; phase++) {
    const { output, frame, post } = microphone();
    let ack = 0;
    const drain = () => { while (ack < output.length) { ack++; post('ready'); } };
    for (let i = 0; i < 25; i++) {
      const blocked = i * 40 >= 200 + phase && i * 40 < 200 + phase + stall;
      if (!blocked) drain();
      frame(i);
      if (!blocked) drain();
    }
    drain();
    expect(output.map(f => f.samples[0])).toEqual(Array.from({ length: 25 }, (_, i) => i));
    expect(output.at(-1)?.dropped).toBe(0);
  }
});

it('bounds backpressure, reports overflow and flushes queued speech on mute', () => {
  const { output, frame, post } = microphone();
  for (let i = 0; i < 30; i++) frame(i);
  expect(output).toHaveLength(1);
  post({ enabled: false, epoch: 1 });
  post('ready');
  frame(41);
  post({ enabled: true, epoch: 2 });
  frame(42);
  expect(output).toHaveLength(2);
  expect(output[1].samples[0]).toBe(42);
  expect(output[1].epoch).toBe(2);
  expect(output[1].dropped).toBe(23);
});

it('does not include personal window titles in smoke failure output', () => {
  expect(readFileSync('scripts/desktop-smoke.cjs', 'utf8')).not.toContain('offered.join(');
});

it('never hands captured JPEGs to Blink image resources, which park encoded bytes in a temp file', () => {
  // Chromium writes unused <img> encoded data to a per-renderer temporary file
  // (ParkableImage disk parking). Captures are decoded straight into canvases.
  const card = readFileSync('src/desktop/renderer/screen-context.tsx', 'utf8');
  expect(card).not.toMatch(/<img\b/);
  expect(card).toContain('createImageBitmap');
  expect(readFileSync('src/desktop/main.cts', 'utf8')).not.toContain('img-src');
});
