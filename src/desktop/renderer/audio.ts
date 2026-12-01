import workletUrl from './capture.worklet.js?url';
import { decodePcm16, encodePcm16 } from './pcm.js';

export class VoiceAudio {
  private context = new AudioContext({ sampleRate: 16_000 });
  private stream?: MediaStream;
  private capture?: AudioWorkletNode;
  private sources = new Set<AudioBufferSourceNode>();
  private endTime = 0;
  private closed = false;
  private epoch = 0;
  private muted = false;

  // Call during the Start gesture so Chromium can enable playback.
  resume() { return this.context.resume(); }

  async startCapture(send: (pcm: Uint8Array) => Promise<void>, onEnded: () => void) {
    await this.context.audioWorklet.addModule(workletUrl);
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
    const capture = new AudioWorkletNode(this.context, 'voice-capture', { channelCount: 1, channelCountMode: 'explicit' });
    this.capture = capture;
    this.mute(this.muted);
    capture.port.onmessage = ({ data }: MessageEvent<{ samples: Float32Array; epoch: number }>) => {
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
    this.context.createMediaStreamSource(stream).connect(capture).connect(this.context.destination);
  }

  mute(muted: boolean) {
    this.muted = muted;
    this.stream?.getAudioTracks().forEach((track) => { track.enabled = !muted; });
    this.capture?.port.postMessage({ enabled: !muted, epoch: ++this.epoch });
  }

  play(pcm: Uint8Array) {
    if (this.closed) return;
    const now = this.context.currentTime;
    const duration = pcm.byteLength / 2 / 24_000;
    // Catch up if buffering grows beyond three seconds.
    if (Math.max(this.endTime, now) + duration > now + 3) this.clear();
    const buffer = this.context.createBuffer(1, pcm.byteLength / 2, 24_000);
    decodePcm16(pcm, buffer.getChannelData(0));
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);
    this.sources.add(source);
    source.onended = () => {
      source.disconnect();
      this.sources.delete(source);
    };
    const start = Math.max(this.endTime, now + 0.015);
    source.start(start);
    this.endTime = start + duration;
  }

  clear() {
    for (const source of this.sources) {
      source.stop();
      source.disconnect();
    }
    this.sources.clear();
    this.endTime = 0;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.capture?.disconnect();
    this.capture?.port.close();
    this.clear();
    void this.context.close().catch(() => {});
  }
}
