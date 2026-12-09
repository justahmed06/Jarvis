import fragment from './glass.frag?raw';
import type { Appearance, VisualFrame } from './types.js';

export function glassRenderer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
  if (!gl) throw new Error('WebGL unavailable');
  const program = gl.createProgram();
  if (!program) throw new Error('Could not allocate the glass program');
  const shaders: WebGLShader[] = [];
  let buffer: WebGLBuffer | null = null;
  function dispose() {
    gl!.deleteBuffer(buffer);
    gl!.deleteProgram(program);
    for (const shader of shaders) gl!.deleteShader(shader);
  }
  const release = gl.getExtension('WEBGL_lose_context');
  try {
    const vertex = 'attribute vec2 pos; varying vec2 coord; void main(){coord=pos;gl_Position=vec4(pos,0.,1.);}';
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error('Could not allocate a glass shader');
      shaders.push(shader);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'Shader compilation failed');
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'Shader link failed');
    gl.useProgram(program);
    buffer = gl.createBuffer();
    if (!buffer) throw new Error('Could not allocate the glass vertex buffer');
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const attribute = gl.getAttribLocation(program, 'pos');
    gl.enableVertexAttribArray(attribute);
    gl.vertexAttribPointer(attribute, 2, gl.FLOAT, false, 0, 0);
    const uniforms = (['phase', 'energy', 'inward', 'scan', 'light', 'detail'] as const)
      .map(key => [key, gl.getUniformLocation(program, key)] as const);
    return {
      dispose() { dispose(); release?.loseContext(); },
      draw(frame: VisualFrame) {
        gl.viewport(0, 0, canvas.width, canvas.height);
        for (const [key, location] of uniforms) gl.uniform1f(location, frame[key]);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    };
  } catch (error) { dispose(); release?.loseContext(); throw error; }
}

const tau = 2 * Math.PI;
function arc(ctx: CanvasRenderingContext2D, r: number, a: number, b: number, color: string, width: number) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.arc(0, 0, r, a, b);
  ctx.stroke();
}
export function paint2d(ctx: CanvasRenderingContext2D, variant: Appearance, f: VisualFrame) {
  const { canvas } = ctx;
  ctx.setTransform(canvas.width / 360, 0, 0, canvas.height / 360, canvas.width / 2, canvas.height / 2);
  ctx.clearRect(-180, -180, 360, 360);
  ctx.globalAlpha = f.light;
  if (variant === 'phantom' || variant === 'eclipse') {
    const radius = 120 + 2 * Math.sin(f.phase * .5);
    const gradient = ctx.createRadialGradient(40, -32, 4, 0, 0, radius);
    gradient.addColorStop(0, '#091c36');
    gradient.addColorStop(.78, '#071733');
    gradient.addColorStop(.97, '#244c84');
    gradient.addColorStop(1, '#90def1');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, tau);
    ctx.fill();
    ctx.save();
    ctx.clip();
    for (let i = 0; i < 2; i++) {
      const drift = 24 * Math.sin(f.phase * .55 + i) + f.energy * 17;
      // Eclipse uses Phantom's original preview geometry at rest. Distinct
      // control point motion gives the two clipped ribbons depth in motion.
      const flow = variant === 'eclipse'
        ? Math.sin(f.phase * (.72 + i * .18)) * (14 + f.scan * 5) + f.energy * (i === 0 ? -18 : 18)
        : 0;
      const g = ctx.createLinearGradient(-100, 75, 110, -40);
      g.addColorStop(0, '#424778');
      g.addColorStop(.45, '#0d2851');
      g.addColorStop(1, '#7fdbfd');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(-130, 46 + i * 36);
      ctx.bezierCurveTo(-14, 104 + drift + flow, 90, -80 + drift - flow, 124, -76 + i * 44);
      ctx.bezierCurveTo(71, -34 + drift - flow, 4, 119 + drift + flow, -130, 52 + i * 36);
      ctx.fill();
    }
    ctx.restore();
  } else {
    const t = f.phase;
    if (f.rings) {
      const rings = [[143, 6, .105, .09], [151, 12, .16, -.047], [164, 4, .052, .034]];
      for (const [j, [r, n, gap, pace]] of rings.entries()) {
        if (f.compact && j === 1) continue;
        for (let i = 0; i < n; i++) {
          const start = (i + .1) * tau / n + t * pace;
          arc(ctx, r, start, start + tau / n * (1 - gap), i % 3 === 0 ? '#70d8e5' : '#2d657e', j === 1 ? 2.5 : 1.1);
        }
      }
      for (let i = 0; i < (f.compact ? 36 : 96); i++) {
        const a = i * tau / (f.compact ? 36 : 96) + t * .026;
        arc(ctx, 157, a, a + .006, '#488da9', i % 4 ? 2 : 5);
      }
      arc(ctx, 136, t * .28, t * .28 + .28 + f.scan * .6, '#b9f7ff', 2);
    }
    if (f.wave) {
      // Equal angles are successive samples of the amplitude envelope, mirrored
      // about the vertical axis. The newest sample is at the top.
      const n = f.compact ? 24 : 60;
      for (let i = 0; i < n; i++) {
        const level = f.history[Math.floor(i * f.history.length / n)];
        const length = 2 + level * 53;
        for (const side of [-1, 1]) {
          const a = -Math.PI / 2 + side * (i + .5) * Math.PI / n;
          ctx.strokeStyle = level > .45 ? '#9dfcff' : '#45a9cf';
          ctx.lineWidth = f.compact ? 3 : 1.65;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * 78, Math.sin(a) * 78);
          ctx.lineTo(Math.cos(a) * (78 + length), Math.sin(a) * (78 + length));
          ctx.stroke();
        }
      }
    }
    const g = ctx.createRadialGradient(0, 0, 1, 0, 0, 64);
    g.addColorStop(0, '#183b57'); g.addColorStop(1, '#070f20');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, 63, 0, tau); ctx.fill();
    arc(ctx, 63, 0, tau, '#386685', .8);
    ctx.fillStyle = '#cce8f4'; ctx.textAlign = 'center'; ctx.font = '500 13px Segoe UI';
    ctx.fillText('J A R V I S', 0, 5);
  }
  ctx.globalAlpha = 1;
}
