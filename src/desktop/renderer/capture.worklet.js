class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Float32Array(640);
    this.offset = 0;
    this.ready = true;
    this.dropped = 0;
    this.epoch = 0;
    this.enabled = true;
    this.port.onmessage = ({ data }) => {
      if (data === 'ready') {
        this.ready = true;
      } else {
        this.enabled = data.enabled;
        this.epoch = data.epoch;
        this.offset = 0;
      }
    };
  }

  process(inputs) {
    const samples = inputs[0]?.[0];
    if (!samples || !this.enabled) return true;
    for (const value of samples) {
      this.chunk[this.offset++] = value;
      if (this.offset === this.chunk.length) {
        if (this.ready) {
          this.ready = false;
          this.port.postMessage({ samples: this.chunk, epoch: this.epoch, dropped: this.dropped });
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
