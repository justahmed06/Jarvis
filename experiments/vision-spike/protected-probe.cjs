// Windows-only, offline probe for the protected-window picker stall (PR #9 re-review, finding 2).
// A synthetic content-protected window runs in a separate Electron process. The probe times
// native display and window enumeration with the production capture configuration, then runs
// the production VisionController picker. It prints only counts, timings and states: no window
// titles, handles or pixels, and it never connects to a provider.
//
//   npm.cmd run build:desktop
//   node_modules\.bin\electron.cmd experiments/vision-spike/protected-probe.cjs [--unprotected] [--windows]
const { app, BrowserWindow, desktopCapturer, powerMonitor, screen } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path');

const TITLE = 'Jarvis Synthetic Protected Fixture';
const FIXTURE = 'data:text/html,' + encodeURIComponent(`<title>${TITLE}</title>
  <body style="margin:0;background:#1d7f6e;color:#fff;font:40px sans-serif;display:grid;place-items:center">Orbit 8352 • TEST</body>`);

if (process.argv.includes('--child')) {
  app.whenReady().then(async () => {
    const { x, y } = screen.getPrimaryDisplay().workArea;
    const win = new BrowserWindow({ x: x + 360, y: y + 80, width: 420, height: 260, show: false, skipTaskbar: true, title: TITLE });
    if (!process.argv.includes('--unprotected')) win.setContentProtection(true);
    await win.loadURL(FIXTURE);
    win.showInactive();
    await win.webContents.executeJavaScript('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r())))');
    process.stdout.write(`ready ${win.isContentProtected()}\n`);
  });
  app.on('window-all-closed', () => {});
} else {
  const { VisionController } = require('../../dist/desktop-main/vision.cjs');
  const { configureWindowsCapture } = require('../../dist/desktop-main/window-protection.cjs');
  configureWindowsCapture(app.commandLine);
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    const report = { platform: process.platform, displays: screen.getAllDisplays().length, protectedFixture: !process.argv.includes('--unprotected') };
    if (!['active', 'idle'].includes(powerMonitor.getSystemIdleState(1))) throw new Error('desktop must be unlocked');
    const child = spawn(process.execPath, [__filename, '--child', ...process.argv.filter(a => a === '--unprotected')],
      { stdio: ['ignore', 'pipe', 'inherit'] });
    try {
      report.childProtected = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('fixture did not start')), 20_000);
        child.stdout.on('data', data => {
          const match = /ready (true|false)/.exec(String(data));
          if (match) { clearTimeout(timer); resolve(match[1] === 'true'); }
        });
      });
      await new Promise(resolve => setTimeout(resolve, 500));
      // Longest gap between 5 ms main-process timer ticks: the event-loop block.
      let block = 0;
      let tick = performance.now();
      setInterval(() => { const now = performance.now(); block = Math.max(block, now - tick); tick = now; }, 5).unref();
      const measured = async work => {
        await new Promise(resolve => setTimeout(resolve, 20));
        block = 0;
        tick = performance.now();
        const started = performance.now();
        const result = await work();
        return { ...result, ms: Math.round(performance.now() - started), maxBlockMs: Math.round(Math.max(block, performance.now() - tick)) };
      };
      const timed = types => measured(async () => {
        try {
          const sources = await desktopCapturer.getSources({ types, thumbnailSize: { width: 320, height: 180 }, fetchWindowIcons: false });
          const fixture = sources.find(source => source.name === TITLE);
          return { count: sources.length, fixtureListed: Boolean(fixture), fixtureThumbnailEmpty: fixture ? fixture.thumbnail.isEmpty() : null };
        } catch (error) {
          return { error: error.constructor.name };
        }
      });
      report.native = [];
      for (let round = 1; round <= 3; round++) {
        report.native.push({ round, screen: await timed(['screen']), window: await timed(['window']) });
      }
      const vision = new VisionController({
        listSources: options => desktopCapturer.getSources({ ...options, fetchWindowIcons: false }),
        excludedIds: () => [], protect() {}, changed() {},
        settle: () => new Promise(resolve => setTimeout(resolve, 300)),
        yieldToVoice: () => new Promise(resolve => setTimeout(resolve, 1)),
        send() { throw new Error('Network disabled'); },
        // Production is display-only. --windows replays the pre-beta picker for comparison.
        windowCapture: () => process.argv.includes('--windows'),
      });
      vision.setSession(1);
      report.picker = [];
      for (let round = 1; round <= 3; round++) {
        const started = performance.now();
        let offered = [];
        try { offered = await vision.list(); } catch { /* status says why */ }
        const listMs = Math.round(performance.now() - started);
        const status = vision.status;
        const entry = { round, listMs, state: status.state, message: status.message ?? null,
          screens: offered.filter(s => s.kind === 'screen').length, windows: offered.filter(s => s.kind === 'window').length };
        const screenOffer = offered.find(s => s.kind === 'screen');
        if (screenOffer) {
          const captureStarted = performance.now();
          await vision.capture(screenOffer.token);
          entry.screenCapture = { ms: Math.round(performance.now() - captureStarted), state: vision.status.state, message: vision.status.message ?? null };
          vision.cancel();
        }
        report.picker.push(entry);
        // Let any abandoned native request settle before the next round.
        await new Promise(resolve => setTimeout(resolve, 6_000));
      }
    } finally {
      child.kill();
    }
    console.log(JSON.stringify(report, null, 2));
    app.exit(0);
  }).catch(error => { console.error(error.message); app.exit(1); });
}
