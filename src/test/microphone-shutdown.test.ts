import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceAudio } from '../desktop/renderer/audio.js';

// P2 — an acknowledgement still in flight at Stop must be reconciled before the
// final diagnostics are published, or the published totals must say they are incomplete.

type Port = { postMessage: ReturnType<typeof vi.fn>; onmessage: ((event: { data: unknown }) => void) | null; close: ReturnType<typeof vi.fn> };
let node: { port: Port; disconnect: ReturnType<typeof vi.fn> };

class Context {
  audioWorklet = { addModule: async () => {} };
  destination = {};
  currentTime = 0;
  resume = async () => {};
  close = vi.fn(async () => {});
  createMediaStreamSource() { return { connect: () => ({ connect() {} }) }; }
}
class WorkletNode {
  port: Port = { postMessage: vi.fn(), onmessage: null, close: vi.fn() };
  disconnect = vi.fn();
  constructor() { node = this; }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('AudioContext', Context);
  vi.stubGlobal('AudioWorkletNode', WorkletNode);
  const track = { enabled: true, readyState: 'live', stop() {}, addEventListener() {} };
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }) } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function heldSend() {
  const published: ReturnType<VoiceAudio['diagnostics']>[] = [];
  const audio: VoiceAudio = new VoiceAudio(() => published.push(audio.diagnostics()));
  const acknowledgements: { resolve: (accepted: boolean) => void; reject: (error: Error) => void }[] = [];
  const onEnded = vi.fn();
  await audio.startCapture(() => new Promise<boolean>((resolve, reject) => { acknowledgements.push({ resolve, reject }); }), onEnded);
  const post = (data: unknown) => node.port.onmessage!({ data });
  // One frame reaches main and its acknowledgement is held open.
  post({ seq: 0, epoch: 1, dropped: 0, samples: new Float32Array(640) });
  expect(acknowledgements).toHaveLength(1);
  let closed = false;
  const closing = audio.close().then(() => { closed = true; });
  // The worklet answers Stop with its final totals: 12 produced, 5 overflowed, 6 flushed.
  post({ report: true, epoch: 2, produced: 12, dropped: 5, flushed: 6, final: true });
  await vi.advanceTimersByTimeAsync(100);
  return { audio, published, acknowledgements, closing, isClosed: () => closed, onEnded };
}

describe('Microphone accounting at Stop', () => {
  it('waits for a delayed acceptance and publishes it in the final totals', async () => {
    const { audio, published, acknowledgements, closing, isClosed } = await heldSend();
    expect(isClosed()).toBe(false);
    acknowledgements[0].resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    await closing;
    expect(published.at(-1)).toMatchObject({
      capturedMicFrames: 12, droppedMicFrames: 5, flushedMicFrames: 6, sentMicFrames: 1, rejectedMicFrames: 0, pendingMicFrames: 0,
    });
    expect(audio.microphone()).toMatchObject({ outstanding: 0, balanced: true });
  });

  it('waits for a delayed rejection and publishes it in the final totals', async () => {
    const { published, acknowledgements, closing, onEnded } = await heldSend();
    acknowledgements[0].reject(new Error('Session closed'));
    await vi.advanceTimersByTimeAsync(0);
    await closing;
    expect(published.at(-1)).toMatchObject({ sentMicFrames: 0, rejectedMicFrames: 1, pendingMicFrames: 0 });
    expect(onEnded).not.toHaveBeenCalled();
  });

  it('bounds the wait and marks the published totals incomplete when no acknowledgement arrives', async () => {
    const { audio, published, acknowledgements, closing, isClosed } = await heldSend();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(isClosed()).toBe(true);
    await closing;
    const final = published.at(-1);
    expect(final).toMatchObject({ sentMicFrames: 0, rejectedMicFrames: 0, pendingMicFrames: 1 });
    expect(audio.microphone().balanced).toBe(false);
    // A late acknowledgement settles the counters but publishes nothing further,
    // so it cannot surface after the panel moved on to a new run.
    const count = published.length;
    acknowledgements[0].resolve(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(published).toHaveLength(count);
    expect(audio.microphone()).toMatchObject({ sent: 1, outstanding: 0 });
  });

  it('publishes promptly when nothing is outstanding at Stop', async () => {
    const published: ReturnType<VoiceAudio['diagnostics']>[] = [];
    const audio: VoiceAudio = new VoiceAudio(() => published.push(audio.diagnostics()));
    await audio.startCapture(async () => true, () => {});
    node.port.onmessage!({ data: { seq: 0, epoch: 1, dropped: 0, samples: new Float32Array(640) } });
    await vi.advanceTimersByTimeAsync(0);
    let closed = false;
    const closing = audio.close().then(() => { closed = true; });
    node.port.onmessage!({ data: { report: true, epoch: 2, produced: 1, dropped: 0, flushed: 0, final: true } });
    await vi.advanceTimersByTimeAsync(0);
    expect(closed).toBe(true);
    await closing;
    expect(published.at(-1)).toMatchObject({ sentMicFrames: 1, pendingMicFrames: 0 });
    expect(audio.microphone().balanced).toBe(true);
  });
});
