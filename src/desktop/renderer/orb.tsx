import { useEffect, useRef } from 'react';

const size = 320;
const center = size / 2;
const tau = 2 * Math.PI;
const profiles: Record<string, readonly [number, number, number]> = {
  idle: [.58, 1, .70], connecting: [.78, 1.45, .86], listening: [.81, 1.32, .96],
  processing: [.88, 2.1, .79], speaking: [1, 1.85, 1.13],
  muted: [.38, .53, .44], disconnected: [.24, .45, .31],
};

function paint(ctx: CanvasRenderingContext2D, elapsed: number, intensity: number, time: number, spread: number, signal: number) {
  const breath = Math.sin(elapsed * 1.55);
  const radius = 68 + 4 * breath + 18 * signal;
  ctx.clearRect(0, 0, size, size);
  const aura = ctx.createRadialGradient(center, center, 10, center, center, 146);
  aura.addColorStop(0, `rgba(59,152,255,${.38 * intensity})`);
  aura.addColorStop(.58, `rgba(49,108,230,${.14 * intensity})`);
  aura.addColorStop(1, 'rgba(39,71,199,0)');
  ctx.fillStyle = aura;
  ctx.fillRect(0, 0, size, size);

  // Phase-shifted irregular layers keep the core deforming even at quiet levels.
  ctx.globalCompositeOperation = 'lighter';
  for (let layer = 0; layer < 4; layer++) {
    const phase = layer * 1.66;
    const wander = time * (layer % 2 ? -.54 : .43) + phase;
    const x = center + Math.cos(wander * .91) * (15 + layer * 4);
    const y = center + Math.sin(wander * .74) * 22;
    const blob = ctx.createRadialGradient(x, y, 0, center, center, radius * (1.12 + layer * .05));
    const colors = ['81,230,255', '38,107,255', '123,86,245', '31,244,216'];
    blob.addColorStop(0, `rgba(${colors[layer]},${(.58 + .16 * signal) * intensity})`);
    blob.addColorStop(.53, `rgba(${colors[layer]},${.27 * intensity})`);
    blob.addColorStop(1, `rgba(${colors[layer]},0)`);
    ctx.fillStyle = blob;
    ctx.beginPath();
    for (let point = 0; point <= 48; point++) {
      const angle = point / 48 * tau;
      const ripple = Math.sin(angle * 3 - time + phase) * (9 + 11 * signal)
        + Math.cos(angle * 5 + time * .77 - phase) * 6;
      const distance = radius * (.79 + layer * .095) + ripple;
      const px = x + Math.cos(angle) * distance;
      const py = y + Math.sin(angle) * distance;
      if (point === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  }

  // Concentric filaments and radial energy inherit the measured envelope.
  for (let band = 0; band < 3; band++) {
    ctx.beginPath();
    ctx.strokeStyle = band % 2 ? '#8c81fc' : '#72e7fa';
    ctx.globalAlpha = intensity * (.63 - band * .13);
    ctx.lineWidth = band === 0 ? 1.5 : .8;
    for (let point = 0; point <= 96; point++) {
      const angle = point / 96 * tau;
      const distance = radius + 8 + band * 12
        + Math.sin(angle * (3 + band) + time * (band % 2 ? -1.45 : 1.36)) * (4 + signal * 11)
        + Math.cos(angle * 9 - time * 1.57) * (1.8 + signal * 4);
      const x = center + Math.cos(angle) * distance, y = center + Math.sin(angle) * distance;
      if (point === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
  }
  ctx.strokeStyle = '#73dff7';
  ctx.lineWidth = 1.3;
  for (let index = 0; index < 72; index++) {
    const angle = index / 72 * tau;
    const wave = .5 + .5 * Math.sin(angle * 7 - time * 2);
    const distance = 108 + breath * 2 + 8 * signal + wave * 4;
    const length = 3 + spread * wave * (4 + 30 * signal);
    ctx.globalAlpha = (.14 + signal * .48 + .22 * wave) * intensity;
    ctx.beginPath();
    ctx.moveTo(center + Math.cos(angle) * distance, center + Math.sin(angle) * distance);
    ctx.lineTo(center + Math.cos(angle) * (distance + length), center + Math.sin(angle) * (distance + length));
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

export function Orb({ state, level, compact = false }: { state: string; level: number; compact?: boolean }) {
  const pixels = compact ? 160 : size;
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
    const scale = pixels / size;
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
