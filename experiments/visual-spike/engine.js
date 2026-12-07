import { glassRenderer, paint2d } from './visuals.js';
import { AdaptiveQuality } from './quality.js';
import { ACTIVE_PERIOD, FramePacer, IDLE_PERIOD } from './pacing.js';

// The same engine can read a fixture or adapt the existing controller's visual state.
const poses = {
  idle: [.55, .1, 0, .85], listening: [1.1, .95, 0, 1], processing: [1.7, .2, 1, .96],
  speaking: [1.3, 0, 0, 1], dormant: [0, 0, 0, .42],
};
export function mountVisual(parent, variant, read) {
  let canvas, gl, ctx, timer, raf, lastTime, phase = 0, forcedFallback = false;
  let previousState, adaptive = new AdaptiveQuality(), lastSample = -Infinity;
  let requestedPixels, stableSince, surfaceChanges = 0;
  const history = new Float32Array(36);
  const pacer = new FramePacer();
  let pose = [...poses.idle];
  let energy = 0, frames = 0, intervals = [], measuring = false;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  function setup() {
    gl?.dispose();
    canvas?.remove();
    canvas = document.createElement('canvas');
    requestedPixels = undefined;
    parent.append(canvas);
    gl = null;
    const state = read();
    if (variant === 'glass' && !forcedFallback && state.quality !== 'fallback') {
      try { gl = glassRenderer(canvas); }
      catch {
        forcedFallback = true;
        setup();
        return;
      }
    }
    ctx = gl ? null : canvas.getContext('2d');
    canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      forcedFallback = true;
      setup();
      redraw();
    }, { once: true });
  }
  function stop() { clearTimeout(timer); cancelAnimationFrame(raf); }
  function clear() { history.fill(0); energy = 0; lastSample = -Infinity; }
  function draw(now) {
    const s = read();
    if (document.hidden || s.visible === false) return;
    const still = motion.matches || s.reduced;
    const target = poses[s.state] || poses.dormant;
    const resting = s.state === 'idle' || s.state === 'dormant';
    const period = resting ? IDLE_PERIOD : ACTIVE_PERIOD;
    if (!still && !pacer.accept(now, period)) {
      raf = requestAnimationFrame(draw);
      return;
    }
    const interval = lastTime === undefined ? 0 : now - lastTime;
    if (measuring && interval > 0) intervals.push(interval);
    lastTime = now;
    const dt = Math.min(.12, interval / 1000);
    if (!resting && !still && interval > 0 && s.quality === 'auto') {
      adaptive.observe(interval);
    }
    if (previousState !== s.state) clear();
    previousState = s.state;
    const progress = still ? 1 : 1 - Math.exp(-dt * 9);
    pose = pose.map((v, i) => v + (target[i] - v) * progress);
    if (still) pose = [...target];
    if (!still && (s.state === 'speaking' || s.state === 'listening') && now - lastSample >= 25) {
      const value = s.level();
      history.copyWithin(1, 0, -1); history[0] = value;
      energy += (value - energy) * (value > energy ? .88 : .53);
      lastSample = now;
    }
    const tier = s.quality === 'low' ? 2 : s.quality === 'auto' ? adaptive.tier : 0;
    const width = s.compact ? 100 : 360;
    const pixels = Math.round(width * (tier >= 1 ? .78 : Math.min(1.4, devicePixelRatio)));
    // Keep the current backing store during a move. CSS scales the same
    // drawing while repeated native reparenting settles.
    if (pixels !== requestedPixels) {
      stableSince = now;
      if (requestedPixels === undefined) stableSince = -Infinity;
      requestedPixels = pixels;
    }
    const resizePending = canvas.width !== pixels || canvas.height !== pixels;
    if (resizePending && (still || now - stableSince >= 200)) {
      canvas.width = pixels;
      canvas.height = pixels;
      surfaceChanges++;
    }
    if (!still) phase += dt * (pose[0] + energy * .71);
    const f = {
      phase: still ? 0 : phase, energy: still ? 0 : energy, inward: pose[1], scan: pose[2], light: pose[3],
      detail: tier === 2 ? 0 : 1, compact: s.compact, rings: s.rings, wave: s.wave, history
    };
    if (gl) gl.draw(f); else paint2d(ctx, variant, f);
    frames++;
    const settling = s.state === 'dormant' && pose.some((v, i) => Math.abs(v - target[i]) > .01);
    if (!still && (s.state !== 'dormant' || settling || resizePending)) {
      // Idle can skip several display callbacks. Active uses display sync
      // directly so coarse Windows timers do not miss alternate refreshes.
      if (resting) {
        timer = setTimeout(() => { raf = requestAnimationFrame(draw); }, Math.max(0, pacer.deadline - performance.now() - 32));
      } else {
        raf = requestAnimationFrame(draw);
      }
    }
  }
  function redraw() {
    stop();
    pacer.reset();
    lastTime = undefined;
    if (!document.hidden) draw(performance.now());
  }
  function visible() { clear(); redraw(); }
  setup();
  document.addEventListener('visibilitychange', visible);
  motion.addEventListener('change', redraw);
  redraw();
  return {
    redraw, clear,
    resetQuality() { forcedFallback = false; adaptive = new AdaptiveQuality(); setup(); redraw(); },
    loseContext() { canvas.getContext('webgl')?.getExtension('WEBGL_lose_context')?.loseContext(); },
    measure(on) { measuring = on; intervals = []; },
    stats: () => ({ frames, intervals, backend: gl ? 'WebGL' : 'Canvas 2D', pixels: canvas.width, tier: adaptive.tier, surfaceChanges }),
    dispose() { stop(); gl?.dispose(); canvas.remove(); document.removeEventListener('visibilitychange', visible); motion.removeEventListener('change', redraw); },
  };
}
