const START_LEAD_SECONDS = 0.045;
const MAX_QUEUED_SECONDS = 6;

// All times use the playback AudioContext's clock.
export class PlaybackTimeline {
  private tail: number | undefined;
  private inTurn = false;
  private saturated = false;
  private stats = { underruns: 0, longestGapMs: 0, peakQueuedMs: 0, overflowTurns: 0, droppedChunks: 0 };

  schedule(now: number, duration: number): number | undefined {
    // Leave queued audio contiguous. Add a small lead only when starting or recovering from a gap.
    const start = this.tail !== undefined && this.tail >= now ? this.tail : now + START_LEAD_SECONDS;
    if (this.saturated || start + duration - now > MAX_QUEUED_SECONDS) {
      if (!this.saturated) this.stats.overflowTurns++;
      this.saturated = true;
      this.stats.droppedChunks++;
      return;
    }
    if (this.inTurn && this.tail !== undefined && this.tail < now) {
      this.stats.underruns++;
      this.stats.longestGapMs = Math.max(this.stats.longestGapMs, Math.round((now - this.tail) * 1000));
    }
    this.tail = start + duration;
    this.inTurn = true;
    this.stats.peakQueuedMs = Math.max(this.stats.peakQueuedMs, Math.round((this.tail - now) * 1000));
    return start;
  }

  finishTurn() {
    this.inTurn = false;
    this.saturated = false;
  }

  clear() {
    this.tail = undefined;
    this.finishTurn();
  }

  snapshot() { return { ...this.stats }; }
}
