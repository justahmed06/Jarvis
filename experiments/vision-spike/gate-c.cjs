// Interactive Windows-only timing and exclusion check. No network, titles or pixel output.
const { app, BrowserWindow, BaseWindow, desktopCapturer, nativeImage, powerMonitor, screen } = require('electron');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const { VisionController } = require('../../dist/desktop-main/vision.cjs');
const { configureWindowsCapture, WindowProtection } = require('../../dist/desktop-main/window-protection.cjs');
const assert = require('node:assert/strict');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
configureWindowsCapture(app.commandLine);
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  assert.equal(screen.getAllDisplays().length, 1, 'use one unobstructed screen');
  const desktop = screen.getPrimaryDisplay();
  const unlocked = () => ['active', 'idle'].includes(powerMonitor.getSystemIdleState(1));
  assert.ok(unlocked(), 'desktop must be unlocked');
  const host = new BrowserWindow({ width: 160, height: 160, x: desktop.bounds.x + 50, y: desktop.bounds.y + 50,
    frame: false, backgroundColor: '#ff00ff', show: false, skipTaskbar: true });
  host.setAlwaysOnTop(true);
  host.showInactive();
  const target = new BrowserWindow({ width: 400, height: 260, x: desktop.bounds.x + 240, y: desktop.bounds.y + 60,
    backgroundColor: '#1d7f6e', title: 'Synthetic Vision Target', show: false, skipTaskbar: true });
  target.showInactive();
  let phase = 'other';
  let phases = {};
  let last = performance.now();
  const tick = () => {
    const now = performance.now();
    phases[phase] = Math.max(phases[phase] || 0, Math.ceil(now - last));
    last = now;
  };
  setInterval(tick, 5).unref();
  const listSources = async options => {
    tick();
    phase = options.types[0] + options.thumbnailSize.width;
    try { return await desktopCapturer.getSources({ ...options, fetchWindowIcons: false }); }
    finally { tick(); phase = 'encode'; }
  };
  const windows = async () => (await listSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } })).length;
  const extra = [];
  if (process.argv.includes('--thirty')) {
    const count = await windows();
    for (let i = count; i < 30; i++) {
      const win = new BaseWindow({ x: desktop.bounds.x + 250, y: desktop.bounds.y + 350,
        width: 140, height: 90, show: false, skipTaskbar: true, backgroundColor: '#20242a' });
      win.showInactive();
      extra.push(win);
    }
  }
  const protection = new WindowProtection();
  const vision = new VisionController({
    listSources, excludedIds: () => [host.getMediaSourceId()],
    protect: enabled => enabled ? protection.enable([host]) : protection.restore(),
    settle: () => wait(300), yieldToVoice: () => wait(1),
    changed() {}, send() { throw Error('Network disabled'); },
    windowCapture: () => true, // benchmark only: production shares displays only
  });
  powerMonitor.on('lock-screen', () => vision.setLocked(true));
  vision.setSession(1);
  const marker = image => {
    const { width, height } = image.getSize();
    const { x, y } = host.getBounds();
    const cx = Math.round((x + 80 - desktop.bounds.x) * width / desktop.bounds.width);
    const cy = Math.round((y + 80 - desktop.bounds.y) * height / desktop.bounds.height);
    const bitmap = image.toBitmap();
    let count = 0;
    for (let row = cy - 8; row < cy + 8; row++) for (let col = cx - 8; col < cx + 8; col++) {
      const i = (row * width + col) * 4;
      if (bitmap[i] > 200 && bitmap[i + 1] < 60 && bitmap[i + 2] > 200) count++;
    }
    return count;
  };
  const sample = async () => {
    await wait(300);
    assert.ok(unlocked());
    return marker((await listSources({ types: ['screen'], thumbnailSize: { width: 1280, height: 1280 } }))[0].thumbnail);
  };
  await wait(500); // Allow the synthetic windows to paint before sampling.
  const count = await windows();
  let passed = true;
  for (let i = 1; i <= 3; i++) {
    const before = await sample();
    const metrics = { round: i, windows: count, before };
    tick(); phases = {}; phase = 'other';
    const monitor = monitorEventLoopDelay({ resolution: 5 });
    monitor.enable();
    await wait(25);
    for (const kind of ['window', 'screen']) {
      assert.ok(unlocked());
      const listStart = performance.now();
      const sources = await vision.list();
      metrics[kind + 'ListMs'] = Math.round(performance.now() - listStart);
      const source = sources.find(s => s.kind === kind && (kind === 'screen' || s.name === 'Synthetic Vision Target'));
      assert.ok(source, 'synthetic target unavailable');
      const start = performance.now();
      await vision.capture(source.token);
      metrics[kind + 'Ms'] = Math.round(performance.now() - start);
      assert.equal(vision.status.state, 'review');
      tick(); phase = 'probe';
      if (kind === 'screen') metrics.during = marker(nativeImage.createFromDataURL(vision.preview(vision.status.revision)));
      vision.cancel();
    }
    await wait(25);
    monitor.disable();
    metrics.maxBlockMs = monitor.max / 1e6;
    metrics.phases = { ...phases };
    metrics.after = await sample();
    console.log(JSON.stringify(metrics));
    passed &&= metrics.before > 240 && metrics.during === 0 && metrics.after > 240 &&
      metrics.maxBlockMs <= 120 && metrics.screenMs <= 1000 && metrics.windowMs <= 1500;
  }
  app.exit(passed ? 0 : 1);
}).catch(error => { console.error('Gate C failed', error.name, error.stack?.split('\n')[1]); app.exit(1); });
