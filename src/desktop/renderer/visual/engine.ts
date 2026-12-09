import { glassRenderer, paint2d } from './visuals.js';
import { AdaptiveQuality } from './quality.js';
import { ACTIVE_PERIOD, FramePacer, IDLE_PERIOD } from './pacing.js';
import { auraProfiles, paintAura } from './aura.js';
import type { Appearance, VisualInput, VisualState } from './types.js';
import type { PanelStatus } from '../../preference-types.js';

// The same engine can read a fixture or adapt the existing controller's visual state.
const poses: Record<VisualState, readonly number[]> = {
  idle: [.55, .1, 0, .85], listening: [1.1, .95, 0, 1], processing: [1.7, .2, 1, .96],
  speaking: [1.3, 0, 0, 1], dormant: [0, 0, 0, .42],
  connecting: [1, .2, .65, .87], muted: [.35, 0, 0, .53], disconnected: [0, 0, 0, .42],
};
export function mountVisual(parent: HTMLElement, variant: Appearance, read: () => VisualInput, deferWebGL = false,
  onStatus?: (status: NonNullable<PanelStatus['visual']>) => void) {
  let canvas: HTMLCanvasElement;
  let gl: ReturnType<typeof glassRenderer> | null = null;
  let ctx: CanvasRenderingContext2D | null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  let upgradeTimer: ReturnType<typeof setTimeout> | undefined;
  let raf = 0;
  let lastTime: number | undefined;
  let lastDraw: number | undefined;
  let phase = 0;
  let elapsed = 0;
  let forcedFallback = false;
  let disposed = false;
  let previousState: VisualState | undefined;
  let adaptive = new AdaptiveQuality();
  let lastSample = -Infinity;
  let requestedPixels: number | undefined;
  let stableSince = -Infinity;
  let surfaceChanges = 0;
  const history = new Float32Array(36);
  const pacer = new FramePacer();
  let pose = [...poses.idle];
  let [auraLight, auraPace, auraSpread] = auraProfiles[read().state] ?? auraProfiles.disconnected;
  let auraSignal = 0;
  let energy = 0, frames = 0, measuring = false;
  let intervals: number[] = [];
  let visualStatus: PanelStatus['visual'];
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  function setup(useWebGL = !deferWebGL) {
    gl?.dispose();
    canvas?.remove();
    canvas = document.createElement('canvas');
    requestedPixels = undefined;
    parent.append(canvas);
    gl = null;
    const state = read();
    if (useWebGL && variant === 'phantom' && !forcedFallback && state.quality !== 'fallback') {
      try { gl = glassRenderer(canvas); }
      catch {
        forcedFallback = true;
        setup();
        return;
      }
    }
    ctx = gl ? null : canvas.getContext('2d');
    const surface = canvas;
    surface.addEventListener('webglcontextlost', event => {
      if (disposed || surface !== canvas) return;
      event.preventDefault();
      forcedFallback = true;
      setup();
      redraw();
    }, { once: true });
  }
  function stop() { clearTimeout(timer); clearTimeout(deadlineTimer); cancelAnimationFrame(raf); }
  function clear() { history.fill(0); energy = 0; auraSignal = 0; lastSample = -Infinity; }
  function report(tier: number, motion: NonNullable<PanelStatus['visual']>['motion']) {
    const backend = gl ? 'webgl' : ctx ? 'canvas' : 'unavailable';
    if (visualStatus?.backend === backend && visualStatus.tier === tier && visualStatus.motion === motion) return;
    visualStatus = { backend, tier, motion };
    onStatus?.(visualStatus);
  }
  function draw(now: number) {
    const s = read();
    if (document.hidden || s.visible === false) return;
    const still = s.reduced ?? motion.matches;
    const target = poses[s.state];
    const dormant = s.state === 'dormant' || s.state === 'disconnected';
    const resting = s.state === 'idle' || s.state === 'muted' || dormant;
    const period = resting ? IDLE_PERIOD : ACTIVE_PERIOD;
    if (!still && !pacer.accept(now, period)) {
      raf = requestAnimationFrame(draw);
      return;
    }
    stop();
    const at = performance.now();
    const interval = lastTime === undefined ? 0 : now - lastTime;
    const actualInterval = lastDraw === undefined ? 0 : at - lastDraw;
    if (measuring && actualInterval > 0) intervals.push(actualInterval);
    lastDraw = at;
    lastTime = now;
    const dt = Math.min(.12, interval / 1000);
    if (!resting && !still && actualInterval > 0 && s.quality === 'auto') {
      adaptive.observe(actualInterval);
    }
    if (previousState !== s.state) clear();
    previousState = s.state;
    const progress = still ? 1 : 1 - Math.exp(-dt * 9);
    pose = pose.map((v, i) => v + (target[i] - v) * progress);
    if (still) pose = [...target];
    const reacting = !still && (s.state === 'speaking' || s.state === 'listening');
    const level = reacting ? s.level() : 0;
    if (reacting && now - lastSample >= 25) {
      history.copyWithin(1, 0, -1); history[0] = level;
      energy += (level - energy) * (level > energy ? .88 : .53);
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
    if (!still) elapsed += dt;
    if (variant === 'aura') {
      const [light, pace, spread] = auraProfiles[s.state] ?? auraProfiles.disconnected;
      auraLight += (light - auraLight) * progress;
      auraPace += (pace - auraPace) * progress;
      auraSpread += (spread - auraSpread) * progress;
      auraSignal += (level - auraSignal) * (level > auraSignal ? .54 : .21);
      if (!still) phase += dt * auraPace;
      if (ctx) {
        ctx.setTransform(canvas.width / 320, 0, 0, canvas.height / 320, 0, 0);
        paintAura(ctx, still ? 0 : elapsed, auraLight, still ? 0 : phase, auraSpread, still ? 0 : auraSignal);
      }
    } else {
      if (!still) phase += dt * (pose[0] + energy * .71);
      const f = {
        phase: still ? 0 : phase, energy: still ? 0 : energy, inward: pose[1], scan: pose[2], light: pose[3],
        detail: tier === 2 ? 0 : 1, compact: s.compact, rings: s.rings, wave: s.wave, history
      };
      if (gl) gl.draw(f); else if (ctx) paint2d(ctx, variant, f);
    }
    canvas.dataset.backend = gl ? 'webgl' : ctx ? 'canvas' : 'unavailable';
    canvas.dataset.qualityTier = String(tier);
    canvas.dataset.animate = String(!still && !dormant && Boolean(ctx || gl));
    canvas.dataset.motion = still ? 'reduced' : dormant ? 'dormant' : 'active';
    if (onStatus) report(tier, still ? 'reduced' : dormant ? 'dormant' : 'active');
    parent.dataset.signal = String(level);
    frames++;
    const settling = dormant && pose.some((v, i) => Math.abs(v - target[i]) > .01);
    if (!still && (ctx || gl) && (!dormant || settling || resizePending)) {
      // Idle can skip several display callbacks. Active uses display sync
      // directly so coarse Windows timers do not miss alternate refreshes.
      if (resting) {
        timer = setTimeout(() => { raf = requestAnimationFrame(draw); }, Math.max(0, pacer.deadline - performance.now() - 32));
      } else {
        raf = requestAnimationFrame(draw);
      }
      // Windows can temporarily stop delivering compositor callbacks to a
      // visible, inactive WebContentsView after a native move.
      deadlineTimer = setTimeout(() => draw(Math.max(pacer.deadline, performance.now())),
        Math.max(0, pacer.deadline - performance.now() + (resting ? 4 : 1)));
    }
  }
  function redraw() {
    stop();
    clearTimeout(upgradeTimer);
    pacer.reset();
    lastTime = undefined;
    lastDraw = undefined;
    canvas.dataset.animate = 'false';
    if (document.hidden || read().visible === false) {
      canvas.dataset.motion = 'hidden';
      if (onStatus) report(visualStatus?.tier ?? 0, 'hidden');
      parent.dataset.signal = '0';
      return;
    }
    draw(performance.now());
    if (deferWebGL && variant === 'phantom' && !gl && !forcedFallback && read().quality !== 'fallback') {
      // Keep the Canvas preview while appearance and native sizing settle.
      // A rapid pass through Phantom does not compile and free a GPU program.
      upgradeTimer = setTimeout(() => {
        if (disposed || document.hidden || read().visible === false) return;
        setup(true);
        redraw();
      }, 200);
    }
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
    attach(container: HTMLElement) { parent = container; if (canvas.parentElement !== parent) parent.append(canvas); },
    measure(on: boolean) { measuring = on; intervals = []; },
    stats: () => ({ frames, intervals, backend: gl ? 'WebGL' : 'Canvas 2D', pixels: canvas.width, tier: adaptive.tier, surfaceChanges }),
    dispose() {
      disposed = true;
      stop();
      clearTimeout(upgradeTimer);
      gl?.dispose();
      canvas.remove();
      document.removeEventListener('visibilitychange', visible);
      motion.removeEventListener('change', redraw);
    },
  };
}
