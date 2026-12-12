class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Float32Array(640);
    this.offset = 0;
    // One packet in flight plus 240 ms (15 KiB) of bounded slack for native
    // capture stalls. No extra delay while the renderer is keeping up.
    this.pending = Array.from({ length: 6 }, () => new Float32Array(640));
    this.head = 0;
    this.count = 0;
    this.ready = true;
    this.dropped = 0;
    this.epoch = 0;
    this.enabled = true;
    this.port.onmessage = ({ data }) => {
      if (data === 'ready') {
        if (this.count && this.enabled) {
          this.send(this.pending[this.head]);
          this.head = (this.head + 1) % this.pending.length;
          this.count--;
        } else {
          this.ready = true;
        }
      } else {
        this.count = 0;
        this.enabled = data.enabled;
        this.epoch = data.epoch;
        this.offset = 0;
      }
    };
  }

  send(samples) {
    this.ready = false;
    this.port.postMessage({ samples, epoch: this.epoch, dropped: this.dropped });
  }

  process(inputs) {
    const samples = inputs[0]?.[0];
    if (!samples || !this.enabled) return true;
    for (const value of samples) {
      this.chunk[this.offset++] = value;
      if (this.offset === this.chunk.length) {
        if (this.ready) {
          this.send(this.chunk);
        } else if (this.count < this.pending.length) {
          this.pending[(this.head + this.count) % this.pending.length].set(this.chunk);
          this.count++;
        } else {
          this.dropped++;
        }
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor('voice-capture', VoiceCapture);
