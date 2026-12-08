import { useEffect, useRef } from 'react';

import { auraProfiles as profiles, paintAura as paint } from '../../src/desktop/renderer/visual/aura.js';

export function Orb({ state, level, compact = false }: { state: string; level: number; compact?: boolean }) {
  const pixels = compact ? 160 : 320;
  const canvas = useRef<HTMLCanvasElement>(null);
  const input = useRef({ state, level });
  const redraw = useRef<() => void>(() => {});
  useEffect(() => {
    input.current = { state, level };
    redraw.current();
  }, [state, level]);

  useEffect(() => {
    const element = canvas.current!;
    const ctx = element.getContext('2d');
    if (!ctx) return;
    const scale = pixels / 320;
    ctx.scale(scale, scale);
    const motionQuery = matchMedia('(prefers-reduced-motion: reduce)');
    let timer: ReturnType<typeof setTimeout> | undefined;
    let signal = 0;
    let [intensity, motion, spread] = profiles[input.current.state] ?? profiles.idle;
    let elapsed = 0;
    let phase = 0;
    let previous = performance.now();
    function frame() {
      const now = performance.now();
      const delta = Math.min(.15, (now - previous) / 1000);
      elapsed += delta;
      phase += delta * motion;
      previous = now;
      const [light, pace, reach] = profiles[input.current.state] ?? profiles.idle;
      intensity += (light - intensity) * .26;
      motion += (pace - motion) * .22;
      spread += (reach - spread) * .24;
      signal += (input.current.level - signal) * (input.current.level > signal ? .54 : .21);
      paint(ctx!, elapsed, intensity, phase, spread, signal);
      timer = setTimeout(frame, ['listening', 'processing', 'speaking', 'connecting'].includes(input.current.state) ? 40 : 83);
    }
    function staticFrame() {
      if (!document.hidden && motionQuery.matches) {
        const [light, , reach] = profiles[input.current.state] ?? profiles.idle;
        paint(ctx!, 0, light, 0, reach, 0);
      }
    }
    function synchronize() {
      clearTimeout(timer);
      const animate = !document.hidden && !motionQuery.matches;
      element.dataset.animate = String(animate);
      if (animate) {
        previous = performance.now();
        frame();
      } else staticFrame();
    }
    redraw.current = staticFrame;
    synchronize();
    document.addEventListener('visibilitychange', synchronize);
    motionQuery.addEventListener('change', synchronize);
    return () => {
      clearTimeout(timer);
      redraw.current = () => {};
      document.removeEventListener('visibilitychange', synchronize);
      motionQuery.removeEventListener('change', synchronize);
    };
  }, [pixels]);

  return <canvas ref={canvas} className="orb" data-state={state} data-signal={level} width={pixels} height={pixels} aria-hidden="true"/>;
}
