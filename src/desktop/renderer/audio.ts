import workletUrl from './capture.worklet.js?url';
import { MicAccounting, type WorkletFrame, type WorkletReport } from './mic-accounting.js';
import { decodePcm16, encodePcm16 } from './pcm.js';
import { PlaybackQueue, PLAYBACK_RATE } from './playback-queue.js';

const RESIZE_LOOKAHEAD_SECONDS = 0.65;
const RESIZE_SETTLING_SECONDS = 0.75;
const FINAL_REPORT_MS = 250;
// After the final report, how long Stop waits for main to answer frames already sent.
const FINAL_ACK_MS = 750;

function signalLevel(samples: Float32Array, start = 0, count = samples.length) {
  let squares = 0;
  let measured = 0;
  for (let index = start; index < Math.min(start + count, samples.length); index += 4) {
    squares += samples[index] ** 2;
    measured++;
  }
  return measured ? Math.min(1, Math.sqrt(squares / measured) * 4) : 0;
}

export class VoiceAudio {
  private playback = new AudioContext({ sampleRate: PLAYBACK_RATE });
  private input = new AudioContext({ sampleRate: 16_000 });
  private stream?: MediaStream;
  private capture?: AudioWorkletNode;
  private sources = new Map<AudioBufferSourceNode, number>();
  private inputLevel = 0;
  private lastInputFrame = -Infinity;
  private queue = new PlaybackQueue();
  private pumpTimer?: ReturnType<typeof setTimeout>;
  private resizeProtectionUntil = -Infinity;
  private playbackLatencyMs?: number;
  private manualInterruptions = 0;
  private lastDiagnosticsAt = -Infinity;
  private closed = false;
  private epoch = 0;
  private muted = false;
  private mic = new MicAccounting();
  private finalReport?: () => void;
  private acknowledged?: () => void;

  constructor(private readonly onDiagnostics: () => void) {}

  // Call during the Start gesture so Chromium can enable playback.
  resume() { return Promise.all([this.playback.resume(), this.input.resume()]); }

  async startCapture(send: (pcm: Uint8Array) => Promise<unknown>, onEnded: () => void, deviceId?: string) {
    const input = this.input;
    await input.audioWorklet.addModule(workletUrl);
    if (this.closed) return;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true,
        deviceId: deviceId ? { exact: deviceId } : undefined },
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
    capture.port.onmessage = ({ data }: MessageEvent<(WorkletFrame & { samples: Float32Array }) | WorkletReport>) => {
      if ('report' in data) {
        // Mute and Stop reports carry losses that no later frame will report.
        const before = this.mic.snapshot();
        this.mic.report(data);
        const after = this.mic.snapshot();
        if (after.overflow !== before.overflow || after.flushed !== before.flushed) this.reportDiagnostics(true);
        if (data.final) this.finalReport?.();
        return;
      }
      const overflow = this.mic.snapshot().overflow;
      this.mic.frame(data);
      if (this.mic.snapshot().overflow > overflow) this.reportDiagnostics();
      void (async () => {
        try {
          if (!this.closed && !this.muted && this.epoch === data.epoch) {
            this.inputLevel = signalLevel(data.samples);
            this.lastInputFrame = performance.now();
            // Main answers true only when the frame reached the provider.
            this.mic.sent(await send(encodePcm16(data.samples)) === true);
          } else {
            this.mic.suppressed();
          }
        } catch {
          this.mic.sent(false);
          if (!this.closed) onEnded();
        } finally {
          if (!this.closed) capture.port.postMessage('ready');
          this.acknowledged?.();
        }
      })();
    };
    // The processor writes silence to its output and never monitors the microphone.
    input.createMediaStreamSource(stream).connect(capture).connect(input.destination);
  }

  mute(muted: boolean) {
    this.muted = muted;
    this.inputLevel = 0;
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
    this.resizeProtectionUntil = this.playback.currentTime + RESIZE_SETTLING_SECONDS;
    if (this.pumpTimer === undefined) return;
    clearTimeout(this.pumpTimer);
    // Prime already received PCM and keep the wider horizon across timer
    // callbacks while the native resize and renderer are settling.
    this.pump();
  }

  private pump() {
    this.pumpTimer = undefined;
    if (this.closed) return;
    const lookahead = this.playback.currentTime < this.resizeProtectionUntil ? RESIZE_LOOKAHEAD_SECONDS : undefined;
    let chunk = this.queue.takeReady(this.playback.currentTime, lookahead);
    while (chunk) {
      this.schedule(chunk);
      chunk = this.queue.takeReady(this.playback.currentTime, lookahead);
    }
    const delay = this.queue.nextPumpDelay(this.playback.currentTime, lookahead);
    if (delay !== undefined) this.pumpTimer = setTimeout(() => this.pump(), delay);
    this.reportDiagnostics();
  }

  private schedule({ id, pcm, start, firstInTurn, receivedAt }: NonNullable<ReturnType<PlaybackQueue['takeReady']>>) {
    const buffer = this.playback.createBuffer(1, pcm.byteLength / 2, PLAYBACK_RATE);
    decodePcm16(pcm, buffer.getChannelData(0));
    const source = this.playback.createBufferSource();
    source.buffer = buffer;
    source.connect(this.playback.destination);
    this.sources.set(source, start);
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

  visualFrame(measureLevel: boolean) {
    const now = this.playback.currentTime;
    for (const [source, start] of this.sources) {
      const buffer = source.buffer!;
      if (now >= start && now < start + buffer.duration) {
        return {
          speaking: this.playback.state === 'running',
          level: measureLevel ? signalLevel(buffer.getChannelData(0), Math.floor((now - start) * buffer.sampleRate), 320) : 0,
        };
      }
    }
    const recentInput = !this.muted && performance.now() - this.lastInputFrame < 120;
    return { speaking: false, level: measureLevel && recentInput ? this.inputLevel : 0 };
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
      ...this.micDiagnostics(),
      manualInterruptions: this.manualInterruptions,
    };
  }

  private micDiagnostics() {
    const mic = this.mic.snapshot();
    return { droppedMicFrames: mic.overflow, capturedMicFrames: mic.captured, sentMicFrames: mic.sent,
      rejectedMicFrames: mic.rejected, suppressedMicFrames: mic.suppressed, flushedMicFrames: mic.flushed,
      pendingMicFrames: mic.outstanding };
  }

  /** Sequence totals for the microphone, including losses reported on mute and Stop. */
  microphone() {
    return { ...this.mic.snapshot(), balanced: this.mic.balanced() };
  }

  clear(manual = false) {
    if (manual) this.manualInterruptions++;
    clearTimeout(this.pumpTimer);
    this.pumpTimer = undefined;
    this.resizeProtectionUntil = -Infinity;
    for (const source of this.sources.keys()) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    this.sources.clear();
    this.queue.clear();
  }

  /**
   * Stops capture and playback. Publishes final diagnostics once the worklet's
   * final loss report has arrived and main has answered every frame already sent,
   * each within a short bound. Frames still unanswered then stay visible as
   * pendingMicFrames: those totals are incomplete. Later answers publish nothing.
   */
  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.closed = true;
    const capture = this.capture;
    // Ask for final totals before tearing down. Losses queued at Stop would
    // otherwise stay invisible because no later frame can carry them.
    const reported = new Promise<void>((resolve) => {
      if (!capture) return resolve();
      const timer = setTimeout(resolve, FINAL_REPORT_MS);
      this.finalReport = () => { clearTimeout(timer); resolve(); };
      capture.port.postMessage({ enabled: false, epoch: ++this.epoch, final: true });
    });
    this.stream?.getTracks().forEach((track) => track.stop());
    this.clear();
    void this.playback.close().catch(() => {});
    return reported.then(() => {
      this.finalReport = undefined;
      capture?.disconnect();
      capture?.port.close();
      void this.input.close().catch(() => {});
      return this.settled();
    }).then(() => this.onDiagnostics());
  }

  private settled() {
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.acknowledged = undefined;
        resolve();
      };
      const timer = setTimeout(done, FINAL_ACK_MS);
      this.acknowledged = () => { if (this.mic.snapshot().outstanding === 0) done(); };
      this.acknowledged();
    });
  }
}
