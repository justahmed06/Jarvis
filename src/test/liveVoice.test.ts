import { afterEach, describe, expect, it, vi } from 'vitest';
import { VoiceActivityType, type LiveCallbacks, type LiveServerMessage } from '@google/genai';
import { CAPTURE_BYTES, LiveVoiceSession, SESSION_LIMIT_MS } from '../desktop/live-session.cjs';
import type { VoiceEvent } from '../desktop/session-status.cjs';
import { decodePcm16, encodePcm16 } from '../desktop/renderer/pcm.js';

function fixture(captions = true) {
  const events: VoiceEvent[] = [];
  const transport = { sendRealtimeInput: vi.fn(), close: vi.fn() };
  const callbacks: LiveCallbacks[] = [];
  const settings = vi.fn();
  const session = new LiveVoiceSession({
    key: 'unit-fixture', model: 'gemini-3.8-live', voice: 'Kore', captions, personality: 'Speak in a composed style.',
  }, (event) => events.push(event),
    async (_key, params) => {
      callbacks.push(params.callbacks);
      settings(params.config);
      return transport;
    });
  const receive = (message: LiveServerMessage['serverContent'], connection = callbacks.at(-1)) =>
    connection?.onmessage({ serverContent: message } as LiveServerMessage);
  function acknowledge() {
    callbacks.at(-1)?.onmessage({ setupComplete: {} } as LiveServerMessage);
  }
  return { session, events, transport, callbacks, receive, acknowledge, settings };
}

const audio = { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAA=' } }] } };
afterEach(() => vi.useRealTimers());

describe('Gemini Live voice session', () => {
  it('uses saved voice settings on the next session without changing active transcription', async () => {
    const { session, acknowledge, receive, events, settings, callbacks } = fixture();
    const options = { voice: 'Aoede', captions: false, personality: 'Speak concisely.' };
    session.start(options);
    await Promise.resolve();
    acknowledge();
    options.captions = true;
    options.voice = 'Orus';
    session.start(options);
    receive({ outputTranscription: { text: 'Ignored until the next session.' } });
    expect(callbacks).toHaveLength(1);
    expect(events.some(event => event.type === 'caption')).toBe(false);
    expect(session.snapshot().voice).toBe('Aoede');
    session.stop();
    session.start(options);
    await Promise.resolve();
    acknowledge();
    receive({ outputTranscription: { text: 'Visible next session.' } });
    expect(events).toContainEqual({ type: 'caption', id: 2, text: 'Visible next session.' });
    expect(settings).toHaveBeenLastCalledWith(expect.objectContaining({
      outputAudioTranscription: {}, systemInstruction: 'Speak concisely.',
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Orus' } } },
    }));
    session.stop();
  });
  it('gates input on setup and mute, keeps one connection across turns and closes on stop', async () => {
    const { session, transport, callbacks, acknowledge, receive, settings } = fixture();
    const pcm = new Uint8Array(CAPTURE_BYTES);
    session.start();
    session.start();
    const { id } = session.snapshot();
    session.sendAudio(id, pcm);
    expect(transport.sendRealtimeInput).not.toHaveBeenCalled();
    acknowledge();
    await Promise.resolve();
    expect(session.canCapture()).toBe(true);
    expect(settings).toHaveBeenCalledWith(expect.objectContaining({
      systemInstruction: 'Speak in a composed style.',
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } },
    }));
    session.sendAudio(id, new Uint8Array(2));
    session.sendAudio(id, pcm);
    expect(transport.sendRealtimeInput).toHaveBeenCalledTimes(1);
    expect(transport.sendRealtimeInput).toHaveBeenCalledWith({ audio: { data: Buffer.from(pcm).toString('base64'), mimeType: 'audio/pcm;rate=16000' } });
    session.mute(id, true);
    session.sendAudio(id, pcm);
    expect(session.canCapture()).toBe(false);
    expect(transport.sendRealtimeInput).toHaveBeenLastCalledWith({ audioStreamEnd: true });
    expect(transport.sendRealtimeInput).toHaveBeenCalledTimes(2);
    session.mute(id, false);
    receive({ turnComplete: true });
    receive({ turnComplete: true });
    expect(session.snapshot().turns).toBe(2);
    expect(callbacks).toHaveLength(1);
    session.stop();
    expect(session.canCapture()).toBe(false);
    expect(transport.close).toHaveBeenCalledOnce();
  });

  it('flushes playback on interruption and discards tail audio until the next turn', async () => {
    const { session, acknowledge, receive, events } = fixture();
    session.start();
    await Promise.resolve();
    acknowledge();
    receive(audio);
    receive({ ...audio, interrupted: true });
    receive(audio);
    receive({ turnComplete: true });
    receive(audio);
    session.interrupt(session.snapshot().id);
    receive(audio);
    receive({ turnComplete: true });
    receive(audio);
    const media = events.filter((event) => event.type !== 'status' && event.type !== 'processing');
    expect(media.map((event) => event.type === 'clear' ? event.reason : event.type)).toEqual([
      'audio', 'barge-in', 'turn-ended', 'audio', 'manual', 'turn-ended', 'audio',
    ]);
    expect(session.snapshot().interruptions).toBe(1);
    session.stop();
  });

  it.each([VoiceActivityType.ACTIVITY_START, VoiceActivityType.ACTIVITY_END])(
    'discards a pending reply after %s before its first audio, including audio in the completion message',
    async (voiceActivityType) => {
      const { session, callbacks, acknowledge, receive, events } = fixture();
      session.start();
      await Promise.resolve();
      acknowledge();
      try {
        callbacks[0].onmessage({ voiceActivity: { voiceActivityType } } as LiveServerMessage);
        session.interrupt(session.snapshot().id);
        receive(audio);
        receive({ ...audio, turnComplete: true });
        receive(audio);
        const media = events.filter((event) => event.type !== 'status' && event.type !== 'processing');
        expect(media.map((event) => event.type === 'clear' ? event.reason : event.type)).toEqual(['manual', 'turn-ended', 'audio']);
      } finally {
        session.stop();
      }
    },
  );

  it('does not discard a fresh reply when Interrupt only clears queued playback from a completed turn', async () => {
    const { session, acknowledge, receive, events } = fixture();
    session.start();
    await Promise.resolve();
    acknowledge();
    try {
      receive({ ...audio, turnComplete: true });
      session.interrupt(session.snapshot().id);
      receive({ ...audio, turnComplete: true });
      const media = events.filter((event) => event.type !== 'status' && event.type !== 'processing');
      expect(media.map((event) => event.type === 'clear' ? event.reason : event.type)).toEqual([
        'audio', 'turn-ended', 'manual', 'audio', 'turn-ended',
      ]);
    } finally {
      session.stop();
    }
  });

  it('streams bounded output captions and drops fragments from interrupted and obsolete turns', async () => {
    const { session, settings, events, receive, callbacks, acknowledge } = fixture();
    session.start();
    await Promise.resolve();
    acknowledge();
    const id = session.snapshot().id;
    try {
      expect(settings).toHaveBeenCalledWith(expect.objectContaining({ outputAudioTranscription: {} }));
      const caption = (text: string) => ({ outputTranscription: { text } });
      receive(caption('Hello'));
      receive({ ...audio, ...caption(' there') });
      session.interrupt(id);
      receive({ ...caption(' ignored'), turnComplete: true });
      receive({ ...caption('x'.repeat(4050)), turnComplete: true });
      receive({ ...caption('New reply'), turnComplete: true });
      expect(events.filter(event => event.type === 'caption')).toEqual([
        { type: 'caption', id, text: 'Hello' }, { type: 'caption', id, text: ' there' },
        { type: 'caption', id, text: 'x'.repeat(4000) }, { type: 'caption', id, text: 'New reply' },
      ]);
      session.stop();
      receive(caption('stale'), callbacks[0]);
      expect(events.filter(event => event.type === 'caption')).toHaveLength(4);
    } finally {
      session.stop();
    }
  });

  it('keeps audio available when output captions are disabled', async () => {
    const { session, settings, events, receive, acknowledge } = fixture(false);
    session.start();
    await Promise.resolve();
    acknowledge();
    try {
      expect(settings.mock.calls[0][0].outputAudioTranscription).toBeUndefined();
      receive({ ...audio, outputTranscription: { text: 'ignored' } });
      expect(events.some(event => event.type === 'audio')).toBe(true);
      expect(events.some(event => event.type === 'caption')).toBe(false);
    } finally {
      session.stop();
    }
  });

  it('closes a connection that finishes opening after Stop and ignores its events', async () => {
    const { session, transport, callbacks, receive, events } = fixture();
    session.start();
    session.stop();
    await Promise.resolve();
    expect(transport.close).toHaveBeenCalledOnce();
    session.start();
    receive(audio, callbacks[0]);
    expect(events.some((event) => event.type === 'audio')).toBe(false);
    session.stop();
    await Promise.resolve();
  });

  it('times out unacknowledged setup and ends an acknowledged session at the test limit', async () => {
    vi.useFakeTimers();
    const { session, transport, acknowledge } = fixture();
    session.start();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(session.snapshot()).toMatchObject({ provider: 'error', muted: true });
    expect(transport.close).toHaveBeenCalledOnce();
    session.start();
    acknowledge();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(session.canCapture()).toBe(true);
    await vi.advanceTimersByTimeAsync(SESSION_LIMIT_MS - 60_000);
    expect(session.snapshot()).toMatchObject({ provider: 'disconnected', muted: true });
    expect(transport.close).toHaveBeenCalledTimes(2);
  });

  it('closes on provider GoAway and disconnect, then reconnects only on explicit Start', async () => {
    vi.useFakeTimers();
    const { session, transport, callbacks, acknowledge, receive, events } = fixture();
    session.start();
    acknowledge();
    await vi.advanceTimersByTimeAsync(0);
    const firstId = session.snapshot().id;
    const first = callbacks[0];
    first.onmessage({ goAway: { timeLeft: '30s' } } as LiveServerMessage);
    expect(session.canCapture()).toBe(false);
    expect(transport.close).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(SESSION_LIMIT_MS);
    expect(callbacks).toHaveLength(1);

    session.start();
    acknowledge();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.snapshot().id).toBeGreaterThan(firstId);
    session.sendAudio(firstId, new Uint8Array(CAPTURE_BYTES));
    receive(audio, first);
    first.onclose?.({ code: 1006, reason: '' } as CloseEvent);
    expect(session.canCapture()).toBe(true);
    expect(events.some((event) => event.type === 'audio')).toBe(false);
    expect(transport.sendRealtimeInput).not.toHaveBeenCalled();
    callbacks[1].onclose?.({ code: 1006, reason: '' } as CloseEvent);
    expect(session.snapshot()).toMatchObject({ provider: 'error', muted: true });
    expect(transport.close).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(SESSION_LIMIT_MS);
    expect(callbacks).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});

it('encodes bounded signed PCM in little-endian order and decodes samples from an offset', () => {
  const packet = encodePcm16(Float32Array.of(-2, -0.5, 0, 0.5, 2));
  expect([...packet]).toEqual([0, 128, 0, 192, 0, 0, 255, 63, 255, 127]);
  const output = new Float32Array(3);
  decodePcm16(packet.subarray(2, 8), output);
  expect([...output]).toEqual([-0.5, 0, 16383 / 32768]);
});
