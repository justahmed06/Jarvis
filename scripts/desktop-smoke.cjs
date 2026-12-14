const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { app, BaseWindow, BrowserWindow, ipcMain, nativeImage, powerMonitor, webContents } = require('electron');
const { monitorEventLoopDelay } = require('node:perf_hooks');

const desktopBuild = path.resolve(process.env.JARVIS_SMOKE_BUILD || 'dist');
if (process.env.JARVIS_SMOKE_SECONDARY_PROFILE) {
  app.setPath('userData', process.env.JARVIS_SMOKE_SECONDARY_PROFILE);
  require(path.join(desktopBuild, 'desktop-main/main.cjs'));
  return;
}

// Test-host injection only. Exercise the production session, IPC and Web Audio code
// with Chromium's synthetic microphone and a socket-free provider transport.
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const liveConfig = require(path.join(desktopBuild, 'desktop-main/live-config.cjs'));
liveConfig.readLiveConfig = () => ({ model: 'gemini-smoke', key: 'fixture', voice: 'Charon', personality: '', captions: true });
const live = require(path.join(desktopBuild, 'desktop-main/live-session.cjs'));
const fixture = { connects: 0, closes: 0, micPackets: 0, video: [] };
live.LiveVoiceSession = class extends live.LiveVoiceSession {
  constructor(_config, emit) {
    super({ model: 'gemini-smoke', key: 'fixture', voice: 'Charon', personality: '' }, emit, async (_key, params) => {
      fixture.connects++;
      fixture.settings = params.config;
      fixture.toolConfigs.push(Boolean(params.config.tools));
      fixture.receive = params.callbacks.onmessage;
      fixture.receive({ setupComplete: {} });
      return {
        close() { fixture.closes++; },
        sendRealtimeInput(input) {
          if (input.audio) fixture.micPackets++;
          if (input.video) fixture.video.push(input.video);
        },
        sendToolResponse(input) { fixture.toolResponses.push(...input.functionResponses); },
      };
    });
  }
};

// Operation Execution test doubles: the lifecycle smoke never shows a real approval dialog
// or launches a real application. Main calls both exports at runtime, so they can be replaced here.
const execution = require(path.join(desktopBuild, 'desktop-main/execution.cjs'));
const windowsLaunch = require(path.join(desktopBuild, 'desktop-main/windows-launch.cjs'));
const realShowApproval = execution.showApproval;
const realNativeOps = windowsLaunch.createNativeOps;
Object.assign(fixture, { toolConfigs: [], toolResponses: [], approvals: [], spawns: [], observed: [] });
const fakeShowApproval = (...args) => new Promise(resolve => {
  const [request, signal] = args.slice(-2);
  fixture.approvals.push({ request, signal, answer: resolve });
  signal.addEventListener('abort', () => resolve(false), { once: true });
});
execution.showApproval = fakeShowApproval;
windowsLaunch.createNativeOps = () => ({
  resolve: async entry => {
    // Review P1-01: the smoke can hold catalog resolution to widen the window between Start and connect.
    if (fixture.holdResolve) { fixture.resolveWaiting = true; await fixture.holdResolve; }
    return { app: entry.id, file: `C:\\Fixture\\${entry.id}.exe`, args: [], location: `C:\\Fixture\\${entry.id}.exe` };
  },
  observe: async () => fixture.observed.length ? fixture.observed.shift() : [],
  spawn: async target => { fixture.spawns.push(target); return true; },
  elevation: async () => 'standard',
});

const appearanceBenchmark = process.env.JARVIS_APPEARANCE_BENCHMARK;
const benchmarkVisibility = appearanceBenchmark && process.env.JARVIS_BENCHMARK_CONTROL_VISIBILITY === '1';
const audioTracePath = process.env.JARVIS_AUDIO_TRACE;
const replayStallMs = Number(process.env.JARVIS_AUDIO_REPLAY_STALL_MS ?? 0);
const replayThread = process.env.JARVIS_AUDIO_REPLAY_THREAD ?? 'renderer';
const replayAfterMoves = process.env.JARVIS_AUDIO_REPLAY_AFTER_MOVES === '1';
const nativeTransfers = !audioTracePath || process.env.JARVIS_AUDIO_SKIP_TRANSFERS !== '1';
const mainTrace = [];
const mainMark = (event, ...details) => {
  if (audioTracePath) mainTrace.push([performance.timeOrigin + performance.now(), event, ...details]);
};
if (audioTracePath) {
  assert.equal(process.env.JARVIS_SPIKE_SMOKE, 'integrated');
  assert.ok(Number.isInteger(replayStallMs) && replayStallMs >= 0 && replayStallMs <= 1000);
  assert.ok(['main', 'renderer'].includes(replayThread));
  const { WindowPresentation } = require(path.join(desktopBuild, 'desktop-main/presentation.cjs'));
  const originalSwitch = WindowPresentation.prototype.switchTo;
  WindowPresentation.prototype.switchTo = function(mode) {
    mainMark('transfer-start', this.mode, mode);
    try { return originalSwitch.call(this, mode); }
    finally { mainMark('transfer-end', mode); }
  };
  let lastTick = performance.now();
  setInterval(() => {
    const now = performance.now();
    const delay = now - lastTick;
    if (delay > 35) mainMark('main-tick-gap', delay);
    lastTick = now;
  }, 10).unref();
}
const cockpitFixturePaths = new Set(appearanceBenchmark ? [] : ['/index.html', '/settings.html']);
let observeInitialError = !appearanceBenchmark;
let observePanelError = !appearanceBenchmark;
app.on('web-contents-created', (_event, contents) => {
  const send = contents.send.bind(contents);
  contents.send = (channel, ...args) => {
    if (observeInitialError && channel === 'cockpit:changed' && contents.getURL() === 'jarvis://desktop/index.html') return;
    if (observePanelError && channel === 'cockpit:changed' && contents.getURL() === 'jarvis://desktop/settings.html') return;
    if (benchmarkVisibility && channel === 'cockpit:changed' && contents.getURL() === origin) {
      return send(channel, { ...args[0], visible: true });
    }
    return send(channel, ...args);
  };
});
const registerIpc = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, handler) => registerIpc(channel, (event, ...args) => {
  if (channel === 'cockpit:get' && cockpitFixturePaths.delete(new URL(event.senderFrame.url).pathname)) {
    throw new Error('Synthetic initial cockpit fetch failure');
  }
  if (benchmarkVisibility && channel === 'cockpit:get' && event.senderFrame.url === origin) {
    return { ...handler(event, ...args), visible: true };
  }
  if (audioTracePath && (channel === 'cockpit:presentation' || channel === 'voice:audio')) {
    mainMark('ipc-received', channel);
    try { return handler(event, ...args); }
    finally { mainMark('ipc-returned', channel); }
  }
  return handler(event, ...args);
});

const profile = mkdtempSync(path.join(tmpdir(), 'jarvis-desktop-smoke-'));
app.setPath('userData', profile);
const origin = 'jarvis://desktop/index.html';
const findHost = title => BaseWindow.getAllWindows().find(window => window.getTitle() === title);

// Sanitized lifecycle trace for failure analysis: window roles, native events, Vision
// states and the app's fixed status strings. Never window titles, file names or pixels.
let visionStartedAt = Date.now();
const lifecycle = [];
const lifecycleStart = performance.now();
const lifecycleNow = () => Math.round(performance.now() - lifecycleStart);
const note = (...entry) => {
  lifecycle.push([lifecycleNow(), ...entry]);
  if (lifecycle.length > 400) lifecycle.shift();
};
const traced = new WeakSet();
function traceHost(host, role) {
  if (!host || traced.has(host)) return;
  traced.add(host);
  for (const event of ['restore', 'hide', 'show']) host.on(event, () => note(role, event));
  // Seconds since the last OS-level keyboard or mouse input. Zero at a minimize the
  // smoke did not request points to real input on the desktop, not to Jarvis.
  host.on('minimize', () => note(role, 'minimize', 'input-idle-s', powerMonitor.getSystemIdleTime()));
}
function requestMinimize(host, role) {
  note('smoke', 'minimize', role);
  host.minimize();
}
// Minimize events that the smoke did not request in the preceding second. Another
// process acting on the desktop (a user, an automation agent) is the only source.
function unrequestedMinimizes(since = 0) {
  return lifecycle.filter(([at, role, event]) => at >= since && event === 'minimize' && role !== 'smoke'
    && !lifecycle.some(([requested, actor, action, target]) => actor === 'smoke' && action === 'minimize'
      && target === role && requested <= at && at - requested <= 1000)).length;
}

// AC7: look for any file written during Vision that holds image bytes Jarvis captured.
// Reports counts only. Other applications may write their own images to the temp folder.
const captureNeedles = [];
function rememberCapture(jpeg) {
  if (jpeg.length >= 256) captureNeedles.push(Buffer.from(jpeg.subarray(Math.floor(jpeg.length / 2), Math.floor(jpeg.length / 2) + 64)));
}
function scanForCaptureCopies(sinceMs) {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const result = { scanned: 0, profileImages: 0, otherImages: 0, captureCopies: 0 };
  const scanStarted = performance.now();
  const seen = new Set();
  const visit = (dir, depth) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        // The protected fixture is another process's Chromium profile. It never
        // receives captures, and reading it synchronously stalls main and voice.
        if (depth < 6 && entry.name !== 'node_modules' && !entry.name.startsWith('jarvis-protected-fixture-')) visit(file, depth + 1);
        continue;
      }
      if (!entry.isFile() || seen.has(file)) continue;
      seen.add(file);
      let stat;
      try { stat = statSync(file); } catch { continue; }
      if (stat.mtimeMs < sinceMs || stat.size > 16 * 1024 * 1024) continue;
      let bytes;
      try { bytes = readFileSync(file); } catch { continue; }
      result.scanned++;
      const image = /\.(jpe?g|png|bmp|webp|gif)$/i.test(entry.name)
        || (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) || bytes.subarray(0, 8).equals(png);
      if (image) result[file.startsWith(profile) ? 'profileImages' : 'otherImages']++;
      if (captureNeedles.some(needle => bytes.includes(needle))) result.captureCopies++;
    }
  };
  visit(tmpdir(), 0);
  if (!profile.startsWith(tmpdir())) visit(profile, 0);
  result.scanMs = Math.round(performance.now() - scanStarted);
  return result;
}
const displayMediaHandlers = new WeakMap();
const permissionChecks = new WeakMap();
const permissionRequests = new WeakMap();
app.on('session-created', (desktopSession) => {
  const serve = desktopSession.protocol.handle.bind(desktopSession.protocol);
  desktopSession.protocol.handle = (scheme, handler) => serve(scheme, async (request) => {
    const response = await handler(request);
    if (scheme !== 'jarvis' || !response.ok || !/\/assets\/index-[\w-]+\.js$/.test(request.url)) return response;
    const trace = audioTracePath ? `
      window.audioStressTrace = [];
      window.__audioStress = (event, ...details) => {
        window.audioStressTrace.push([performance.timeOrigin + performance.now(), event, ...details]);
      };
      let stressLastTick = performance.now();
      setInterval(() => {
        const now = performance.now();
        const delay = now - stressLastTick;
        if (delay > 35) window.__audioStress('renderer-tick-gap', delay);
        stressLastTick = now;
      }, 10);
    ` : '';
    return new Response(trace + `
      const originalMatchMedia = window.matchMedia.bind(window);
      window.fixtureMotion = new EventTarget();
      window.fixtureMotion.matches = ${!appearanceBenchmark};
      window.matchMedia = query => query === '(prefers-reduced-motion: reduce)'
        ? window.fixtureMotion : originalMatchMedia(query);
    \n` + await response.text(), { status: response.status, headers: response.headers });
  });
  const register = desktopSession.setDisplayMediaRequestHandler.bind(desktopSession);
  desktopSession.setDisplayMediaRequestHandler = (handler, options) => {
    displayMediaHandlers.set(desktopSession, handler);
    return register(handler, options);
  };
  const check = desktopSession.setPermissionCheckHandler.bind(desktopSession);
  desktopSession.setPermissionCheckHandler = (handler) => {
    permissionChecks.set(desktopSession, handler);
    return check(handler);
  };
  const request = desktopSession.setPermissionRequestHandler.bind(desktopSession);
  desktopSession.setPermissionRequestHandler = (handler) => {
    permissionRequests.set(desktopSession, handler);
    return request(handler);
  };
});
const timeout = setTimeout(() => {
  console.error('Desktop smoke timed out');
  app.exit(1);
}, appearanceBenchmark ? 360_000 : 90_000); // Harness watchdog only; CI also runs the native Execution probe.

// Let the test observe asynchronous native close events before Electron exits.
let verified = false;
app.on('before-quit', event => { if (!verified) event.preventDefault(); });
// Count every native source request by kind. The December beta must never ask for windows.
const { desktopCapturer } = require('electron');
const nativeSourceCalls = { screen: 0, window: 0, other: 0 };
const nativeGetSources = desktopCapturer.getSources.bind(desktopCapturer);
desktopCapturer.getSources = options => {
  for (const type of options.types) nativeSourceCalls[type in nativeSourceCalls ? type : 'other']++;
  return nativeGetSources(options);
};
assert.notEqual(desktopCapturer.getSources, nativeGetSources, 'native source requests are observable');
require(path.join(desktopBuild, 'desktop-main/main.cjs'));

async function smoke() {
  await until(() => findHost('Jarvis Command Center')?.isVisible(), 'Command Center is visible');
  const window = findHost('Jarvis Command Center');
  console.log('Windows desktop state', powerMonitor.getSystemIdleState(1));
  const contents = webContents.getAllWebContents().find(contents => contents.getURL() === origin);
  assert.equal(contents.getURL(), origin);
  assert.equal(contents.getLastWebPreferences().sandbox, true);
  assert.equal(contents.getLastWebPreferences().contextIsolation, true);
  assert.equal(contents.getLastWebPreferences().nodeIntegration, false);
  assert.deepEqual(await contents.executeJavaScript('[typeof require, typeof process]'), ['undefined', 'undefined']);
  assert.equal(await contents.executeJavaScript("document.querySelector('.appearance-control select').value"), 'aura');
  const legacyLayout = audioTracePath && await contents.executeJavaScript("!document.querySelector('.motion-control')");
  if (!legacyLayout) assert.equal(await contents.executeJavaScript("document.querySelector('#live-context').hidden"), true);
  assert.deepEqual(await contents.executeJavaScript('Object.keys(window.jarvisDesktop)'), [
    'getCockpit', 'saveAppearance', 'saveMotion', 'useDefaultMicrophone', 'reportPanelStatus', 'onCockpit',
    'setPresentation', 'setCompanionExpanded', 'setCompanionPinned', 'closeCompanion', 'openSettings', 'captureReady',
    'getSessionStatus', 'startVoice', 'stopVoice', 'muteVoice', 'interruptVoice', 'sendVoiceAudio', 'onVoiceEvent',
    'listVisionSources', 'captureVision', 'visionPreviewReady', 'shareVision', 'cancelVision', 'clearVision', 'getVisionPreview', 'concealVision',
    'cancelAction', 'clearActionHistory',
  ]);
  await until(() => contents.executeJavaScript(
    "document.querySelector('[role=alert]')?.textContent === 'Desktop status unavailable.'",
  ), 'primary displays initial fetch failure');
  observeInitialError = false;
  if (!legacyLayout) {
    assert.equal(await contents.executeJavaScript(`document.querySelector('.orb canvas').dataset.motion`), 'reduced');
    await contents.executeJavaScript(`document.querySelector('.motion-control').click()`);
    await until(() => contents.executeJavaScript(`document.querySelector('.orb canvas').dataset.motion === 'active'`),
      'explicit animation preference enables motion');
  }
  await contents.executeJavaScript(`
    window.fixtureMotion.matches = false;
    window.fixtureMotion.dispatchEvent(new Event('change'));
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange'));
    undefined
  `);
  await selectAppearance(contents, 'stark');
  await until(() => contents.executeJavaScript("document.querySelector('.orb').dataset.appearance === 'stark'"), 'Stark selection applied');
  await selectAppearance(contents, 'aura');
  await until(() => contents.executeJavaScript("document.querySelector('.orb').dataset.appearance === 'aura'"), 'Aura selection applied');
  await contents.executeJavaScript("window.jarvisDesktop.setPresentation('companion')");
  await until(() => contents.executeJavaScript(
    "!document.querySelector('[role=alert]') && document.querySelector('h1')?.textContent === 'Jarvis Companion'",
  ), 'primary clears error after accepted snapshot');
  const idleFrame = await contents.executeJavaScript("document.querySelector('.orb canvas').toDataURL()");
  await until(async () => (await contents.executeJavaScript("document.querySelector('.orb canvas').toDataURL()")) !== idleFrame, 'visible idle orb breathes');
  await contents.executeJavaScript(`
    window.fixtureHiddenDraws = 0;
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect = function(...args) {
      if (this.canvas.closest('.orb') && document.hidden) window.fixtureHiddenDraws++;
      return clear.apply(this, args);
    };
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    undefined
  `);
  const hiddenFrame = await contents.executeJavaScript("document.querySelector('.orb canvas').toDataURL()");
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.equal(await contents.executeJavaScript("document.querySelector('.orb canvas').toDataURL()"), hiddenFrame, 'hidden orb stops painting');
  assert.equal(await contents.executeJavaScript('window.fixtureHiddenDraws'), 0, 'no hidden canvas draws');
  await contents.executeJavaScript("delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); undefined");
  const companion = findHost('Jarvis Companion');
  assert.ok(companion.isVisible() && !window.isVisible(), 'only the Companion shell is visible');
  assert.ok(Math.abs(companion.getContentBounds().y - companion.getBounds().y) <= 1, 'Companion has no native title bar');
  assert.equal(companion.contentView.children[0].webContents, contents, 'Companion owns the same WebContents');
  assert.equal(companion.isAlwaysOnTop(), false);
  assert.ok(window.isMinimizable() && window.isMaximizable() && window.isClosable(), 'Command Center retains native controls');
  assert.equal(await contents.executeJavaScript(`getComputedStyle(document.querySelector('.companion-header'))
    .getPropertyValue('app-region').trim() === 'drag'`), true);
  companion.focus();
  const restore = await contents.executeJavaScript(`
    (() => {
      const button = document.querySelector('button[aria-label="Command Center"]');
      const bounds = button.getBoundingClientRect();
      return { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) };
    })()
  `);
  contents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...restore });
  contents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...restore });
  await until(() => contents.executeJavaScript("document.querySelector('h1')?.textContent === 'Command Center'"), 'Companion control restores Command Center');
  traceHost(window, 'command');
  requestMinimize(window, 'command');
  await until(async () => (await contents.executeJavaScript('jarvisDesktop.getCockpit()')).visible === false
    && contents.executeJavaScript("document.querySelector('.orb canvas').dataset.animate === 'false'"), 'native minimize suspends the visual');
  const minimized = await contents.executeJavaScript("document.querySelector('.orb canvas').toDataURL()");
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(await contents.executeJavaScript("document.querySelector('.orb canvas').toDataURL()"), minimized);
  window.restore();
  await until(async () => (await contents.executeJavaScript('jarvisDesktop.getCockpit()')).visible
    && contents.executeJavaScript("document.querySelector('.orb canvas').dataset.animate === 'true'"), 'restoring resumes animation');
  const initialStatus = await contents.executeJavaScript('window.jarvisDesktop.getSessionStatus()');
  assert.deepEqual(Object.keys(initialStatus).sort(), ['id', 'interruptions', 'model', 'muted', 'provider', 'turns', 'voice']);
  assert.equal(initialStatus.provider, 'disconnected');
  assert.equal(initialStatus.muted, true);
  assert.equal(await contents.executeJavaScript(`
    window.jarvisDesktop.sendVoiceAudio(1, new Uint8Array(2)).then(() => false, e => e.message.includes('request denied'))
  `), true);
  const micRequest = { isMainFrame: true, requestingUrl: origin };
  const checkPermission = permissionChecks.get(contents.session);
  const requestPermission = permissionRequests.get(contents.session);
  assert.equal(checkPermission(contents, 'media', 'jarvis://desktop', { ...micRequest, mediaType: 'audio' }), false);
  const idleGrants = [];
  requestPermission(contents, 'media', (grant) => idleGrants.push(grant), { ...micRequest, mediaTypes: ['audio'] });
  assert.deepEqual(idleGrants, [false], 'Microphone permission must be denied before Start');
  const idleMicResult = await contents.executeJavaScript(`navigator.mediaDevices.getUserMedia({ audio: true }).then(
    stream => { stream.getTracks().forEach(track => track.stop()); return 'granted'; },
    error => error.name
  )`);
  // A hosted runner without a microphone can reject before reaching the permission handler.
  assert.ok(['NotAllowedError', 'NotFoundError'].includes(idleMicResult), `Unexpected microphone result: ${idleMicResult}`);
  const workletName = readdirSync(path.join(__dirname, '../dist/desktop-renderer/assets'))
    .find((name) => /^capture\.worklet-.+\.js$/.test(name));
  assert.ok(workletName, 'The microphone worklet must be built');
  assert.equal(await contents.executeJavaScript(`(async () => {
    const context = new OfflineAudioContext(1, 1280, 16000);
    await context.audioWorklet.addModule(${JSON.stringify('/assets/' + workletName)});
    const node = new AudioWorkletNode(context, 'voice-capture');
    const tone = context.createOscillator();
    tone.connect(node);
    node.connect(context.destination);
    const captured = new Promise(resolve => { node.port.onmessage = ({ data }) => {
      resolve(data.samples.length === 640 && data.epoch === 0 && data.samples.some(value => Math.abs(value) > 0.5));
    }; });
    tone.start();
    await context.startRendering();
    return captured;
  })()`), true);
  assert.equal(await contents.executeJavaScript(`new Promise((resolve) => {
    const check = () => {
      if (document.querySelector('[role=status]')?.textContent === 'Ready to connect') resolve(true);
      else requestAnimationFrame(check);
    };
    check();
  })`), true);
  assert.equal(await contents.executeJavaScript(`
    window.jarvisDesktop.getSessionStatus({ extra: true }).then(() => false, e => e.message.includes('request denied'))
  `), true);
  // Chromium can reject on the permission check before reaching the display-media handler.
  const displayMediaHandler = displayMediaHandlers.get(contents.session);
  assert.equal(typeof displayMediaHandler, 'function');
  const callbackCalls = [];
  displayMediaHandler({
    frame: contents.mainFrame,
    securityOrigin: 'jarvis://desktop',
    videoRequested: true,
    audioRequested: false,
    userGesture: true,
  }, (...args) => callbackCalls.push(args));
  assert.deepEqual(callbackCalls, [[null]], 'The display-media handler must explicitly deny exactly once');

  const displayMediaResult = await contents.executeJavaScript(`(async () => {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      stream.getTracks().forEach((track) => track.stop());
      return 'Capture granted';
    } catch (error) {
      return error.name;
    }
  })()`, true);
  assert.ok(['NotAllowedError', 'AbortError'].includes(displayMediaResult), `Unexpected display capture result: ${displayMediaResult}`);
  assert.equal(await contents.executeJavaScript("window.open('https://example.invalid') === null"), true);
  const blockedNavigation = new Promise((resolve) => {
    contents.once('will-frame-navigate', (event) => resolve(event.defaultPrevented));
  });
  await contents.executeJavaScript("setTimeout(() => location.href = 'https://example.invalid', 0); undefined");
  assert.equal(await blockedNavigation, true);
  assert.equal(contents.getURL(), origin);

  const otherWindow = new BrowserWindow({
    show: false,
    webPreferences: {
      session: contents.session,
      preload: path.join(desktopBuild, 'desktop-main/preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  try {
    await otherWindow.loadURL(origin);
    assert.equal(await otherWindow.webContents.executeJavaScript(`
      window.jarvisDesktop.getSessionStatus().then(() => false, e => e.message.includes('request denied'))
    `), true);
    assert.equal(await otherWindow.webContents.executeJavaScript(`
      window.jarvisDesktop.startVoice().then(() => false, e => e.message.includes('request denied'))
    `), true);
    assert.equal(await otherWindow.webContents.executeJavaScript(`
      window.jarvisDesktop.saveAppearance('eclipse').then(() => false, e => e.message.includes('request denied'))
    `), true);
    assert.equal(await otherWindow.webContents.executeJavaScript(`
      window.jarvisDesktop.listVisionSources().then(() => false, e => e.message.includes('request denied'))
    `), true);
    assert.equal(await otherWindow.webContents.executeJavaScript(`
      window.jarvisDesktop.concealVision().then(() => false, e => e.message.includes('request denied'))
    `), true);
  } finally {
    otherWindow.destroy();
  }
  await smokeContinuity(window, contents, checkPermission);
  clearTimeout(timeout);
  verified = true;
  app.quit();
  console.log('Desktop smoke passed: isolated renderer, voice IPC validation, idle microphone denied, display capture denied, navigation and popups blocked');
}

async function until(condition, label, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!await condition()) {
    assert.ok(Date.now() < deadline, label);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

const selectAppearance = (contents, appearance) => contents.executeJavaScript(`(() => {
  const select = document.querySelector('.appearance-control select');
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, ${JSON.stringify(appearance)});
  select.dispatchEvent(new Event('change', { bubbles: true }));
})()`);

async function smokeContinuity(window, contents, checkPermission) {
  const study = process.env.JARVIS_SPIKE_SMOKE;
  const integrated = !study || study === 'integrated';
  const rendererPid = contents.getOSProcessId();
  const companion = findHost('Jarvis Companion');
  traceHost(window, 'command');
  traceHost(companion, 'companion');
  const initialBounds = window.getBounds();
  const snapshot = () => contents.executeJavaScript('window.jarvisDesktop.getCockpit()');
  const switchTo = mode => contents.executeJavaScript('window.jarvisDesktop.setPresentation(' + JSON.stringify(mode) + ')');
  const click = name => contents.executeJavaScript(
    'Array.from(document.querySelectorAll("button")).find(b => b.textContent.trim() === ' + JSON.stringify(name) + ').click()', true);
  const open = async () => {
    await contents.executeJavaScript('window.jarvisDesktop.openSettings()');
    return BrowserWindow.getAllWindows().find(w => w.getTitle() === 'Jarvis Control Panel');
  };
  assert.equal(await contents.executeJavaScript("window.jarvisDesktop.setPresentation('other').then(() => false, () => true)"), true);
  await contents.executeJavaScript(`
    window.fixtureStreams = [];
    window.fixtureStarts = 0;
    window.fixtureEnds = 0;
    window.fixtureStops = 0;
    window.fixtureEnumerations = 0;
    window.fixtureTimeline = [];
    const devices = navigator.mediaDevices;
    const enumerate = devices.enumerateDevices.bind(devices);
    devices.enumerateDevices = () => {
      window.fixtureEnumerations++;
      return enumerate();
    };
    const originalCapture = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async constraints => {
      const stream = await originalCapture(constraints);
      window.fixtureStreams.push(stream);
      return stream;
    };
    const originalSource = AudioContext.prototype.createBufferSource;
    AudioContext.prototype.createBufferSource = function() {
      const source = originalSource.call(this);
      const stop = source.stop.bind(source);
      source.stop = (...args) => { window.fixtureStops++; return stop(...args); };
      const start = source.start.bind(source);
      source.start = (when, ...args) => {
        window.fixtureStarts++;
        window.fixtureTimeline.push({ when, duration: source.buffer.duration });
        return start(when, ...args);
      };
      source.addEventListener('ended', () => window.fixtureEnds++);
      return source;
    }; undefined
  `);
  if (study) await contents.executeJavaScript(`
    // Exercise audio under active draw load even if the host occludes the
    // command window. The isolated native check covers real visibility.
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange'));
  `);
  await contents.executeJavaScript(`
    window.captureTrace = { phases: [], losses: [], delivered: 0, dropped: 0, maxAckMs: 0,
      produced: 0, flushed: 0, gaps: 0, lastSeq: undefined, reports: [] };
    const trace = window.captureTrace;
    const captureNode = AudioWorkletNode;
    window.AudioWorkletNode = class extends captureNode {
      constructor(context, name, options) {
        super(context, name, options);
        if (name !== 'voice-capture') return;
        let receivedAt;
        this.port.addEventListener('message', ({data}) => {
          if (data.report) {
            // Mute and Stop reports: totals with no audio frame attached.
            trace.reports.push({ epoch: data.epoch, produced: data.produced, dropped: data.dropped, flushed: data.flushed, final: Boolean(data.final) });
            trace.produced = Math.max(trace.produced, data.produced);
            trace.flushed = Math.max(trace.flushed, data.flushed);
            trace.dropped = Math.max(trace.dropped, data.dropped);
            return;
          }
          receivedAt = performance.now();
          window.__audioStress?.('mic-received', data.dropped);
          trace.delivered++;
          if (trace.lastSeq !== undefined && data.seq > trace.lastSeq + 1) trace.gaps += data.seq - trace.lastSeq - 1;
          trace.lastSeq = data.seq;
          trace.produced = Math.max(trace.produced, data.seq + 1);
          if (data.dropped > trace.dropped) {
            trace.losses.push({at: receivedAt, count: data.dropped - trace.dropped,
              sinceAckMs: trace.lastAckAt === undefined ? null : receivedAt - trace.lastAckAt});
            trace.dropped = data.dropped;
          }
        });
        const post = this.port.postMessage.bind(this.port);
        this.port.postMessage = message => {
          if (message === 'ready') {
            trace.lastAckAt = performance.now();
            if (receivedAt !== undefined) trace.maxAckMs = Math.max(trace.maxAckMs, trace.lastAckAt - receivedAt);
            window.__audioStress?.('mic-ack', receivedAt === undefined ? null : trace.lastAckAt - receivedAt);
          }
          return post(message);
        };
      }
    };
    undefined;
  `);
  const phase = name => study && contents.executeJavaScript(
    'captureTrace.phases.push({name:' + JSON.stringify(name) + ', at:performance.now(), dropped:captureTrace.dropped, delivered:captureTrace.delivered});' +
    'window.__audioStress?.("phase",' + JSON.stringify(name) + ');undefined');
  if (study && !integrated && study !== 'baseline') {
    assert.ok(['glass','hud'].includes(study));
    const bundle = require('node:fs').readFileSync(path.join(__dirname, '../dist/visual-smoke/engine.js'), 'utf8');
    await contents.executeJavaScript(bundle + '\nwindow.fixtureStudy=VisualStudy.attach(' + JSON.stringify(study) + ');undefined');
  }
  const diagnostics = () => contents.executeJavaScript(`Object.fromEntries(
    [...document.querySelectorAll('.diagnostics dt')].map(dt => [dt.textContent,dt.nextElementSibling.textContent]))`);
  await click('Start voice');
  await until(async () => (await snapshot()).micReady && fixture.micPackets > 0, 'synthetic microphone ready');
  const before = await snapshot();
  if (!study) {
    requestMinimize(window, 'command');
    await until(() => window.isMinimized(), 'original Jarvis window minimized before duplicate launch');
    let forwarded = false;
    app.once('second-instance', () => { forwarded = true; });
    await new Promise((resolve, reject) => {
      execFile(process.execPath, [__filename], {
        env: { ...process.env, JARVIS_SMOKE_SECONDARY_PROFILE: profile },
        windowsHide: true, timeout: 8000,
      }, error => error ? reject(error) : resolve());
    });
    await until(() => forwarded, 'duplicate launch forwards to the existing instance');
    await until(async () => !window.isMinimized() && (await snapshot()).visible, 'duplicate launch restores the original window');
    assert.equal((await snapshot()).voice.id, before.voice.id);
    assert.equal(contents.getOSProcessId(), rendererPid);
    assert.equal(await contents.executeJavaScript('window.fixtureStreams.length'), 1);
    assert.equal(fixture.connects, 1);
    assert.equal(fixture.closes, 0);
    console.log('Single-instance smoke passed: duplicate launch exited, existing renderer and voice stream survived');
  }
  await contents.executeJavaScript('window.jarvisDesktop.startVoice()');
  if (window.isMinimized()) window.restore();
  const checkState = state => until(() => contents.executeJavaScript(
    'document.querySelector(".orb").dataset.state === ' + JSON.stringify(state),
  ), 'voice presentation reaches ' + state);
  await checkState('listening');
  await until(() => contents.executeJavaScript(
    `Number(document.querySelector('.orb').dataset.signal) > 0`), 'capture level reaches the listening canvas');
  if (study) {
    await new Promise(resolve => setTimeout(resolve, 400));
    await phase('steady-start');
    await new Promise(resolve => setTimeout(resolve, 2500));
    await phase('steady-end');
  }
  fixture.receive({ serverContent: { outputTranscription: { text: 'Fixture reply' } } });
  await checkState('processing');
  const processingFrame = await contents.executeJavaScript("document.querySelector('.orb canvas').toDataURL()");
  await until(async () => (await contents.executeJavaScript("document.querySelector('.orb canvas').toDataURL()")) !== processingFrame,
    'provider processing animates before playback');
  await until(() => contents.executeJavaScript("document.querySelector('.reply-card').textContent.includes('Fixture reply')"), 'initial caption');
  const packetCount = 120;
  const samples = Buffer.alloc(960); // 20 ms per packet
  for (let sample = 0; sample < 480; sample++) samples.writeInt16LE(Math.round(Math.sin(sample / 8) * 1300), sample * 2);
  const packet = samples.toString('base64');
  const parts = Array.from({ length: packetCount }, () => ({
    inlineData: { mimeType: 'audio/pcm;rate=24000', data: packet },
  }));
  mainMark('provider-burst', parts.length);
  fixture.receive({ serverContent: { modelTurn: { parts }, outputTranscription: { text: ' continues.' } } });
  fixture.receive({ serverContent: { turnComplete: true } });
  await until(() => contents.executeJavaScript('window.fixtureStarts >= 6'), 'playback started');
  await checkState('speaking');
  await until(() => contents.executeJavaScript('parseFloat(document.querySelector(".orb").dataset.signal) > 0'), 'orb reacts to nonzero output PCM');
  // Stall only the renderer's control thread. The real Web Audio clock keeps running.
  await phase('stall-start');
  await contents.executeJavaScript(`
    [...document.querySelectorAll('button')]
      .find(button => (button.getAttribute('aria-label') || button.textContent.trim()) === 'Floating Companion').click();
    const resumeAt = performance.now() + 225;
    while (performance.now() < resumeAt) {}
  `, true);
  if (study) {
    await new Promise(resolve => setTimeout(resolve, 120));
    await phase('stall-end');
  }
  await until(async () => (await snapshot()).mode === 'companion', 'native mode switch');
  assert.equal((await snapshot()).mode, 'companion');
  assert.equal(contents.getOSProcessId(), rendererPid);
  assert.equal(companion.contentView.children[0].webContents, contents);
  await contents.executeJavaScript(`document.querySelector('[aria-label="Expand Companion"]').click()`);
  await until(async () => (await snapshot()).expanded, 'Companion expands');
  await contents.executeJavaScript(`document.querySelector('[aria-label="Always on top"]').click()`);
  await until(() => companion.isAlwaysOnTop(), 'Companion can be pinned');
  await until(() => contents.executeJavaScript("!document.querySelector('#companion-details').hidden && document.querySelector('.companion-caption .caption-text').textContent === 'Fixture reply continues.'"), 'expanded companion keeps progressive captions');
  assert.equal(await contents.executeJavaScript('window.fixtureEnumerations'), 0, 'voice without the panel does not enumerate media devices');
  const panel = await open();
  assert.equal(await open(), panel, 'reopening settings should focus the existing window');
  assert.equal(panel.getTitle(), 'Jarvis Control Panel');
  const pc = panel.webContents;
  assert.equal(await pc.executeJavaScript('typeof window.jarvisDesktop'), 'undefined');
  assert.deepEqual(await pc.executeJavaScript('Object.keys(window.jarvisSettings).sort()'),
    ['getCockpit', 'getPanelStatus', 'onCockpit', 'onPanelStatus', 'resetPreferences', 'savePreferences']);
  assert.equal(checkPermission(pc, 'media', 'jarvis://desktop', {
    isMainFrame: true, requestingUrl: pc.getURL(), mediaType: 'audio',
  }), false, 'Settings cannot capture even with voice live');
  assert.deepEqual(await pc.executeJavaScript('window.jarvisSettings.getCockpit()'), await snapshot());
  await until(() => pc.executeJavaScript(
    "document.querySelector('[role=alert]')?.textContent === 'Session status unavailable.'",
  ), 'settings displays initial fetch failure');
  observePanelError = false;
  await switchTo('command');
  await until(() => pc.executeJavaScript(
    "!document.querySelector('[role=alert]') && document.querySelector('h1')?.textContent === 'Control Panel'",
  ), 'settings clears error after accepted snapshot');
  await until(() => pc.executeJavaScript('jarvisSettings.getPanelStatus().then(status => !!status.diagnostic)'),
    'settings receives bounded audio diagnostics');
  await until(() => contents.executeJavaScript('window.fixtureEnumerations > 0'), 'opening the panel in a consented session discovers inputs');
  assert.equal(await pc.executeJavaScript("jarvisSettings.savePreferences({ key: 'unexpected' }).then(() => false, () => true)"), true);
  assert.equal(await pc.executeJavaScript("jarvisSettings.savePreferences({ voice: undefined }).then(() => false, () => true)"), true);
  assert.equal((await snapshot()).preferences.voice, before.preferences.voice);
  assert.equal(await contents.executeJavaScript("jarvisDesktop.saveAppearance('invalid').then(() => false, () => true)"), true);
  await Promise.all([
    pc.executeJavaScript("jarvisSettings.savePreferences({ voice: 'Aoede', personality: 'concise', captions: false })"),
    contents.executeJavaScript("jarvisDesktop.saveAppearance('eclipse')"),
  ]);
  await until(async () => {
    const { preferences, voice, micReady } = await snapshot();
    return preferences.appearance === 'eclipse' && preferences.voice === 'Aoede' && voice.voice === 'Charon' && micReady;
  }, 'concurrent preferences persist across windows without restarting capture');
  assert.equal(fixture.connects, 1);
  await until(() => contents.executeJavaScript("!document.querySelector('.reply-card')"), 'captions hide immediately');
  await pc.executeJavaScript("jarvisSettings.savePreferences({ appearance: 'aura', captions: true })");
  await until(() => contents.executeJavaScript("document.querySelector('.reply-card') && document.querySelector('.orb').dataset.appearance === 'aura'"),
    'panel appearance and caption visibility reach cockpit');
  await pc.executeJavaScript("jarvisSettings.savePreferences({ companionPinned: false, companionExpanded: false })");
  await until(async () => !(await snapshot()).expanded && !companion.isAlwaysOnTop(), 'panel can configure the inactive native Companion');
  await pc.executeJavaScript("jarvisSettings.savePreferences({ companionPinned: true, companionExpanded: true })");
  await until(async () => (await snapshot()).expanded && companion.isAlwaysOnTop(), 'panel restoration applies before switching presentation');
  panel.close();
  for (let i = 0; i < 5; i++) { await switchTo('command'); await switchTo('companion'); }
  await switchTo('command');
  if (window.isMinimized()) window.restore();
  assert.deepEqual(window.getBounds(), initialBounds);
  assert.equal(contents.getOSProcessId(), rendererPid);
  assert.equal(window.contentView.children[0].webContents, contents);
  await until(() => contents.executeJavaScript('window.fixtureEnds === ' + packetCount), 'complete playback across switches');
  assert.deepEqual(await contents.executeJavaScript('[window.fixtureStreams.length, window.fixtureStarts, window.fixtureStops]'), [1, packetCount, 0]);
  const timeline = await contents.executeJavaScript('window.fixtureTimeline');
  const gapMs = Math.round(1000 * Math.max(0, ...timeline.slice(1).map(({ when }, i) =>
    when - timeline[i].when - timeline[i].duration)));
  console.log('Mode-switch stress: 225 ms renderer delay, largest scheduled audio gap ' + gapMs + ' ms');
  assert.equal(gapMs, 0, 'queued audio should play continuously during a mode switch');
  if (study) {
    await phase('burst-end');
    const counters = await diagnostics();
    console.log(study, 'post-stall audio', JSON.stringify(counters));
    assert.equal(counters['Underruns / longest'], '0 / 0 ms');
    assert.equal(counters['Overflowed turns'], '0');
    // Comparison mode also supports the pre-Vision single-packet worklet.
    assert.equal(counters['Dropped playback / mic'].split(' / ')[0], '0');
  }
  if (integrated || study) {
    // The rapid transfers above can finish before Chromium reports the
    // restored view visible. Observe it before testing the speaking UI.
    if (window.isMinimized()) window.restore();
    await until(() => contents.executeJavaScript('!document.hidden'), 'restored voice UI visible');
    // Pace a sustained second reply to exercise the real controls during speech.
    const startIndex = await contents.executeJavaScript('window.fixtureStarts');
    const sustained = Array.from({length: 400}, () => parts[0]);
    mainMark('provider-burst', sustained.length);
    fixture.receive({serverContent:{outputTranscription:{text:'One persistent session.'},
      modelTurn:{parts:sustained},turnComplete:true}});
    await until(() => contents.executeJavaScript('window.fixtureStarts > ' + startIndex), 'sustained playback started');
    await checkState('speaking');
    await phase('round-trips-start');
    const select = appearance => selectAppearance(contents, appearance);
    const moveWhileSpeaking = async (mode) => {
      if (!integrated) return switchTo(mode);
      const label = mode === 'companion' ? 'Floating Companion' : 'Command Center';
      await contents.executeJavaScript(`
        [...document.querySelectorAll('button')]
          .find(button => (button.getAttribute('aria-label') || button.textContent.trim()) === ${JSON.stringify(label)}).click()
      `);
      await until(async () => (await snapshot()).mode === mode, 'native presentation switches through its UI control');
    };
    const checkAppearance = (appearance, mode) => until(() => contents.executeJavaScript(`
      document.querySelectorAll('.orb canvas').length === 1 &&
      document.querySelector('.orb').dataset.appearance === ${JSON.stringify(appearance)} &&
      document.querySelector('.appearance-control select').value === ${JSON.stringify(appearance)} &&
      document.querySelector('main').className === ${JSON.stringify(mode === 'command' ? 'cockpit' : 'companion')}
    `), appearance + ' in ' + mode);
    const styles = ['stark', 'aura', 'phantom', 'eclipse'];
    const replayStall = async () => {
      if (!audioTracePath || !replayStallMs) return;
      if (replayThread === 'main') {
        mainMark('replay-stall-start');
        const end = performance.now() + replayStallMs;
        while (performance.now() < end) {}
        mainMark('replay-stall-end');
      } else {
        await contents.executeJavaScript(`
          window.__audioStress('replay-stall-start');
          const until = performance.now() + ${replayStallMs};
          while (performance.now() < until) {}
          window.__audioStress('replay-stall-end');
          undefined;
        `);
      }
    };
    assert.equal(await contents.executeJavaScript("document.querySelector('.orb').dataset.appearance"), 'aura');
    for (let i = 0; i < (study ? 20 : 6); i++) {
      const appearance = styles[i % styles.length];
      if (integrated) {
        await phase('select-command-' + appearance);
        await select(appearance);
        await checkAppearance(appearance, 'command');
        await contents.executeJavaScript("window.surfaceBeforeMove = document.querySelector('.orb canvas'); undefined");
      }
      if (nativeTransfers) await moveWhileSpeaking('companion');
      if (integrated && nativeTransfers) {
        await checkAppearance(appearance, 'companion');
        await checkState('speaking');
        assert.equal(await contents.executeJavaScript("window.surfaceBeforeMove === document.querySelector('.orb canvas')"), true);
        assert.equal(await contents.executeJavaScript("document.querySelector('.companion-caption').textContent.includes('One persistent session.')"), true);
        const next = styles[(i + 1) % styles.length];
        await phase('select-companion-' + next);
        await select(next);
        await checkAppearance(next, 'companion');
      }
      if (!replayAfterMoves && i === 6) await replayStall();
      await new Promise(resolve => setTimeout(resolve, 70));
      if (nativeTransfers) await moveWhileSpeaking('command');
      await new Promise(resolve => setTimeout(resolve, 70));
    }
    assert.ok(await contents.executeJavaScript('window.fixtureEnds < ' + (startIndex + sustained.length)), 'twentieth round trip finishes while playback is ongoing');
    await phase('round-trips-end');
    if (audioTracePath && replayAfterMoves && replayStallMs) {
      // Let the previous one-shot prime drain before replaying the stall.
      await new Promise(resolve => setTimeout(resolve, 200));
      await replayStall();
    }
    await until(() => contents.executeJavaScript('window.fixtureEnds === ' + (startIndex + sustained.length)), 'sustained playback finished', 12_000);
    const sustainedTimeline = (await contents.executeJavaScript('window.fixtureTimeline')).slice(startIndex);
    assert.equal(sustainedTimeline.length, sustained.length);
    const sustainedGap = Math.max(0, ...sustainedTimeline.slice(1).map((item, i) =>
      item.when - sustainedTimeline[i].when - sustainedTimeline[i].duration));
    if (audioTracePath) {
      const rendererTrace = await contents.executeJavaScript('window.audioStressTrace');
      assert.ok(rendererTrace.some(([, event]) => event === 'enqueue'), 'build the trace renderer first');
      writeFileSync(audioTracePath, JSON.stringify({nativeTransfers, replayStallMs, replayThread, replayAfterMoves,
        mainTrace, rendererTrace, counters: await diagnostics()}));
    }
    console.log('Sustained switch stress: largest scheduled audio gap ' + (sustainedGap * 1000).toFixed(3) + ' ms');
    assert.ok(sustainedTimeline.slice(1).every((item, i) =>
      Math.abs(item.when - sustainedTimeline[i].when - sustainedTimeline[i].duration) < 1e-6),
    'continuous scheduled audio during sustained switches');
    const finalCounters = await diagnostics();
    assert.equal(finalCounters['Underruns / longest'], '0 / 0 ms');
    assert.equal(finalCounters['Overflowed turns'], '0');
    assert.equal(finalCounters['Dropped playback / mic'].split(' / ')[0], '0');
    const renderer = !study || integrated || study === 'baseline' ? null : await contents.executeJavaScript('window.fixtureStudy.stats()');
    if (renderer) {
      assert.ok(renderer.frames > 3);
      assert.equal(renderer.backend, study === 'glass' ? 'WebGL' : 'Canvas 2D');
    }
    if (study) console.log('AUDIO_COMPARISON', JSON.stringify({
      study, renderer, counters: finalCounters, trace: await contents.executeJavaScript('captureTrace'),
    }));
    if (integrated) console.log('4 appearances in both native windows, 520 buffers played with zero scheduled gaps or playback drops');
    if (integrated) {
      await select('phantom');
      await checkAppearance('phantom', 'command');
      if (window.isMinimized()) window.restore();
      await until(() => contents.executeJavaScript('!document.hidden'), 'Phantom host visible');
      await new Promise(resolve => setTimeout(resolve, 350));
      await contents.executeJavaScript(`(() => {
        const canvas = document.querySelector('.orb canvas');
        const extension = canvas.dataset.backend === 'webgl' && canvas.getContext('webgl')?.getExtension('WEBGL_lose_context');
        if (extension) extension.loseContext();
        else canvas.dispatchEvent(new Event('webglcontextlost', {cancelable: true}));
        window.replacedPhantom = canvas;
      })()`);
      await until(() => contents.executeJavaScript("document.querySelector('.orb canvas').dataset.backend === 'canvas'"), 'Phantom context loss falls back to Canvas');
      assert.equal(await contents.executeJavaScript('!window.replacedPhantom.isConnected'), true);
      await select('aura');
      await checkAppearance('aura', 'command');
      await contents.executeJavaScript(`
        const originalContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function(type, ...options) {
          return type === 'webgl' ? null : originalContext.call(this, type, ...options);
        }; undefined;`);
      await select('phantom');
      await checkAppearance('phantom', 'command');
      await new Promise(resolve => setTimeout(resolve, 350));
      await until(() => contents.executeJavaScript("document.querySelector('.orb canvas').dataset.backend === 'canvas'"), 'Phantom initialization falls back to Canvas');
      await contents.executeJavaScript("jarvisDesktop.saveMotion('reduced')");
      const orbCanvas = "document.querySelector('.orb canvas')";
      await until(() => contents.executeJavaScript(orbCanvas + ".dataset.motion === 'reduced'"), 'fixed-phase reference');
      const reference = await contents.executeJavaScript(orbCanvas + '.toDataURL()');
      await select('eclipse');
      await checkAppearance('eclipse', 'command');
      assert.equal(await contents.executeJavaScript(orbCanvas + '.toDataURL()'), reference, 'Eclipse reproduces the Canvas2D reference pixels');
      await contents.executeJavaScript("jarvisDesktop.saveMotion('enabled')");
      await contents.executeJavaScript('HTMLCanvasElement.prototype.getContext = originalContext; undefined;');
    }
  }
  const after = await snapshot();
  assert.equal(after.voice.id, before.voice.id);
  assert.equal(after.voice.turns, 2);
  assert.equal(after.voice.provider, 'live');
  assert.ok(after.revision > before.revision);
  assert.equal(fixture.connects, 1);
  assert.equal(fixture.closes, 0);
  if (!study) await smokeVision({ contents, snapshot, click, diagnostics, rendererPid, voiceId: before.voice.id, turns: after.voice.turns });
  await contents.executeJavaScript("jarvisDesktop.saveMotion('system')");
  await contents.executeJavaScript("window.fixtureMotion.matches = true; window.fixtureMotion.dispatchEvent(new Event('change'))");
  await until(() => contents.executeJavaScript("document.querySelector('.orb canvas').dataset.animate === 'false'"), 'reduced motion disables orb animation');
  await click('Interrupt');
  await until(() => contents.executeJavaScript("document.querySelector('.reply-card').textContent.includes('No captions received yet.')"), 'interrupt clears captions');
  if (!study) assert.equal((await snapshot()).vision.state, 'shared', 'interruption keeps the shared screen context');
  await click('Mute');
  await checkState('muted');
  await until(async () => (await snapshot()).voice.muted, 'mute acknowledged');
  if (!study) {
    // The mute control message alone must surface worklet totals. No audio frame follows it.
    await until(() => contents.executeJavaScript('captureTrace.reports.length > 0 && !captureTrace.reports.at(-1).final'), 'mute reports microphone totals');
  }
  await switchTo('companion');
  assert.equal(await contents.executeJavaScript('window.fixtureStreams[0].getAudioTracks()[0].enabled'), false);
  await click('Stop');
  await until(async () => !(await snapshot()).micReady, 'Stop releases capture');
  assert.equal(await contents.executeJavaScript('window.fixtureStreams[0].getAudioTracks()[0].readyState'), 'ended');
  assert.equal(fixture.closes, 1);
  await checkState('disconnected');
  if (!study) {
    await until(async () => (await snapshot()).vision.state === 'idle', 'Stop discards local screen context');
    assert.equal(await contents.executeJavaScript("document.querySelector('.vision-preview')"), null);
    assert.equal(fixture.video.length, 2);
    // Stop asks the worklet for final totals. Every captured frame must be
    // delivered or attributed to exactly one loss bucket, with nothing in flight.
    await until(() => contents.executeJavaScript('captureTrace.reports.some(report => report.final)'), 'final microphone report after Stop');
    await switchTo('command');
    await until(() => contents.executeJavaScript("document.querySelectorAll('.diagnostics dt').length > 0"), 'diagnostics visible after Stop');
    const micTotals = await contents.executeJavaScript('({ produced: captureTrace.produced, delivered: captureTrace.delivered, dropped: captureTrace.dropped, flushed: captureTrace.flushed, gaps: captureTrace.gaps })');
    await until(async () => {
      const settled = await diagnostics();
      const [sent, flushed, suppressed, rejected] = settled['Mic sent / flushed / suppressed / rejected'].split(' / ').map(Number);
      return sent + suppressed + rejected === micTotals.delivered && flushed === micTotals.flushed
        && settled['Mic awaiting acknowledgement'] === '0';
    }, 'every delivered microphone frame settled after Stop');
    const [micSent, , micSuppressed, micRejected] = (await diagnostics())['Mic sent / flushed / suppressed / rejected'].split(' / ').map(Number);
    console.log('Microphone accounting', JSON.stringify({ ...micTotals, sent: micSent, suppressed: micSuppressed, rejected: micRejected, transport: fixture.micPackets }));
    assert.equal(micTotals.produced, micTotals.delivered + micTotals.dropped + micTotals.flushed, 'captured = delivered + overflow + flushed');
    assert.equal(micTotals.gaps, micTotals.dropped + micTotals.flushed, 'sequence gaps match reported losses');
    assert.equal(micSent, fixture.micPackets, 'main transmitted exactly the frames the renderer counted as sent');
    const afterStop = scanForCaptureCopies(visionStartedAt);
    console.log('AC7 after Stop', JSON.stringify(afterStop));
    assert.equal(afterStop.profileImages, 0, 'no image file in the profile after Stop');
    assert.equal(afterStop.captureCopies, 0, 'no copy of captured bytes in the temp folder after Stop');
    await switchTo('companion');
    await until(async () => (await snapshot()).mode === 'companion', 'Companion restored after accounting');
  }
  const devicePanel = await open();
  await devicePanel.webContents.executeJavaScript("jarvisSettings.savePreferences({ microphone: { id: 'fixture-missing-device', label: 'Unplugged headset' } })");
  await click('Reconnect');
  await until(() => contents.executeJavaScript("document.querySelector('[role=alert]')?.textContent.includes('Unplugged headset')"),
    'missing preferred microphone fails closed');
  assert.equal(await contents.executeJavaScript('window.fixtureStreams.length'), 1);
  await click('Use Windows default');
  await until(async () => (await snapshot()).preferences.microphone === null, 'explicit recovery selects default without capture');
  await until(() => contents.executeJavaScript(
    "[...document.querySelectorAll('button')].every(button => button.textContent.trim() !== 'Use Windows default')",
  ), 'renderer applied the saved default microphone before reconnecting');
  assert.equal(await contents.executeJavaScript('window.fixtureStreams.length'), 1);
  // Desktop actions are off by default: no earlier session declared any tool (AC-E1).
  assert.equal((await snapshot()).preferences.actions, false);
  assert.ok(fixture.toolConfigs.length > 0 && fixture.toolConfigs.every(declared => !declared), 'no tools while actions are off');
  assert.equal(await devicePanel.webContents.executeJavaScript("[...document.querySelectorAll('legend')].some(l => l.textContent === 'Desktop actions')"), true);
  await devicePanel.webContents.executeJavaScript("jarvisSettings.savePreferences({ actions: true })");
  await until(async () => (await snapshot()).preferences.actions, 'actions enabled for the next session');
  await click('Reconnect');
  await until(async () => (await snapshot()).micReady, 'fresh session ready');
  await smokeActions({ contents, snapshot, click });
  assert.equal(fixture.settings.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Aoede');
  assert.match(fixture.settings.systemInstruction, /directly and briefly/);
  const reopened = await open();
  const closed = new Promise(resolve => reopened.once('closed', resolve));
  await switchTo('companion');
  await contents.executeJavaScript(`document.querySelector('[aria-label="Close Jarvis"]').click()` ).catch(error => {
    if (!contents.isDestroyed()) throw error;
  });
  await closed;
  assert.equal(reopened.isDestroyed(), true);
  assert.equal(window.isDestroyed(), true);
  assert.equal(companion.isDestroyed(), true);
  // The Execution phase stopped its sessions, so closing Jarvis has no further transport to close.
  assert.equal(fixture.closes, fixture.connects);
  console.log('Shared lifecycle passed: one stream and connection across mode changes, all 120 buffers played, settings isolated, capture and transport released');
}

// Operation Execution through the production main wiring, with a fake dialog and launcher (ADR-004).
async function smokeActions({ contents, snapshot, click }) {
  const config = fixture.settings;
  assert.equal(config.tools.length, 1);
  assert.equal(config.tools[0].functionDeclarations.length, 1);
  const [declaration] = config.tools[0].functionDeclarations;
  assert.equal(declaration.name, 'open_application');
  assert.equal(declaration.behavior, 'BLOCKING');
  assert.deepEqual(declaration.parametersJsonSchema.properties.app.enum,
    ['notepad', 'calculator', 'paint', 'snipping_tool', 'settings', 'edge', 'chrome', 'vscode']);
  assert.ok(config.systemInstruction.endsWith(execution.ACTION_RULE));
  assert.equal((await snapshot()).execution.declared, true);
  const call = (id, app = 'notepad', args = { app }) => fixture.receive({ toolCall: { functionCalls: [{ id, name: 'open_application', args }] } });
  const spoke = () => fixture.receive({ voiceActivity: { type: 'ACTIVITY_START' } });
  const response = id => fixture.toolResponses.find(entry => entry.id === id)?.response;
  const responded = id => until(() => response(id), 'tool response ' + id);
  const approvals = count => until(() => fixture.approvals.length === count, 'approval dialog ' + count);
  const denied = expression => contents.executeJavaScript(`(${expression}).then(() => false, error => error.message.includes('request denied'))`);

  // Refusals never show a dialog: an argument outside the enum, and a call without recent user speech (A6).
  call('refuse-1', null, { app: 'C:\\Windows\\System32\\cmd.exe' });
  await responded('refuse-1');
  assert.equal(response('refuse-1').reason, 'invalid_request');
  call('refuse-2');
  await responded('refuse-2');
  assert.equal(response('refuse-2').reason, 'not_requested');
  assert.equal(fixture.approvals.length, 0);

  // 1. Approve: one spawn of exactly the catalog target, and an evidence-bound response.
  spoke();
  fixture.observed.push([], [{ pid: 4242, window: true }]);
  call('approve');
  await approvals(1);
  assert.equal((await snapshot()).execution.pending.stage, 'approval');
  await until(() => contents.executeJavaScript("document.body.textContent.includes('Notepad: Waiting for your approval in the Windows dialog')"), 'pending action shown');
  assert.equal(fixture.spawns.length, 0, 'nothing launches before approval');
  fixture.approvals[0].answer(true);
  await responded('approve');
  assert.equal(response('approve').status, 'started_window_detected');
  assert.deepEqual(fixture.spawns, [{ app: 'notepad', file: 'C:\\Fixture\\notepad.exe', args: [], location: 'C:\\Fixture\\notepad.exe' }]);
  assert.deepEqual(Object.keys(response('approve')).sort(), ['app', 'detail', 'launch', 'process', 'status', 'window']);
  // Review P2-01: replaying a finished call id opens no dialog, launches nothing and gets no second response.
  spoke();
  call('approve', 'calculator');
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(fixture.approvals.length, 1, 'a replayed call id shows no second dialog');
  assert.equal(fixture.toolResponses.filter(entry => entry.id === 'approve').length, 1);
  assert.equal(fixture.spawns.length, 1);

  // 2. The renderer can only revoke: malformed ids are denied, an unknown id changes nothing.
  spoke();
  call('renderer-cancel', 'calculator');
  await approvals(2);
  const pending = (await snapshot()).execution.pending;
  // Review P2-01: replaying the pending call id is ignored: no busy reply and no second dialog.
  call('renderer-cancel', 'calculator');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(response('renderer-cancel'), undefined, 'a replayed pending call id gets no busy reply');
  assert.equal(fixture.approvals.length, 2);
  assert.equal(await denied("jarvisDesktop.cancelAction('not-a-uuid')"), true);
  assert.equal(await denied('jarvisDesktop.cancelAction(42)'), true);
  await contents.executeJavaScript("jarvisDesktop.cancelAction('00000000-0000-4000-8000-000000000000')");
  assert.equal((await snapshot()).execution.pending?.id, pending.id);
  await contents.executeJavaScript(`jarvisDesktop.cancelAction(${JSON.stringify(pending.id)})`);
  await responded('renderer-cancel');
  assert.equal(response('renderer-cancel').status, 'cancelled');
  assert.equal(fixture.approvals[1].signal.aborted, true);

  // Steps 3 and 4 show the REAL native dialog through the production path (review P1-02): Jarvis windows must stay
  // usable while it is open, and revocation must close it within 250 ms (AC-E6).
  const useRealDialog = () => {
    const record = {};
    execution.showApproval = (...args) => {
      record.shownAt = performance.now();
      return realShowApproval(...args).then(approved => { record.closedAt = performance.now(); record.approved = approved; return approved; });
    };
    return record;
  };
  const assertJarvisUsable = async record => {
    await until(() => record.shownAt, 'real approval dialog requested');
    await new Promise(resolve => setTimeout(resolve, 600));
    assert.equal(record.closedAt, undefined, 'the real dialog is still open');
    const hosts = [findHost('Jarvis Command Center'), findHost('Jarvis Companion')].filter(host => host && !host.isDestroyed());
    assert.ok(hosts.length > 0);
    for (const host of hosts) assert.equal(host.isEnabled(), true, host.getTitle() + ' stays usable while approval is open');
  };
  const closedWithin = async (record, startedAt, label) => {
    await until(() => record.closedAt, label + ' closes the real approval dialog', 2000);
    const ms = record.closedAt - startedAt;
    assert.equal(record.approved, false);
    assert.ok(ms < 250, `${label} closed the real dialog in ${Math.round(ms)} ms (limit 250)`);
    return ms;
  };

  // 3. Gemini cancels the call: the dialog closes and the cancelled call gets no response.
  const cancelDialog = useRealDialog();
  spoke();
  call('gemini-cancel', 'paint');
  await assertJarvisUsable(cancelDialog);
  const cancelStarted = performance.now();
  fixture.receive({ toolCallCancellation: { ids: ['gemini-cancel'] } });
  const cancelCloseMs = await closedWithin(cancelDialog, cancelStarted, 'Gemini cancellation');
  assert.equal((await snapshot()).execution.history[0].status, 'cancelled');

  // 4. Parallel calls: the second is busy. Stop while the real dialog is open: no launch and no response.
  const realDialog = useRealDialog();
  spoke();
  fixture.receive({ toolCall: { functionCalls: [
    { id: 'stop-pending', name: 'open_application', args: { app: 'vscode' } },
    { id: 'busy', name: 'open_application', args: { app: 'edge' } },
  ] } });
  await responded('busy');
  assert.equal(response('busy').status, 'busy');
  await assertJarvisUsable(realDialog);
  const stopStarted = performance.now();
  await click('Stop');
  const stopCloseMs = await closedWithin(realDialog, stopStarted, 'Stop');
  execution.showApproval = fakeShowApproval;
  await until(async () => !(await snapshot()).execution.pending, 'pending request ended');
  assert.equal(fixture.closes, 3, 'Stop closed the session that held the pending request');
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(response('stop-pending'), undefined);
  assert.equal(response('gemini-cancel'), undefined);
  assert.equal(fixture.spawns.length, 1, 'only the approved request launched');
  const ledger = (await snapshot()).execution.history;
  assert.deepEqual(ledger.map(entry => entry.status), ['cancelled', 'cancelled', 'cancelled', 'started_window_detected']);
  assert.ok(!JSON.stringify(ledger).includes('Fixture'), 'the ledger holds no paths');
  await contents.executeJavaScript('jarvisDesktop.clearActionHistory()');
  assert.deepEqual((await snapshot()).execution.history, []);

  // Review P1-01: Stop during an asynchronous Start (held catalog resolution) must prevent the connection.
  const holdStart = async () => {
    let release;
    fixture.holdResolve = new Promise(resolve => { release = resolve; });
    fixture.resolveWaiting = false;
    return () => { fixture.holdResolve = null; release(); };
  };
  const connectsBeforeRace = fixture.connects;
  let release = await holdStart();
  const stale = contents.executeJavaScript('jarvisDesktop.startVoice()');
  await until(() => fixture.resolveWaiting, 'Start waits on catalog resolution');
  await contents.executeJavaScript('jarvisDesktop.stopVoice()');
  release();
  await stale;
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(fixture.connects, connectsBeforeRace, 'Stop during startup prevents the provider connection');
  assert.ok(!['connecting', 'live'].includes((await snapshot()).voice.provider), 'no session after Stop');
  // A superseding Start wins; the superseded one never connects.
  release = await holdStart();
  const first = contents.executeJavaScript('jarvisDesktop.startVoice()');
  await until(() => fixture.resolveWaiting, 'first Start waits on catalog resolution');
  const second = contents.executeJavaScript('jarvisDesktop.startVoice()');
  await new Promise(resolve => setTimeout(resolve, 50));
  release();
  await Promise.all([first, second]);
  await until(async () => (await snapshot()).voice.provider === 'live', 'superseding Start connects');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(fixture.connects, connectsBeforeRace + 1, 'exactly one connection for two overlapping Starts');
  await contents.executeJavaScript('jarvisDesktop.stopVoice()');
  await until(async () => (await snapshot()).voice.provider !== 'live', 'race session stopped');
  assert.equal(fixture.closes, fixture.connects, 'every connection closed');

  // Real native dialog: the AbortSignal closes it, and main stays responsive while it is open (G-E2, AC-E6, AC-E11).
  const { dialog } = require('electron');
  // Same-length window without a dialog, immediately before: logged (not asserted) to attribute any stall.
  // Logged only: garbage collections and timer gaps over 15 ms across both windows, relative to the dialog.
  const { PerformanceObserver } = require('node:perf_hooks');
  const attribution = { gcs: [], gaps: [], abortCallMs: null, t0: performance.now() };
  const gcObserver = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) attribution.gcs.push({ at: Math.round(entry.startTime - attribution.t0), ms: Math.round(entry.duration), kind: entry.detail?.kind ?? entry.kind });
  });
  gcObserver.observe({ entryTypes: ['gc'] });
  attribution.focus = [];
  const focusListeners = BaseWindow.getAllWindows().flatMap(window => ['focus', 'blur'].map(event => {
    const listener = () => attribution.focus.push({ at: Math.round(performance.now() - attribution.t0), event, window: window.getTitle(), visible: window.isVisible() });
    window.on(event, listener);
    return () => window.off(event, listener);
  }));
  let lastTick = performance.now();
  const gapList = setInterval(() => {
    const now = performance.now();
    if (now - lastTick > 15) attribution.gaps.push({ at: Math.round(lastTick - attribution.t0), ms: Math.round(now - lastTick) });
    lastTick = now;
  }, 1);
  const baseline = monitorEventLoopDelay({ resolution: 10 });
  baseline.enable();
  await new Promise(resolve => setTimeout(resolve, 500));
  baseline.disable();
  const baselineP99 = baseline.percentile(99) / 1e6;
  const delay = monitorEventLoopDelay({ resolution: 10 });
  const controller = new AbortController();
  // Logged only: the largest timer gap and when it began relative to showing the dialog.
  const gap = { ms: 0, atMs: 0 };
  const shownAt = performance.now();
  let tick = shownAt;
  const gapTimer = setInterval(() => {
    const now = performance.now();
    if (now - tick > gap.ms) { gap.ms = now - tick; gap.atMs = tick - shownAt; }
    tick = now;
  }, 5);
  delay.enable();
  const shown = realShowApproval(dialog,
    { id: 'probe', app: 'notepad', label: 'Notepad', kind: 'windows', location: 'C:\\Windows\\System32\\notepad.exe', expiresInSeconds: 30 }, controller.signal);
  await new Promise(resolve => setTimeout(resolve, 500));
  const abortedAt = performance.now();
  controller.abort();
  attribution.abortCallMs = Math.round((performance.now() - abortedAt) * 10) / 10;
  attribution.showAt = Math.round(shownAt - attribution.t0);
  attribution.abortAt = Math.round(abortedAt - attribution.t0);
  attribution.accessibility = app.isAccessibilitySupportEnabled();
  attribution.focusedAtAbort = require('electron').BaseWindow.getFocusedWindow()?.getTitle() ?? null;
  assert.equal(await shown, false, 'an aborted dialog never approves');
  const dialogCloseMs = performance.now() - abortedAt;
  delay.disable();
  clearInterval(gapTimer);
  clearInterval(gapList);
  gcObserver.disconnect();
  for (const remove of focusListeners) remove();
  attribution.windows = BaseWindow.getAllWindows().map(window => ({ title: window.getTitle(), visible: window.isVisible() }));
  console.log('Execution dialog attribution', JSON.stringify(attribution));
  // Logged only: the same window activation without any dialog. The Control Panel is focused away and back.
  {
    const panel = BaseWindow.getAllWindows().find(window => window.getTitle() === 'Jarvis Control Panel' && window.isVisible());
    const other = BaseWindow.getAllWindows().find(window => window !== panel && window.isVisible());
    const activations = [];
    if (panel && other) {
      for (let i = 0; i < 5; i++) {
        other.focus();
        await new Promise(resolve => setTimeout(resolve, 150));
        let worst = 0;
        let last = performance.now();
        const timer = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; }, 1);
        const focused = new Promise(resolve => panel.once('focus', resolve));
        const started = performance.now();
        panel.focus();
        await Promise.race([focused, new Promise(resolve => setTimeout(resolve, 300))]);
        const focusMs = performance.now() - started;
        await new Promise(resolve => setTimeout(resolve, 150));
        clearInterval(timer);
        activations.push({ focusMs: Math.round(focusMs), worstGapMs: Math.round(worst) });
      }
    }
    console.log('Execution activation control', JSON.stringify({ windows: [panel?.getTitle(), other?.getTitle()], activations }));
  }
  const stall = `largest gap ${Math.round(gap.ms)} ms starting ${Math.round(gap.atMs)} ms after show`;
  const dialogP99 = delay.percentile(99) / 1e6;
  const dialogMax = delay.max / 1e6;
  // Thresholds unchanged; the messages carry the measured values so a failed run keeps its timings.
  assert.ok(dialogCloseMs < 250, `dialog closes within 250 ms of abort (measured ${Math.round(dialogCloseMs)} ms)`);
  assert.ok(dialogP99 < 50, `main event loop p99 under 50 ms with the dialog open (measured p99 ${Math.round(dialogP99)} ms, max ${Math.round(dialogMax)} ms, ${delay.count} samples; no-dialog baseline p99 ${Math.round(baselineP99)} ms; ${stall})`);

  // Real launcher on CI only, where the runner is disposable: the production controller with the real launcher and
  // process queries, a replayed call id, and an executable removed during the pre-launch snapshot.
  let launch = 'skipped (not CI)';
  if (process.env.CI) launch = await require('./execution-native-probe.cjs').probe({ build: desktopBuild, apps: ['notepad'], createNativeOps: realNativeOps });
  console.log('Execution smoke', JSON.stringify({ cancelCloseMs: Math.round(cancelCloseMs), stopCloseMs: Math.round(stopCloseMs), dialogCloseMs: Math.round(dialogCloseMs), dialogP99: Math.round(dialogP99), dialogMax: Math.round(dialogMax), baselineP99: Math.round(baselineP99), gapMs: Math.round(gap.ms), gapAtMs: Math.round(gap.atMs), launch }));
}

async function markerProbe(contents) {
  // Optional interactive-desktop check. Keep pixels entirely local and return
  // only a boolean for a synthetic solid patch on the production host.
  const { screen, desktopCapturer } = require('electron');
  const host = findHost('Jarvis Command Center');
  if (host.isMinimized()) host.restore();
  host.setAlwaysOnTop(true);
  host.focus();
  const bounds = host.getContentBounds();
  const display = screen.getDisplayMatching(bounds);
  const wait = () => new Promise(resolve => setTimeout(resolve, 300));
  await contents.executeJavaScript(`(() => {
    const patch = document.createElement('div');
    patch.id = 'vision-marker';
    Object.assign(patch.style, {position:'fixed', zIndex:'9999', left:'20px', top:'100px',
      width:'120px', height:'120px', backgroundColor:'#ff00ff', pointerEvents:'none'});
    document.body.append(patch);
  })()`);
  const count = image => {
    const { width, height } = image.getSize();
    const x = Math.round((bounds.x + 80 - display.bounds.x) * width / display.bounds.width);
    const y = Math.round((bounds.y + 160 - display.bounds.y) * height / display.bounds.height);
    const pixels = image.toBitmap();
    let matches = 0;
    for (let row = y - 8; row < y + 8; row++) for (let col = x - 8; col < x + 8; col++) {
      const i = (row * width + col) * 4;
      if (pixels[i] > 200 && pixels[i + 1] < 60 && pixels[i + 2] > 200) matches++;
    }
    return matches;
  };
  async function sample() {
    await wait();
    const screens = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1280, height: 1280 } });
    assert.equal(screens.length, 1, 'marker probe requires one unlocked display');
    return count(screens[0].thumbnail);
  }
  const before = await sample();
  console.log('Vision marker baseline', before);
  assert.ok(before > 240, 'marker must be visible before testing exclusion');
  return async () => {
    const during = count(nativeImage.createFromDataURL(await contents.executeJavaScript("document.querySelector('.vision-preview canvas').toDataURL()")));
    const after = await sample();
    host.setAlwaysOnTop(false);
    await contents.executeJavaScript("document.querySelector('#vision-marker').remove()");
    console.log('Vision marker', JSON.stringify({ before, during, after }));
    assert.equal(during, 0, 'production capture excludes the marker');
    assert.ok(after > 240, 'marker returns after protection');
  };
}

async function smokeVision({ contents, snapshot, click, diagnostics, rendererPid, voiceId, turns }) {
  const vision = async () => (await snapshot()).vision;
  const run = expression => contents.executeJavaScript(expression, true);
  const denied = expression => run(`(${expression}).then(() => false, () => true)`);
  // Use the actual controls so VoiceAudio prepares for the native resize.
  const switchTo = async mode => {
    const label = mode === 'command' ? 'Command Center' : 'Floating Companion';
    await run(`document.querySelector('button[aria-label="${label}"]').click()`);
    await until(async () => (await snapshot()).mode === mode, 'presentation changed during Vision');
  };
  const fixtureName = 'Vision Fixture Window';
  // December beta: only whole displays are offered, so every capture is of a display.
  const sourceButton = `document.querySelector('.vision-source[aria-label^="Capture screen:"]')`;
  for (const expression of [
    "jarvisDesktop.captureVision('window:1:0')", 'jarvisDesktop.captureVision(42)', "jarvisDesktop.captureVision('00000000-0000-4000-8000-000000000000')",
    'jarvisDesktop.visionPreviewReady(1)', 'jarvisDesktop.visionPreviewReady(1,1)', 'jarvisDesktop.shareVision(1)', 'jarvisDesktop.shareVision(-1)', "jarvisDesktop.getVisionPreview('1')", 'jarvisDesktop.cancelVision(1)',
    'jarvisDesktop.listVisionSources(true)', 'jarvisDesktop.concealVision(1)',
  ]) assert.equal(await denied(expression), true, expression + ' is rejected');

  // A visible window with a known colour, captured on its display through the production path and the real Windows capturer.
  visionStartedAt = Date.now();
  const { screen } = require('electron');
  const area = screen.getPrimaryDisplay().workArea;
  // Shown without activation so the fixture never takes focus from Jarvis.
  const target = new BrowserWindow({ x: area.x + area.width - 440, y: area.y + area.height - 320, width: 420, height: 300,
    show: false, backgroundColor: '#1d7f6e', title: fixtureName });
  target.on('page-title-updated', event => event.preventDefault());
  traceHost(target, 'target');
  await target.loadURL('data:text/html,' + encodeURIComponent('<body style="margin:0;background:#1d7f6e"></body>'));
  target.setAlwaysOnTop(true);
  target.showInactive();
  // A content-protected window in another process stays open for the whole Vision
  // phase. Enumerating windows while it is open blocked main for 2.5–2.7 s.
  const protectedFixture = spawn(process.execPath, [path.join(__dirname, 'protected-window-fixture.cjs')],
    { stdio: ['ignore', 'pipe', 'inherit'], env: Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'ELECTRON_RUN_AS_NODE')) });
  const protectedBounds = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('protected fixture did not start')), 20_000);
    let output = '';
    protectedFixture.stdout.on('data', data => {
      output += data;
      const match = /ready (true|false) (\{.*\})/.exec(output);
      if (!match) return;
      clearTimeout(timer);
      if (match[1] !== 'true') reject(new Error('protected fixture is not content-protected'));
      else resolve(JSON.parse(match[2]));
    });
  });
  const nativeAtVisionStart = { ...nativeSourceCalls };
  // Microphone continuity across the whole protected-fixture Vision phase, by stage.
  const micStages = [];
  // A loss is reported by the next delivered frame, so let a few frames arrive first.
  const micStage = async label => {
    await new Promise(resolve => setTimeout(resolve, 200));
    micStages.push({ label, ...await contents.executeJavaScript('({ dropped: captureTrace.dropped, gaps: captureTrace.gaps, flushed: captureTrace.flushed })') });
  };
  await micStage('start');
  // Samples a 16 × 16 patch of a display capture at a window's centre, in that capture's pixels.
  const patchAt = (image, bounds, matches) => {
    const display = screen.getPrimaryDisplay();
    const { width, height } = image.getSize();
    const x = Math.round((bounds.x + bounds.width / 2 - display.bounds.x) * width / display.bounds.width);
    const y = Math.round((bounds.y + bounds.height / 2 - display.bounds.y) * height / display.bounds.height);
    const pixels = image.toBitmap();
    let count = 0;
    for (let row = y - 8; row < y + 8; row++) for (let col = x - 8; col < x + 8; col++) {
      const i = (row * width + col) * 4;
      if (matches(pixels[i + 2], pixels[i + 1], pixels[i])) count++;
    }
    return count;
  };
  const command = findHost('Jarvis Command Center');
  // Restore anything an outside actor minimized, then wait for the fixture to be
  // composited: visible, not minimized and two presented animation frames.
  const fixtureReady = async () => {
    for (const [host, role] of [[target, 'target'], [command, 'command']]) {
      if (host.isMinimized()) { note('smoke', 'restore', role); host.restore(); }
    }
    if (!target.isVisible()) { note('smoke', 'show', 'target'); target.showInactive(); }
    await until(() => target.isVisible() && !target.isMinimized() && command.isVisible() && !command.isMinimized(), 'fixture and Command Center visible');
    await target.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    note('smoke', 'fixture-ready');
  };
  // Retry a step once only when an unrequested minimize explains the failure.
  const retries = [];
  const explained = async (label, step) => {
    const since = lifecycleNow();
    try {
      return await step();
    } catch (error) {
      const external = unrequestedMinimizes(since);
      if (!external) throw error;
      note('smoke', 'retry', label, external);
      retries.push(label);
      if ((await vision()).state !== 'idle') await run('jarvisDesktop.cancelVision()');
      await until(async () => ['idle', 'shared'].includes((await vision()).state), 'Vision settled before retry');
      await fixtureReady();
      return step();
    }
  };
  let lastState = '';
  const watchState = setInterval(async () => {
    try {
      const { state, message } = await vision();
      const key = state + '|' + (message ?? '');
      if (key !== lastState) { lastState = key; note('vision', state, message ?? ''); }
    } catch { /* renderer navigating or closed */ }
  }, 25);
  watchState.unref();
  let measurePhase = () => {};
  const choose = () => explained('picker', chooseOnce);
  const chooseOnce = async () => {
    measurePhase('picker');
    await fixtureReady();
    await until(() => run("[...document.querySelectorAll('.vision-actions button')].some(b => b.textContent === 'Share screen' && !b.disabled)"), 'picker can start');
    await click('Share screen');
    await until(async () => (await vision()).state === 'choosing', 'source selection starts');
    try {
      await until(() => run(sourceButton + ' !== null'), 'real Windows displays are listed', 10_000);
    } catch (error) {
      console.log('Picker diagnostic', { state: (await vision()).state, minimized: target.isMinimized(),
        offeredCount: await run("document.querySelectorAll('.vision-source').length"), desktop: powerMonitor.getSystemIdleState(1) });
      throw error;
    }
  };
  const timings = { listMs: [], captureMs: [] };
  const shareButton = "[...document.querySelectorAll('button')].find(b => b.textContent === 'Share with Gemini')";
  const ready = () => until(() => run(shareButton + '?.disabled === false'), 'decoded review ready');
  const capture = () => explained('capture', async () => {
    let mark = Date.now();
    await chooseOnce();
    timings.listMs.push(Date.now() - mark);
    mark = Date.now();
    measurePhase('display');
    await run(sourceButton + '.click()');
    await until(async () => (await vision()).state === 'review', 'display with the fixture captured for review', 10_000);
    timings.captureMs.push(Date.now() - mark);
    measurePhase('review');
    return vision();
  });
  try {
    await new Promise(resolve => setTimeout(resolve, 400));
    await run(`document.querySelector('[aria-label="Live Context"]').click()`);
    await until(() => run("!document.querySelector('#live-context').hidden"), 'Live Context opens');
    await choose();
    const offered = await run("[...document.querySelectorAll('.vision-source')].map(button => button.getAttribute('aria-label'))");
    assert.ok(offered.length > 0 && offered.every(name => name.startsWith('Capture screen:')), 'only whole displays are offered');
    assert.match(await run("document.querySelector('.vision-card [role=status]').textContent"), /whole display.*Window sharing is unavailable in this beta/);
    assert.ok(await run("[...document.querySelectorAll('.vision-source small')].every(label => label.textContent === 'Whole display')"), 'sources are labelled as whole displays');
    await click('Cancel');
    await until(async () => (await vision()).state === 'idle', 'cancel while choosing');

    const loop = monitorEventLoopDelay({ resolution: 5 });
    const blocks = {};
    let phase = 'picker';
    let tick = performance.now();
    const observe = () => {
      const now = performance.now();
      blocks[phase] = Math.max(blocks[phase] || 0, Math.ceil(now - tick));
      tick = now;
    };
    const timer = setInterval(observe, 5);
    timer.unref();
    measurePhase = name => { observe(); phase = name; };
    loop.enable();
    await run(`window.originalCreateImageBitmap = window.createImageBitmap;
      window.createImageBitmap = () => Promise.reject(new Error("Synthetic decode failure")); undefined`);
    const review = await capture();
    await until(() => run("document.querySelector('.vision-card').textContent.includes('Retry preview')"), 'decode failure offers retry');
    assert.equal(await run(shareButton + '.disabled'), true);
    await click('Share with Gemini');
    assert.equal(fixture.video.length, 0);
    await run('window.createImageBitmap = window.originalCreateImageBitmap; undefined');
    // Decoding succeeds but the review canvas has no 2D context: nothing is
    // drawn, so no grant may be requested and Share must stay disabled.
    await run(`window.nullContexts = 0;
      window.originalGetContext2d = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(type, ...options) {
        if (type === '2d' && this.closest('.vision-preview')) { window.nullContexts++; return null; }
        return window.originalGetContext2d.call(this, type, ...options);
      }; undefined`);
    await click('Retry preview');
    await until(() => run("window.nullContexts > 0 && document.querySelector('.vision-card').textContent.includes('Retry preview')"), 'undrawn canvas offers retry');
    assert.equal(await run(shareButton + '.disabled'), true, 'an undrawn preview cannot enable Share');
    await click('Share with Gemini');
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.equal(fixture.video.length, 0, 'an undrawn preview sends nothing');
    assert.equal((await vision()).state, 'review', 'an undrawn preview keeps the review');
    await run('HTMLCanvasElement.prototype.getContext = window.originalGetContext2d; undefined');
    await click('Retry preview');
    await ready();
    const firstBlock = loop.max / 1e6;
    assert.ok(review.width <= 1280 && review.height <= 1280 && review.bytes <= 1024 * 1024 && review.bytes > 0);
    await until(() => run("document.querySelector('.vision-preview canvas')?.width > 0"), 'review preview is drawn');
    assert.equal(await run("document.querySelectorAll('.vision-card img').length"), 0, 'captures never become image resources');
    const previewUrl = await run(`jarvisDesktop.getVisionPreview(${review.revision})`);
    rememberCapture(Buffer.from(previewUrl.split(',')[1], 'base64'));
    const decoded = nativeImage.createFromDataURL(previewUrl);
    if (screen.getAllDisplays().length === 1) {
      const fixturePixels = patchAt(decoded, target.getBounds(), (r, g, b) => Math.abs(r - 0x1d) < 24 && Math.abs(g - 0x7f) < 24 && Math.abs(b - 0x6e) < 24);
      const protectedPixels = patchAt(decoded, protectedBounds, (r, g, b) => r > 200 && Math.abs(g - 0x88) < 40 && b < 60);
      console.log('Vision display capture', JSON.stringify({ fixturePixels, protectedPixels }));
      assert.ok(fixturePixels > 200, 'the display capture shows the fixture window');
      assert.equal(protectedPixels, 0, 'the display capture never shows protected content');
    } else {
      console.log('Vision display colour check skipped: more than one display');
    }
    assert.equal(fixture.video.length, 0, 'nothing is sent before Share');
    // Hold a genuinely valid grant from the trusted bundle, then prove that a
    // remount makes it useless for both the old and the new revision.
    const grantFor = async revision => {
      await run(`jarvisDesktop.getVisionPreview(${revision})`);
      const grant = await run(`jarvisDesktop.visionPreviewReady(${revision})`);
      assert.match(grant, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      return grant;
    };
    const staleRevision = (await vision()).revision;
    const staleGrant = await grantFor(staleRevision);
    await switchTo('companion');
    await until(() => run("document.querySelector('.companion-vision [role=status]')?.textContent.includes('awaiting review')"), 'Companion shows the pending review');
    await switchTo('command');
    assert.equal((await vision()).state, 'review', 'presentation changes keep the review');
    const remounted = await vision();
    assert.ok(remounted.revision > staleRevision, 'remount publishes a fresh review revision');
    assert.equal(await denied(`jarvisDesktop.shareVision(${staleRevision}, ${JSON.stringify(staleGrant)})`), true, 'stale grant denied for its own revision');
    assert.equal(await denied(`jarvisDesktop.shareVision(${remounted.revision}, ${JSON.stringify(staleGrant)})`), true, 'stale grant denied for the fresh revision');
    assert.equal(fixture.video.length, 0, 'stale grants send nothing');
    await ready();
    // Closing Live Context revokes an issued grant even though the review stays pending.
    const openRevision = (await vision()).revision;
    const openGrant = await grantFor(openRevision);
    await run(`document.querySelector('[aria-label="Close Live Context"]').click()`);
    await until(async () => (await vision()).revision > openRevision, 'closing Live Context revokes the review grant');
    const closed = await vision();
    assert.equal(closed.state, 'review', 'the pending review survives closing the sidebar');
    assert.equal(await denied(`jarvisDesktop.shareVision(${openRevision}, ${JSON.stringify(openGrant)})`), true, 'grant issued before closing is denied');
    assert.equal(await denied(`jarvisDesktop.shareVision(${closed.revision}, ${JSON.stringify(openGrant)})`), true, 'grant issued before closing is denied for the fresh revision');
    assert.equal(await denied(`jarvisDesktop.visionPreviewReady(${closed.revision})`), true, 'no grant without a fresh visible preview');
    assert.equal(fixture.video.length, 0, 'revoked grants send nothing');
    await run(`document.querySelector('[aria-label="Live Context"]').click()`);
    await until(() => run("!document.querySelector('#live-context').hidden"), 'Live Context reopens');
    await ready();
    await click('Discard');
    await until(async () => (await vision()).state === 'idle', 'discard returns to idle');
    assert.equal(fixture.video.length, 0, 'discard sends nothing');

    // Share while a reply is playing and the microphone keeps streaming.
    const playedBefore = await run('window.fixtureEnds');
    const timelineStart = await run('window.fixtureTimeline.length');
    const micBefore = fixture.micPackets;
    const trace = () => run('({ delivered:captureTrace.delivered, dropped:captureTrace.dropped, maxAckMs:captureTrace.maxAckMs, produced:captureTrace.produced, flushed:captureTrace.flushed, gaps:captureTrace.gaps })');
    const micRow = async () => (await diagnostics())['Mic sent / flushed / suppressed / rejected'].split(' / ').map(Number);
    const rowBefore = await micRow();
    const beforeTrace = await trace();
    await run('captureTrace.maxAckMs = 0');
    const cpu = process.cpuUsage();
    const memoryBefore = process.memoryUsage().rss;
    let peakRss = memoryBefore;
    const sample = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss); }, 50);
    sample.unref();
    const samples = Buffer.alloc(960);
    for (let sample = 0; sample < 480; sample++) samples.writeInt16LE(Math.round(Math.sin(sample / 8) * 1300), sample * 2);
    // Feed paced packets, including a small provider burst, throughout capture.
    // The old test could finish the entire reply before Share was clicked.
    const burst = 400;
    const part = { inlineData: { mimeType: 'audio/pcm;rate=24000', data: samples.toString('base64') } };
    const emit = n => fixture.receive({ serverContent: { modelTurn: { parts: Array(n).fill(part) } } });
    emit(12);
    let delivered = 12;
    const started = performance.now();
    const stream = setInterval(() => {
      const due = Math.min(burst, 12 + Math.floor((performance.now() - started) / 20));
      if (due > delivered) emit(due - delivered);
      delivered = due;
      if (delivered === burst) {
        clearInterval(stream);
        fixture.receive({ serverContent: { turnComplete: true } });
      }
    }, 10);
    stream.unref();
    await until(() => run('window.fixtureEnds > ' + playedBefore), 'playing before capture');
    const shared = await capture();
    await ready();
    assert.ok(await run('window.fixtureEnds < ' + (playedBefore + burst)), 'still playing at Share');
    measurePhase('send');
    assert.ok(delivered < burst, 'provider still streaming at Share');
    await click('Share with Gemini');
    await until(async () => (await vision()).state === 'shared', 'capture shared with the live session');
    measurePhase('switches');
    assert.equal(fixture.video.length, 1);
    assert.equal(fixture.video[0].mimeType, 'image/jpeg');
    const sent = Buffer.from(fixture.video[0].data, 'base64');
    rememberCapture(sent);
    assert.ok(sent.length === shared.bytes && sent[0] === 0xff && sent[1] === 0xd8);
    assert.equal(await denied(`jarvisDesktop.shareVision(${shared.revision})`), true, 'a stale revision cannot resend');
    assert.equal(fixture.video.length, 1);
    await until(() => run("document.querySelector('.vision-chip')?.textContent === 'Screen shared'"), 'shared chip appears');
    assert.match(await run("document.querySelector('.vision-disclosure').textContent"), /does not erase what Gemini already received/);
    await switchTo('companion');
    await until(() => run(`document.querySelector('.companion-vision [role=status]')?.textContent === ${JSON.stringify('Screen shared: ' + shared.source.name)}`), 'Companion shows shared context');
    await switchTo('command');
    await until(() => run('window.fixtureEnds === ' + (playedBefore + burst)), 'reply plays completely while capturing and sharing', 10_000);
    const timeline = (await run('window.fixtureTimeline')).slice(timelineStart);
    const gapMs = 1000 * Math.max(0, ...timeline.slice(1).map(({ when }, i) => when - timeline[i].when - timeline[i].duration));
    clearInterval(sample);
    assert.equal(timeline.length, burst);
    const afterTrace = await trace();
    const micPackets = fixture.micPackets - micBefore;
    const micDelivered = afterTrace.delivered - beforeTrace.delivered;
    const micDropped = afterTrace.dropped - beforeTrace.dropped;
    const micGaps = afterTrace.gaps - beforeTrace.gaps;
    const micFlushed = afterTrace.flushed - beforeTrace.flushed;
    const micQueued = (afterTrace.produced - beforeTrace.produced) - micDelivered - micDropped - micFlushed;
    const [, , suppressedDelta, rejectedDelta] = (await micRow()).map((value, i) => value - rowBefore[i]);
    const usage = process.cpuUsage(cpu);
    const mainCorePercent = Math.round((usage.user + usage.system) / (performance.now() - started) / 10);
    console.log('Vision paced audio', JSON.stringify({ micPackets, micDelivered, micDropped, micGaps, micFlushed, micQueued,
      micSuppressed: suppressedDelta, micRejected: rejectedDelta,
      mainCorePercent, maxAckMs: Math.round(afterTrace.maxAckMs), gapMs, buffers: timeline.length,
      peakMainMiB: Math.round(peakRss / 1048576), rssDeltaMiB: Math.round((peakRss - memoryBefore) / 1048576) }));
    assert.ok(gapMs < 0.001, 'continuous within the same floating-point tolerance as switch stress');
    assert.equal(micDropped, 0, 'no worklet drops while capturing or sharing');
    assert.ok(micDelivered >= 190, 'at least 7.6 seconds of synthetic microphone audio');
    assert.ok(Math.abs(micPackets - micDelivered) <= 1, 'transport matches capture within one in-flight packet');
    // Sequence accounting separates the three loss sources during capture and sharing.
    assert.equal(micGaps, 0, 'contiguous microphone sequence numbers: no worklet overflow');
    assert.equal(micFlushed, 0, 'no queued speech flushed');
    assert.equal(suppressedDelta, 0, 'no renderer suppression while live');
    assert.equal(rejectedDelta, 0, 'no main-process rejection while live');
    assert.ok(micQueued >= 0 && micQueued <= 7, 'every captured frame delivered or still queued (' + micQueued + ')');
    // The diagnostics row refreshes at most every 250 ms, so the exact sent count
    // against the transport is asserted after Stop, when every frame has settled.
    const counters = await diagnostics();
    assert.equal(counters['Underruns / longest'], '0 / 0 ms');
    assert.equal(counters['Overflowed turns'], '0');
    assert.equal(counters['Dropped playback / mic'].split(' / ')[0], '0');
    const status = await snapshot();
    assert.equal(status.voice.id, voiceId);
    assert.equal(status.voice.provider, 'live');
    assert.equal(status.voice.turns, turns + 1);
    assert.equal(contents.getOSProcessId(), rendererPid);
    assert.equal(await run('window.fixtureStreams.length'), 1);
    assert.equal(fixture.connects, 1);
    assert.equal(fixture.closes, 0);

    await until(() => run("[...document.querySelectorAll('.vision-actions button')].some(b => b.textContent === 'Clear')"), 'Clear present');
    await click('Clear');
    await until(async () => (await vision()).state === 'idle' && !(await run("document.querySelector('.vision-preview, .vision-chip')")), 'Clear removes the local copy');
    assert.equal(fixture.video.length, 1);

    await micStage('paced share');
    console.log('Vision pre-marker', JSON.stringify({ blocks, blockMs: loop.max / 1e6 }));
    const checkMarker = process.env.JARVIS_VISION_PROBE === '1' ? await markerProbe(contents) : null;
    measurePhase('picker');
    // Full-screen capture hides Jarvis only for the capture and restores normal visibility.
    await click('Share screen');
    await until(() => run("document.querySelector('.vision-source[aria-label^=\"Capture screen:\"]') !== null"), 'screens are listed');
    measurePhase('screen');
    const screenStart = Date.now();
    await run(`document.querySelector('.vision-source[aria-label^="Capture screen:"]').click()`);
    // An unlocked host may still return a protected or blank display.
    await until(async () => {
      const { state, message } = await vision();
      return state === 'review' || (state === 'idle' && /appears blank/.test(message ?? ''));
    }, 'screen captured for review or rejected as blank', 10_000);
    const screenMs = Date.now() - screenStart;
    measurePhase('review');
    const screenResult = (await vision()).state === 'review' ? 'reviewed' : 'rejected as blank';
    for (const host of BaseWindow.getAllWindows()) if (host !== target) assert.equal(host.isContentProtected(), false, 'protection restored on every host');
    if (checkMarker) assert.equal(screenResult, 'reviewed');
    if (screenResult === 'reviewed') {
      await ready();
      if (checkMarker) await checkMarker();
      await click('Discard');
    }

    await micStage('full screen');
    // Simulate the lock notification without locking the machine.
    await choose();
    powerMonitor.emit('lock-screen');
    await until(async () => (await vision()).state === 'idle', 'lock clears the offer');
    assert.equal(await denied('jarvisDesktop.listVisionSources()'), true);
    powerMonitor.emit('unlock-screen');
    // Leave one shared image for the interruption and Stop checks that follow.
    await capture();
    await ready();
    await new Promise(resolve => setTimeout(resolve, 20));
    clearInterval(timer);
    loop.disable();
    // AC2 bounds the main-thread block per capture. Presentation switches are
    // native window transfers covered by the cockpit stress gates and reported here.
    const captureBlockMs = Math.max(...['picker', 'display', 'review', 'send', 'screen'].map(name => blocks[name] || 0));
    const blockMs = captureBlockMs;
    console.log('Vision latency', JSON.stringify({ ...timings, blockMs, wholeFlowBlockMs: Math.round(Math.max(firstBlock, loop.max / 1e6)),
      switchBlockMs: blocks.switches || 0, blocks, screenMs, screenResult, retries }));
    assert.ok(blockMs <= 120, 'AC2 main event-loop budget per capture');
    // Every capture is now of a whole display, so each carries the display budget.
    assert.ok(Math.max(...timings.captureMs) <= 1000 && screenMs <= 1000, 'AC2 capture latency');
    await click('Share with Gemini');
    await until(async () => (await vision()).state === 'shared', 'second share');
    await micStage('second share');
    const images = readdirSync(profile, { recursive: true }).filter(name => /\.(jpe?g|png|bmp)$/i.test(String(name)));
    assert.deepEqual(images, [], 'no screen image is written to the profile');
    rememberCapture(Buffer.from(fixture.video[1].data, 'base64'));
    const storage = scanForCaptureCopies(visionStartedAt);
    console.log('AC7 during Vision', JSON.stringify({ ...storage, needles: captureNeedles.length }));
    assert.ok(storage.scanned > 0, 'temporary storage scan saw files');
    assert.equal(storage.profileImages, 0, 'no image file in the profile');
    assert.equal(storage.captureCopies, 0, 'no copy of captured bytes in the temp folder');
    await run(`document.querySelector('[aria-label="Close Live Context"]').click()`);
    await micStage('AC7 scan');
    const micLoss = micStages.map(stage => ({ label: stage.label, dropped: stage.dropped - micStages[0].dropped, gaps: stage.gaps - micStages[0].gaps, flushed: stage.flushed - micStages[0].flushed }));
    console.log('Vision microphone continuity', JSON.stringify(micLoss));
    const nativeDuringVision = Object.fromEntries(Object.entries(nativeSourceCalls).map(([kind, count]) => [kind, count - nativeAtVisionStart[kind]]));
    console.log('Vision native source requests', JSON.stringify({ duringVision: nativeDuringVision, session: nativeSourceCalls }));
    assert.equal(nativeSourceCalls.window, 0, 'no native window enumeration in the December beta');
    assert.equal(nativeSourceCalls.other, 0, 'no other native source kind');
    assert.ok(nativeDuringVision.screen >= 8, 'display requests were observed');
    const visionMic = micLoss.at(-1);
    assert.equal(visionMic.dropped, 0, 'no microphone overflow anywhere in the protected-fixture Vision phase');
    assert.equal(visionMic.gaps, 0, 'contiguous microphone sequence across the protected-fixture Vision phase');
    console.log(`Vision smoke passed: source list ${timings.listMs.join('/')} ms, display capture ${timings.captureMs.join('/')} ms, longest main-thread block ${blockMs} ms, ${review.width}x${review.height} ${review.bytes} B, share during playback without gaps, protected window open in another process, zero native window requests, Jarvis windows excluded, full screen ${screenResult}, nothing stored, explained retries ${retries.length}`);
  } finally {
    clearInterval(watchState);
    target.destroy();
    protectedFixture.kill();
  }
}

async function run() {
  if (!appearanceBenchmark) return smoke();
  await until(() => findHost('Jarvis Command Center')?.isVisible(), 'Command Center appeared');
  const contents = webContents.getAllWebContents().find(wc => wc.getURL() === origin);
  if (benchmarkVisibility) contents.setBackgroundThrottling(false);
  await require('./desktop-appearance-benchmark.cjs').measure({
    contents, fixture, selectAppearance, until, findHost,
  });
  clearTimeout(timeout);
  verified = true;
  app.quit();
}

void run().catch(async (error) => {
  if (audioTracePath) {
    const contents = webContents.getAllWebContents().find(wc => wc.getURL() === origin);
    const rendererTrace = await contents?.executeJavaScript('window.audioStressTrace').catch(() => null);
    if (rendererTrace) writeFileSync(audioTracePath + '.failed', JSON.stringify({nativeTransfers, replayStallMs, mainTrace, rendererTrace, error: error.message}));
  }
  clearTimeout(timeout);
  console.error(error);
  console.error('Smoke lifecycle', JSON.stringify({ unrequestedMinimizes: unrequestedMinimizes(), trace: lifecycle.slice(-80) }));
  app.exit(1);
});

// Chromium can retain cache files until process exit.
process.on('exit', () => {
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* temporary profile */ }
});
