import workletUrl from './capture.worklet.js?url';
import { decodePcm16, encodePcm16 } from './pcm.js';
import { PlaybackQueue, PLAYBACK_RATE } from './playback-queue.js';

export class VoiceAudio {
  private playback = new AudioContext({ sampleRate: PLAYBACK_RATE });
  private input = new AudioContext({ sampleRate: 16_000 });
  private stream?: MediaStream;
  private capture?: AudioWorkletNode;
  private sources = new Set<AudioBufferSourceNode>();
  private queue = new PlaybackQueue();
  private pumpTimer?: ReturnType<typeof setTimeout>;
  private playbackLatencyMs?: number;
  private manualInterruptions = 0;
  private lastDiagnosticsAt = -Infinity;
  private closed = false;
  private epoch = 0;
  private muted = false;
  private droppedMicFrames = 0;

  constructor(private readonly onDiagnostics: () => void) {}

  // Call during the Start gesture so Chromium can enable playback.
  resume() { return Promise.all([this.playback.resume(), this.input.resume()]); }

  async startCapture(send: (pcm: Uint8Array) => Promise<void>, onEnded: () => void) {
    const input = this.input;
    await input.audioWorklet.addModule(workletUrl);
    if (this.closed) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      video: false,
    });
    if (this.closed) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    this.stream = stream;
    const track = stream.getAudioTracks()[0];
    if (!track) throw new Error('Missing microphone track');
    track.addEventListener('ended', onEnded, { once: true });
    const capture = new AudioWorkletNode(input, 'voice-capture', { channelCount: 1, channelCountMode: 'explicit' });
    this.capture = capture;
    this.mute(this.muted);
    capture.port.onmessage = ({ data }: MessageEvent<{ samples: Float32Array; epoch: number; dropped: number }>) => {
      if (data.dropped > this.droppedMicFrames) {
        this.droppedMicFrames = data.dropped;
        this.reportDiagnostics();
      }
      void (async () => {
        try {
          if (!this.closed && !this.muted && this.epoch === data.epoch) await send(encodePcm16(data.samples));
        } catch {
          if (!this.closed) onEnded();
        } finally {
          if (!this.closed) capture.port.postMessage('ready');
        }
      })();
    };
    // The processor writes silence to its output and never monitors the microphone.
    input.createMediaStreamSource(stream).connect(capture).connect(input.destination);
  }

  mute(muted: boolean) {
    this.muted = muted;
    this.stream?.getAudioTracks().forEach((track) => { track.enabled = !muted; });
    this.capture?.port.postMessage({ enabled: !muted, epoch: ++this.epoch });
  }

  play(pcm: Uint8Array) {
    if (this.closed) return;
    const accepted = this.queue.enqueue(pcm, this.playback.currentTime, performance.now());
    if (this.pumpTimer === undefined) this.pump();
    if (!accepted) this.reportDiagnostics();
  }

  prepareForResize() {
    if (this.pumpTimer === undefined) return;
    clearTimeout(this.pumpTimer);
    // Submit already buffered PCM before native sizing can delay the renderer.
    // This changes neither the audio start time nor the normal pump horizon.
    this.pump(0.35);
  }

  private pump(lookahead?: number) {
    this.pumpTimer = undefined;
    if (this.closed) return;
    let chunk = this.queue.takeReady(this.playback.currentTime, lookahead);
    while (chunk) {
      this.schedule(chunk);
      chunk = this.queue.takeReady(this.playback.currentTime, lookahead);
    }
    const delay = this.queue.nextPumpDelay(this.playback.currentTime);
    if (delay !== undefined) this.pumpTimer = setTimeout(() => this.pump(), delay);
    this.reportDiagnostics();
  }

  private schedule({ id, pcm, start, firstInTurn, receivedAt }: NonNullable<ReturnType<PlaybackQueue['takeReady']>>) {
    const buffer = this.playback.createBuffer(1, pcm.byteLength / 2, PLAYBACK_RATE);
    decodePcm16(pcm, buffer.getChannelData(0));
    const source = this.playback.createBufferSource();
    source.buffer = buffer;
    source.connect(this.playback.destination);
    this.sources.add(source);
    source.onended = () => {
      source.disconnect();
      this.sources.delete(source);
      this.queue.release(id);
      this.reportDiagnostics(this.sources.size === 0);
    };
    source.start(start);
    if (firstInTurn) {
      const timestamp = this.playback.getOutputTimestamp();
      const presentationMs = timestamp.performanceTime && timestamp.contextTime !== undefined
        ? timestamp.performanceTime + (start - timestamp.contextTime) * 1000
        : performance.now() + (start - this.playback.currentTime + this.playback.baseLatency + (this.playback.outputLatency ?? 0)) * 1000;
      this.playbackLatencyMs = Math.max(0, Math.round(presentationMs - receivedAt));
    }
  }

  finishTurn() {
    this.queue.finishTurn();
    this.reportDiagnostics(true);
  }

  private reportDiagnostics(force = false) {
    const now = performance.now();
    if (!force && now - this.lastDiagnosticsAt < 250) return;
    this.lastDiagnosticsAt = now;
    this.onDiagnostics();
  }

  diagnostics() {
    return {
      ...this.queue.snapshot(this.playback.currentTime),
      playbackLatencyMs: this.playbackLatencyMs,
      droppedMicFrames: this.droppedMicFrames,
      manualInterruptions: this.manualInterruptions,
    };
  }

  clear(manual = false) {
    if (manual) this.manualInterruptions++;
    clearTimeout(this.pumpTimer);
    this.pumpTimer = undefined;
    for (const source of this.sources) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    this.sources.clear();
    this.queue.clear();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.capture?.disconnect();
    this.capture?.port.close();
    this.clear();
    void this.input.close().catch(() => {});
    void this.playback.close().catch(() => {});
  }
}
