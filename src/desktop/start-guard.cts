/**
 * Review P1-01: a voice Start may await before it connects (elevation and catalog checks for Desktop actions).
 * Each Start takes a ticket; Stop, navigation, shutdown and any newer Start make older tickets stale, and a stale
 * Start returns without connecting.
 */
export class StartGuard {
  private generation = 0;

  /** Begins a Start, superseding any earlier one. The returned check is true while this Start is still current. */
  begin(): () => boolean {
    const ticket = ++this.generation;
    return () => ticket === this.generation;
  }

  /** Makes every Start in progress stale. */
  cancel() {
    this.generation++;
  }
}
