export const ACTIVE_PERIOD = 1000 / 30;
export const IDLE_PERIOD = 100;

// Gate draws using display timestamps. Timer delays only determine when to ask
// for a frame; Windows timer granularity cannot make a frame eligible early.
export class FramePacer {
  deadline = -Infinity;

  reset() { this.deadline = -Infinity; }

  accept(timestamp, period) {
    if (timestamp < this.deadline - 0.9) return false;
    // Skip missed slots and rebase after a stall. Never draw a catch-up burst.
    const base = Math.abs(timestamp - this.deadline) <= 0.9 ? this.deadline : timestamp;
    this.deadline = base + period;
    return true;
  }
}
