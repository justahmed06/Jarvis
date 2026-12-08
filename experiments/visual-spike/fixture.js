// Repeatable, locally generated PCM. Renderers see only the measured envelope.
export const rate = 24000;
export const duration = 6;
export function fixtureSamples() {
  const samples = new Float32Array(rate * duration);
  let seed = 19;
  let phase = 0;
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate;
    const beat = Math.floor(t * 4);
    const phaseInBeat = (t * 4) % 1;
    let shape = Math.sin(Math.PI * Math.min(1, phaseInBeat / .86)) ** 2;
    if (t < .5 || (t > 1 && t < 1.5) || t >= 5 || beat % 7 === 3) shape = 0;
    if (t >= 1.5 && t < 2.25) shape = Math.min(1, (t - 1.5) * 50, (2.25 - t) * 50);
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    phase += 2 * Math.PI * (115 + 32 * Math.sin(t * 4.1)) / rate;
    samples[i] = shape * (.18 * Math.sin(phase) + .08 * Math.sin(3 * phase) + .035 * Math.sin(7 * phase) + .013 * (seed / 2147483648 - 1));
  }
  return samples;
}
export class Fixture {
  samples = fixtureSamples();
  offset = 0;
  generation = 0;
  get position() {
    return this.source ? (this.offset + this.context.currentTime - this.start) % duration : this.offset;
  }
  async play() {
    const generation = this.generation;
    this.context ??= new AudioContext({ sampleRate: rate });
    await this.context.resume();
    if (generation !== this.generation || this.source) return;
    if (!this.buffer) {
      this.buffer = this.context.createBuffer(1, this.samples.length, rate);
      this.buffer.copyToChannel(this.samples, 0);
    }
    this.source = this.context.createBufferSource();
    this.source.buffer = this.buffer;
    this.source.loop = true;
    this.source.connect(this.context.destination);
    this.start = this.context.currentTime;
    this.source.start(this.start, this.offset);
  }
  pause(reset = false) {
    this.generation++;
    this.offset = reset ? 0 : this.position;
    this.source?.stop();
    this.source?.disconnect();
    this.source = null;
  }
  level() {
    if (!this.source) return 0;
    const start = Math.floor(this.position * rate);
    let squares = 0;
    for (let i = 0; i < 320; i += 4) squares += this.samples[(start + i) % this.samples.length] ** 2;
    return Math.min(1, 5 * Math.sqrt(squares / 80));
  }
}
