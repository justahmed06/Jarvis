'use strict';
const { randomUUID } = require('node:crypto');
const LIMIT = 256 * 1024;
const WIDTH = 256, HEIGHT = 144;

// Downsample before crossing the capture boundary. Fine tiles catch small changes
// that are practically invisible in a global perceptual hash.
function fingerprint(bgra) {
  if (bgra.length !== WIDTH * HEIGHT * 4) throw Error('size');
  const y = Buffer.alloc(WIDTH * HEIGHT);
  let min = 255, max = 0;
  for (let i = 0; i < y.length; i++) {
    const l = (29 * bgra[4*i] + 150 * bgra[4*i+1] + 77 * bgra[4*i+2]) >> 8;
    y[i] = l;
    min = Math.min(l,min);
    max = Math.max(l,max);
  }
  if (max - min < 8) throw Error('blank');
  return y;
}

function changed(a,b) {
  if (!a) return true;
  let total = 0;
  const tiles = new Uint8Array(32 * 18);
  for (let i = 0; i < b.length; i++) {
    const delta = Math.abs(a[i] - b[i]);
    total += delta;
    if (delta >= 14 && ++tiles[(i >> 11) * 32 + ((i & 255) >> 3)] >= 3) return true;
  }
  return total > b.length * 2;
}

// Experiment only. All dependencies are main-owned. Neither renderer-supplied
// source IDs nor raw images are accepted through a public IPC endpoint.
class Awareness {
  constructor({ state, capture, send, pressure, now = () => performance.now(), release = () => {} }) {
    Object.assign(this, {state, capture, send, pressure, now, release});
    this.lastSend = -Infinity;
    this.stats = {samples:0, duplicates:0, busy:0, pressure:0, stale:0, oversized:0,
      submitted:0, bytes:0, minSpacing:null, maxAge:0};
  }
  valid(s) {
    const v = this.state();
    return v.unlocked === true && v.visible === true && v.protected === true &&
      v.session === s.session && v.source === s.source && v.identity === s.identity &&
      Number.isSafeInteger(v.session) && v.session > 0 &&
      typeof v.source === 'string' && v.source.length > 0 &&
      typeof v.identity === 'string' && v.identity.length > 0 && !v.manual;
  }
  offer(revision, drawn) {
    if (this.live || this.busy || this.broken) return;
    this.offerData = undefined;
    const state = this.state();
    if (drawn !== true || !Number.isSafeInteger(revision) || revision !== state.revision || !this.valid(state)) return;
    const token = randomUUID();
    this.offerData = {...state, token, until:this.now()+60_000};
    return token;
  }
  start(token) {
    const s = this.offerData;
    this.offerData = undefined;
    if (!s || this.busy || this.live || this.broken || token !== s.token || this.now() >= s.until ||
        s.revision !== this.state().revision || !this.valid(s)) return false;
    this.reason = undefined;
    this.live = s;
    this.lastChange = this.due = this.now();
    return true;
  }
  stop(reason='stop') {
    const active = this.live || this.offerData;
    this.live = this.offerData = this.previous = undefined;
    this.reason = reason;
    if (active) {
      try { this.release(); } catch { this.broken = true; this.reason='restore'; }
    }
  }
  check(s) {
    if (!s || s !== this.live) return false;
    if (!this.valid(s)) { this.stop('revoked'); return false; }
    return true;
  }
  async tick(speech=false) {
    const s = this.live;
    if (!this.check(s)) return;
    const t = this.now();
    if (this.busy) { this.stats.busy++; return; }
    if (t < this.next || (!speech && t < this.due)) return;
    this.next = t+1000;
    if (this.pressure()) { this.stats.pressure++; return; }
    this.busy = true;
    const timeout = setTimeout(() => { if (this.live === s) this.stop('timeout'); },5000);
    let frame, jpeg;
    try {
      frame = await this.capture(s.source);
      if (!this.check(s)) return;
      if (frame.identity !== s.identity || frame.source !== s.source) return this.stop('identity');
      this.stats.samples++;
      const fp = fingerprint(frame.small);
      if (!changed(this.previous, fp)) {
        this.stats.duplicates++;
        const quiet = this.now()-this.lastChange;
        this.due = t + (quiet >= 30000 ? 5000 : quiet >= 10000 ? 2000 : 1000);
        return;
      }
      jpeg = await frame.encode(78);
      if (!this.check(s)) return;
      if (jpeg.length > LIMIT) {
        jpeg.fill(0);
        jpeg = await frame.encode(55);
      }
      if (!this.check(s)) return;
      if (jpeg.length > LIMIT) { this.stats.oversized++; return; }
      if (jpeg.length < 4 || jpeg[0] !== 255 || jpeg[1] !== 216) return this.stop('encoding');
      const now = this.now();
      if (now - t >= 5000) return this.stop('timeout');
      if (now - t > 2000 || now - this.lastSend < 1000) { this.stats.stale++; return; }
      if (this.pressure()) { this.stats.pressure++; return; }
      if (!this.check(s)) return;
      const result = this.send(s.session,jpeg);
      if (result === 'rate-limited') { this.stats.stale++; return; }
      if (result !== true) return this.stop('transport');
      if (Number.isFinite(this.lastSend)) this.stats.minSpacing = Math.min(this.stats.minSpacing ?? Infinity,now-this.lastSend);
      this.lastChange = this.lastSend = now;
      this.stats.maxAge = Math.max(this.stats.maxAge,now-t);
      this.stats.bytes += jpeg.length;
      this.stats.submitted++;
      if (s === this.live) this.previous = fp;
    } catch { if (this.live === s) this.stop('capture'); }
    finally {
      clearTimeout(timeout);
      jpeg?.fill(0);
      frame?.small?.fill(0);
      try { frame?.discard?.(); } catch { this.stop('disposal'); this.broken = true; }
      this.busy = false;
    }
  }
}
module.exports = { Awareness, LIMIT, WIDTH, HEIGHT, changed, fingerprint };
