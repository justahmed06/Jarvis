import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { MicAccounting, type WorkletMessage, type WorkletReport } from '../desktop/renderer/mic-accounting.js';

type Message = WorkletMessage & { samples?: Float32Array };

function worklet() {
  const messages: Message[] = [];
  const port = {
    postMessage: (message: Message) => messages.push(structuredClone(message)),
    onmessage: (_: { data: unknown }) => {},
  };
  let processor!: { process(input: Float32Array[][]): boolean };
  runInNewContext(readFileSync('src/desktop/renderer/capture.worklet.js', 'utf8'), {
    AudioWorkletProcessor: class { port = port; },
    registerProcessor: (_: string, Worklet: new () => typeof processor) => { processor = new Worklet(); },
  });
  const frames = () => messages.filter(message => message.samples);
  const reports = () => messages.filter(message => message.report) as WorkletReport[];
  return {
    messages, frames, reports,
    post: (data: unknown) => port.onmessage({ data }),
    frame: (n = 0) => processor.process([[new Float32Array(640).fill(n)]]),
  };
}

describe('Worklet loss reporting', () => {
  it('reports overflow and flushed speech on mute without needing another audio frame', () => {
    const capture = worklet();
    for (let i = 0; i < 30; i++) capture.frame(i);
    expect(capture.frames()).toHaveLength(1);
    expect(capture.reports()).toHaveLength(0);
    capture.post({ enabled: false, epoch: 1 });
    expect(capture.reports()).toEqual([{ report: true, epoch: 1, produced: 30, dropped: 23, flushed: 6 }]);
    // Muted input produces nothing further and the report needs no acknowledgement.
    capture.frame(31);
    expect(capture.frames()).toHaveLength(1);
  });

  it('answers a terminal Stop with final totals while an acknowledgement is still outstanding', () => {
    const capture = worklet();
    for (let i = 0; i < 9; i++) capture.frame(i);
    capture.post({ enabled: false, epoch: 7, final: true });
    expect(capture.reports().at(-1)).toEqual({ report: true, epoch: 7, produced: 9, dropped: 2, flushed: 6, final: true });
  });

  it('numbers frames so each delivered gap equals the overflow it reports', () => {
    const capture = worklet();
    for (let i = 0; i < 10; i++) capture.frame(i);
    for (let i = 0; i < 7; i++) capture.post('ready');
    capture.frame(10);
    const frames = capture.frames();
    expect(frames.map(frame => frame.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 10]);
    expect(frames.map(frame => frame.samples![0])).toEqual([0, 1, 2, 3, 4, 5, 6, 10]);
    expect(frames.at(-1)!.dropped).toBe(3);
  });

  it('conserves every captured frame across stalls, mute and Stop', () => {
    let seed = 7;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const capture = worklet();
    let acknowledged = 0;
    let epoch = 0;
    for (let step = 0; step < 2000; step++) {
      const roll = random();
      if (roll < 0.01) capture.post({ enabled: false, epoch: ++epoch });
      else if (roll < 0.03) capture.post({ enabled: true, epoch: ++epoch });
      else if (roll < 0.5 && acknowledged < capture.frames().length) { acknowledged++; capture.post('ready'); }
      else capture.frame(step);
    }
    capture.post({ enabled: false, epoch: ++epoch, final: true });
    const final = capture.reports().at(-1)!;
    expect(final.final).toBe(true);
    expect(final.produced).toBeGreaterThan(500);
    expect(final.produced).toBe(capture.frames().length + final.dropped + final.flushed);
    expect(new Set(capture.frames().map(frame => frame.seq)).size).toBe(capture.frames().length);
  });
});

describe('Renderer microphone accounting', () => {
  it('separates worklet overflow, worklet flushes, renderer suppression and main rejection', () => {
    const mic = new MicAccounting();
    mic.frame({ seq: 0, epoch: 1, dropped: 0 });
    mic.sent(true);
    mic.frame({ seq: 4, epoch: 1, dropped: 3 });
    mic.sent(false);
    mic.frame({ seq: 5, epoch: 1, dropped: 3 });
    mic.suppressed();
    mic.report({ report: true, epoch: 2, produced: 9, dropped: 3, flushed: 3 });
    expect(mic.snapshot()).toEqual({
      captured: 9, delivered: 3, sent: 1, rejected: 1, suppressed: 1, overflow: 3, flushed: 3, gaps: 3, outstanding: 0,
    });
    expect(mic.balanced()).toBe(true);
  });

  it('records a loss reported only after mute or Stop', () => {
    const mic = new MicAccounting();
    mic.frame({ seq: 0, epoch: 1, dropped: 0 });
    mic.sent(true);
    expect(mic.snapshot().overflow).toBe(0);
    mic.report({ report: true, epoch: 2, produced: 30, dropped: 23, flushed: 6, final: true });
    expect(mic.snapshot()).toMatchObject({ captured: 30, overflow: 23, flushed: 6, sent: 1 });
    expect(mic.balanced()).toBe(true);
  });

  it('never moves totals backwards on an out-of-date report', () => {
    const mic = new MicAccounting();
    mic.report({ report: true, epoch: 3, produced: 12, dropped: 4, flushed: 2 });
    mic.report({ report: true, epoch: 2, produced: 10, dropped: 3, flushed: 1 });
    expect(mic.snapshot()).toMatchObject({ captured: 12, overflow: 4, flushed: 2 });
  });
});
