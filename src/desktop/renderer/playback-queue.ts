export const PLAYBACK_RATE = 24_000;
export const PLAYBACK_MEMORY_BYTES = 8 * 1024 * 1024;
export const PLAYBACK_CHUNK_LIMIT = 4096;
const START_LEAD_SECONDS = 0.045;
const SCHEDULE_AHEAD_SECONDS = 0.15;
const CHUNK_ALLOWANCE_BYTES = 512;

type Chunk = { id: number; pcm: Uint8Array; cost: number; turn: number; receivedAt: number; enqueuedAt: number };

// Buffer raw PCM and schedule only a short window as Web Audio sources.
export class PlaybackQueue {
  private pending: Chunk[] = [];
  private scheduled = new Map<number, number>();
  private pendingSamples = 0;
  private reservedBytes = 0;
  private nextId = 0;
  private tail: number | undefined;
  private turn = 0;
  private lastScheduledTurn: number | undefined;
  private saturated = false;
  private stats = { underruns: 0, longestGapMs: 0, queuedUnderruns: 0, lateAudioUnderruns: 0, peakQueuedMs: 0, peakReservedBytes: 0, overflowTurns: 0, droppedChunks: 0 };

  enqueue(pcm: Uint8Array, now: number, receivedAt: number): boolean {
    const samples = pcm.byteLength / 2;
    // Reserve decoded Float32 capacity even while a packet still holds raw PCM.
    const cost = samples * 4 + CHUNK_ALLOWANCE_BYTES;
    if (this.saturated || this.reservedBytes + cost > PLAYBACK_MEMORY_BYTES
      || this.pending.length + this.scheduled.size >= PLAYBACK_CHUNK_LIMIT) {
      if (!this.saturated) this.stats.overflowTurns++;
      this.saturated = true;
      this.stats.droppedChunks++;
      return false;
    }
    this.pending.push({ id: ++this.nextId, pcm, cost, turn: this.turn, receivedAt, enqueuedAt: now });
    this.pendingSamples += samples;
    this.reservedBytes += cost;
    this.stats.peakReservedBytes = Math.max(this.stats.peakReservedBytes, this.reservedBytes);
    this.updatePeak(now);
    return true;
  }

  takeReady(now: number, lookahead = SCHEDULE_AHEAD_SECONDS) {
    const chunk = this.pending[0];
    if (!chunk || (this.tail !== undefined && this.tail > now + lookahead)) return;
    this.pending.shift();
    const samples = chunk.pcm.byteLength / 2;
    this.pendingSamples -= samples;
    this.scheduled.set(chunk.id, chunk.cost);
    const firstInTurn = this.lastScheduledTurn !== chunk.turn;
    if (!firstInTurn && this.tail !== undefined && this.tail < now) {
      this.stats.underruns++;
      if (chunk.enqueuedAt <= this.tail) this.stats.queuedUnderruns++;
      else this.stats.lateAudioUnderruns++;
      this.stats.longestGapMs = Math.max(this.stats.longestGapMs, Math.round((now - this.tail) * 1000));
    }
    const start = this.tail !== undefined && this.tail >= now ? this.tail : now + START_LEAD_SECONDS;
    this.tail = start + samples / PLAYBACK_RATE;
    this.lastScheduledTurn = chunk.turn;
    this.updatePeak(now);
    return { id: chunk.id, pcm: chunk.pcm, start, firstInTurn, receivedAt: chunk.receivedAt };
  }

  nextPumpDelay(now: number, lookahead = SCHEDULE_AHEAD_SECONDS): number | undefined {
    if (this.pending.length) return Math.max(5, ((this.tail ?? now) - now - lookahead) * 1000);
  }

  release(id: number) {
    const cost = this.scheduled.get(id);
    if (cost === undefined) return;
    this.scheduled.delete(id);
    this.reservedBytes -= cost;
  }

  finishTurn() {
    this.turn++;
    this.saturated = false;
  }

  clear() {
    this.pending = [];
    this.scheduled.clear();
    this.pendingSamples = 0;
    this.reservedBytes = 0;
    this.tail = undefined;
    this.lastScheduledTurn = undefined;
    this.finishTurn();
  }

  snapshot(now: number) {
    return { ...this.stats, queuedMs: this.queuedMs(now), reservedBytes: this.reservedBytes };
  }

  private queuedMs(now: number) {
    return Math.round((Math.max(0, (this.tail ?? now) - now) + this.pendingSamples / PLAYBACK_RATE) * 1000);
  }

  private updatePeak(now: number) {
    this.stats.peakQueuedMs = Math.max(this.stats.peakQueuedMs, this.queuedMs(now));
  }
}
