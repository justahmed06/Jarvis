// A late frame can be a transient OS scheduling delay. Reduce resolution first,
// then membrane count only if lower resolution is still missing the target.
export class AdaptiveQuality {
  tier = 0;
  slow = 0;
  stable = 0;
  observe(interval: number) {
    this.slow = interval > 43 ? this.slow + 1 : Math.max(0, this.slow - 1);
    this.stable = interval < 40 ? this.stable + 1 : 0;
    if (this.slow >= 12) {
      this.tier = Math.min(2, this.tier + 1);
      this.slow = 0;
    }
    if (this.stable >= 300) {
      this.tier = Math.max(0, this.tier - 1);
      this.stable = 0;
    }
  }
}
