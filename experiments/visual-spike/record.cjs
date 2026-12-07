const { app, BrowserWindow, screen } = require('electron');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Record an isolated native desktop region. A brief visual sync mark ties the
// deterministic PCM soundtrack to the first video frame showing fixture start.
exports.record = async ({ variant, shell, mini, wc }, js, dir) => {
  const ffmpeg = process.env.JARVIS_SPIKE_FFMPEG || 'ffmpeg';
  const invoke = args => {
    const result = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', ...args], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
    if (result.status !== 0) throw new Error(result.error?.message || result.stderr?.toString());
    return result.stdout;
  };
  const display = screen.getPrimaryDisplay();
  const area = display.workArea;
  const zone = { x: area.x + 12, y: area.y + 12, width: Math.min(890, area.width - 30), height: Math.min(680, area.height - 30) };
  const backdrop = new BrowserWindow({ ...zone, show: false, frame: false, backgroundColor: '#152539', webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  await backdrop.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<style>body{background:#152539;color:#e1ecf5;font:17px Segoe UI;padding:40px}small{color:#9fb8cd}h1{font-weight:450}</style><small>LOCAL FIXTURE · DESKTOP WORKSPACE</small><h1>Conversation workspace</h1><p>The pinned Companion stays within reach.</p>'));
  backdrop.show();
  shell.setBounds({ ...zone, x: zone.x + 4, y: zone.y + 4, width: zone.width - 8, height: zone.height - 8 });
  shell.show();
  const rect = screen.dipToScreenRect(null, zone);
  const width = rect.width - (rect.width % 2), height = rect.height - (rect.height % 2);
  const content = shell.getContentBounds();
  const marker = screen.dipToScreenPoint({ x: content.x + 8, y: content.y + 8 });
  const raw = path.join(dir, variant + '-capture.mp4');
  const fps = 30;
  const child = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'gdigrab', '-framerate', String(fps), '-draw_mouse', '0',
    '-offset_x', String(rect.x), '-offset_y', String(rect.y), '-video_size', width + 'x' + height, '-i', 'desktop', '-t', '18',
    '-r', String(fps), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', raw], { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] });
  const finished = once(child, 'exit');
  try {
    await sleep(2400);
    await js(`const cue=document.createElement('i');cue.style.cssText='position:fixed;top:0;left:0;width:18px;height:18px;background:#ff00ff;z-index:30';
      study.setState('listening');study.play().then(()=>{document.body.append(cue);setTimeout(()=>cue.remove(),300)})`);
    await sleep(2900);
    await js("study.setState('speaking')");
    await sleep(2850);
    await js('study.toggleContext()');
    await sleep(1100);
    await js("study.action('float')");
    mini.setPosition(zone.x + zone.width - 238, zone.y + zone.height - 105);
    await js("study.action('pin')");
    backdrop.focus();
    await sleep(2300);
    await js("study.action('expand')");
    mini.setPosition(zone.x + zone.width - 360, zone.y + zone.height - 316);
    await sleep(1600);
    await js("study.action('restore')");
    await js('study.toggleContext()');
    const elapsed = await js("const stopAt=study.elapsed();document.querySelector('#interrupt').click();stopAt");
    await js("study.setState('processing')");
    await sleep(1100);
    await js("study.setState('dormant')");
    const [code] = await finished;
    assert.equal(code, 0);
    const pixels = invoke(['-i', raw, '-vf', `crop=4:4:${marker.x - rect.x}:${marker.y - rect.y},scale=1:1`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']);
    let frame = -1;
    for (let i = 0; i < pixels.length; i += 3) if (pixels[i] > 170 && pixels[i + 1] < 95 && pixels[i + 2] > 155) { frame = i / 3; break; }
    assert.ok(frame >= 0, 'Fixture synchronization mark must be present in the recorded desktop');
    const { fixtureSamples, rate } = await import(pathToFileURL(path.join(__dirname, 'fixture.js')));
    const loop = fixtureSamples(), audio = Buffer.alloc(18 * rate * 2);
    const start = Math.round(frame / fps * rate);
    const played = Math.round(elapsed * rate);
    for (let i = 0; i < played && (start + i) * 2 < audio.length; i++) audio.writeInt16LE(Math.round(loop[i % loop.length] * 32767), (start + i) * 2);
    const pcm = path.join(dir, variant + '-audio.pcm');
    fs.writeFileSync(pcm, audio);
    invoke(['-y', '-i', raw, '-f', 's16le', '-ar', String(rate), '-ac', '1', '-i', pcm, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', '-shortest', path.join(dir, variant + '.mp4')]);
    console.log(variant, 'recorded 18 s; fixture sync frame', frame, 'at', fps, 'fps; renderer PID', wc.getOSProcessId());
  } finally {
    if (child.exitCode === null) child.kill();
    backdrop.destroy();
  }
};
