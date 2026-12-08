export const ACTIVE_PERIOD = 1000 / 30;
export const IDLE_PERIOD = 100;

// Gate draws using display timestamps. Timer delays only determine when to ask
// for a frame; Windows timer granularity cannot make a frame eligible early.
export class FramePacer {
  deadline = -Infinity;

  reset() { this.deadline = -Infinity; }

  accept(timestamp: number, period: number) {
    if (timestamp < this.deadline - 0.9) return false;
    // Skip missed slots and rebase after a stall. Never draw a catch-up burst.
    // A deadline callback may arrive a few milliseconds after its slot.
    const base = timestamp - this.deadline <= 6 ? this.deadline : timestamp;
    this.deadline = base + period;
    return true;
  }
}
