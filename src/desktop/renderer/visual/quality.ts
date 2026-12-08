// A late frame can be a transient OS scheduling delay. Reduce resolution first,
// then membrane count only if lower resolution is still missing the target.
export class AdaptiveQuality {
  tier = 0;
  #sample = 0;
  #missed = 0;
  stable = 0;
  observe(interval: number) {
    this.#sample++;
    if (interval > 40) this.#missed++;
    this.stable = interval < 40 ? this.stable + 1 : 0;
    // Detect sustained tail latency even when late draws are interleaved
    // with on-time draws.
    if (this.#sample === 48) {
      if (this.#missed >= 3) this.tier = Math.min(2, this.tier + 1);
      this.#sample = 0;
      this.#missed = 0;
    }
    if (this.stable >= 300) {
      this.tier = Math.max(0, this.tier - 1);
      this.stable = 0;
    }
  }
}
