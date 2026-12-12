class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Float32Array(640);
    this.offset = 0;
    // One packet in flight plus 240 ms (15 KiB) of bounded slack for native
    // capture stalls. No extra delay while the renderer is keeping up.
    this.pending = Array.from({ length: 6 }, () => new Float32Array(640));
    this.pendingSeq = new Float64Array(6);
    this.head = 0;
    this.count = 0;
    this.ready = true;
    // Totals for sequence accounting: produced = delivered + dropped + flushed + queued.
    this.produced = 0;
    this.dropped = 0;
    this.flushed = 0;
    this.epoch = 0;
    this.enabled = true;
    this.port.onmessage = ({ data }) => {
      if (data === 'ready') {
        if (this.count && this.enabled) {
          this.send(this.pending[this.head], this.pendingSeq[this.head]);
          this.head = (this.head + 1) % this.pending.length;
          this.count--;
        } else {
          this.ready = true;
        }
      } else {
        // Mute, unmute and Stop discard queued speech. Report totals now: the
        // next audio frame may never come.
        this.flushed += this.count;
        this.count = 0;
        this.enabled = data.enabled;
        this.epoch = data.epoch;
        this.offset = 0;
        const report = { report: true, epoch: this.epoch, produced: this.produced, dropped: this.dropped, flushed: this.flushed };
        if (data.final) report.final = true;
        this.port.postMessage(report);
      }
    };
  }

  send(samples, seq) {
    this.ready = false;
    this.port.postMessage({ samples, seq, epoch: this.epoch, dropped: this.dropped });
  }

  process(inputs) {
    const samples = inputs[0]?.[0];
    if (!samples || !this.enabled) return true;
    for (const value of samples) {
      this.chunk[this.offset++] = value;
      if (this.offset === this.chunk.length) {
        const seq = this.produced++;
        if (this.ready) {
          this.send(this.chunk, seq);
        } else if (this.count < this.pending.length) {
          const slot = (this.head + this.count) % this.pending.length;
          this.pending[slot].set(this.chunk);
          this.pendingSeq[slot] = seq;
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
