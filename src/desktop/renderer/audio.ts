import workletUrl from './capture.worklet.js?url';
import { decodePcm16, encodePcm16 } from './pcm.js';
import { PlaybackTimeline } from './playback-timeline.js';

export class VoiceAudio {
  private playback = new AudioContext({ sampleRate: 24_000 });
  private input = new AudioContext({ sampleRate: 16_000 });
  private stream?: MediaStream;
  private capture?: AudioWorkletNode;
  private sources = new Set<AudioBufferSourceNode>();
  private timeline = new PlaybackTimeline();
  private closed = false;
  private epoch = 0;
  private muted = false;
  private droppedMicFrames = 0;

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
      this.droppedMicFrames = Math.max(this.droppedMicFrames, data.dropped);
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
    const start = this.timeline.schedule(this.playback.currentTime, pcm.byteLength / 2 / 24_000);
    if (start === undefined) return;
    const buffer = this.playback.createBuffer(1, pcm.byteLength / 2, 24_000);
    decodePcm16(pcm, buffer.getChannelData(0));
    const source = this.playback.createBufferSource();
    source.buffer = buffer;
    source.connect(this.playback.destination);
    this.sources.add(source);
    source.onended = () => {
      source.disconnect();
      this.sources.delete(source);
    };
    source.start(start);
  }

  finishTurn() { this.timeline.finishTurn(); }

  diagnostics() {
    return { ...this.timeline.snapshot(), droppedMicFrames: this.droppedMicFrames };
  }

  clear() {
    for (const source of this.sources) {
      source.stop();
      source.disconnect();
    }
    this.sources.clear();
    this.timeline.clear();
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
