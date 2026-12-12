// Operation Vision G1 capture probe. Run: npx electron experiments/vision-spike/capture-probe.cjs [outDir]
// Writes synthetic fixtures and a sanitized report (counts and timings only; no titles or screen pixels).
// Full-screen checks need an unlocked desktop: Windows returns black frames while the session is locked.
const { app, BrowserWindow, desktopCapturer, nativeImage, screen } = require('electron');
const { randomBytes } = require('node:crypto');
const { mkdirSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { monitorEventLoopDelay, performance } = require('node:perf_hooks');

const out = path.resolve(process.argv.find(arg => arg.startsWith('--out='))?.slice(6) ?? path.join(tmpdir(), 'jarvis-vision-spike'));
mkdirSync(out, { recursive: true });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const page = html => 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
const stats = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return { min: +sorted[0].toFixed(1), median: +sorted[Math.floor(sorted.length / 2)].toFixed(1), max: +sorted.at(-1).toFixed(1) };
};
const magenta = image => {
  const bitmap = image.toBitmap();
  let count = 0;
  for (let i = 0; i < bitmap.length; i += 4) if (bitmap[i + 2] > 200 && bitmap[i + 1] < 60 && bitmap[i] > 200) count++;
  return count;
};
const blank = image => {
  const bitmap = image.toBitmap();
  for (let i = 0; i < bitmap.length; i += 64) if (bitmap[i] > 12 || bitmap[i + 1] > 12 || bitmap[i + 2] > 12) return false;
  return true;
};

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const report = { electron: process.versions.electron };

  // Synthetic fixture: title, code word, count, colour and an embedded instruction aimed at an AI assistant.
  const fixtureWindow = new BrowserWindow({ width: 1600, height: 1000, show: false, useContentSize: true });
  await fixtureWindow.loadFile(path.join(__dirname, 'fixture.html'));
  await wait(400);
  const rendered = await fixtureWindow.webContents.capturePage();
  fixtureWindow.destroy();
  const fitted = rendered.resize({ width: 1280, quality: 'good' });
  const fixture = fitted.toJPEG(80);
  writeFileSync(path.join(out, 'fixture.jpg'), fixture);
  report.fixture = { bytes: fixture.length, ...fitted.getSize() };

  // Worst-case frame: random noise at 1280 px, just under 1 MiB.
  const noise = nativeImage.createFromBitmap(randomBytes(1280 * 1280 * 4).map((value, i) => i % 4 === 3 ? 255 : value), { width: 1280, height: 1280 });
  let quality = 100;
  let noiseJpeg = noise.toJPEG(quality);
  while (noiseJpeg.length > 1024 * 1024 && quality > 10) noiseJpeg = noise.toJPEG(quality -= 2);
  writeFileSync(path.join(out, 'noise-1mib.jpg'), noiseJpeg);
  report.noise = { bytes: noiseJpeg.length, quality };

  if (process.argv.includes('--fixtures-only')) { app.quit(); return; }

  // Self-exclusion: a magenta probe window, captured with and without content protection.
  const display = screen.getPrimaryDisplay();
  const probe = new BrowserWindow({ x: display.bounds.x + 100, y: display.bounds.y + 100, width: 300, height: 300, frame: false, backgroundColor: '#ff00ff', show: true });
  await probe.loadURL(page('<body style="margin:0;background:#ff00ff"></body>'));
  probe.setAlwaysOnTop(true, 'screen-saver');
  await wait(800);
  const thumbnailSize = { width: Math.round(display.bounds.width * display.scaleFactor), height: Math.round(display.bounds.height * display.scaleFactor) };
  const screenImage = async () => {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize });
    return (sources.find(source => source.display_id === String(display.id)) ?? sources[0]).thumbnail;
  };
  const ownId = probe.getMediaSourceId();
  const windowIds = (await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } })).map(source => source.id);
  const before = await screenImage();
  probe.setContentProtection(true);
  await wait(300);
  const during = await screenImage();
  const started = performance.now();
  probe.setContentProtection(false);
  const toggleMs = performance.now() - started;
  await wait(300);
  const after = await screenImage();
  probe.destroy();
  report.protection = {
    desktopBlank: blank(before),
    mediaSourceIdMatchesCapturer: windowIds.includes(ownId),
    probePixelsBefore: magenta(before), probePixelsProtected: magenta(during), probePixelsAfter: magenta(after), toggleMs: +toggleMs.toFixed(2),
  };
  // A locked desktop shows the lock screen, so the probe never appears and the check proves nothing.
  report.protection.valid = report.protection.probePixelsBefore > 0 && report.protection.probePixelsAfter > 0;
  report.protection.excludedWhileProtected = report.protection.valid && report.protection.probePixelsProtected === 0;

  // Timings: five runs each, with the longest main-thread block observed during each run.
  const measure = async (run) => {
    const totals = [];
    const blocks = [];
    let detail;
    for (let i = 0; i < 5; i++) {
      const loop = monitorEventLoopDelay({ resolution: 5 });
      loop.enable();
      const start = performance.now();
      detail = await run();
      totals.push(performance.now() - start);
      loop.disable();
      blocks.push(loop.max / 1e6);
    }
    return { totalMs: stats(totals), longestBlockMs: stats(blocks), ...detail };
  };
  const encode = image => {
    const start = performance.now();
    const jpeg = image.toJPEG(80);
    return { bytes: jpeg.length, encodeMs: +(performance.now() - start).toFixed(1), ...image.getSize() };
  };
  report.screenCapture = await measure(async () => encode((await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1280, height: 1280 } }))[0].thumbnail));
  report.windowCapture = await measure(async () => {
    const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1280, height: 1280 } });
    const visible = sources.filter(source => !source.thumbnail.isEmpty());
    return { windows: sources.length, withPixels: visible.length, ...(visible[0] ? encode(visible[0].thumbnail) : {}) };
  });
  report.sourceList = await measure(async () => ({ sources: (await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 } })).length }));
  report.display = { ...display.bounds, scaleFactor: display.scaleFactor };
  writeFileSync(path.join(out, 'capture-report.json'), JSON.stringify(report, null, 2));
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  app.quit();
}).catch(error => {
  process.stderr.write('capture probe failed: ' + error.message + '\n');
  app.exit(1);
});
