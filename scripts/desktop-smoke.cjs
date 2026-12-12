const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { mkdtempSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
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
      fixture.receive = params.callbacks.onmessage;
      fixture.receive({ setupComplete: {} });
      return {
        close() { fixture.closes++; },
        sendRealtimeInput(input) {
          if (input.audio) fixture.micPackets++;
          if (input.video) fixture.video.push(input.video);
        },
      };
    });
  }
};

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
}, appearanceBenchmark ? 360_000 : 60_000);

// Let the test observe asynchronous native close events before Electron exits.
let verified = false;
app.on('before-quit', event => { if (!verified) event.preventDefault(); });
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
    'listVisionSources', 'captureVision', 'visionPreviewReady', 'shareVision', 'cancelVision', 'clearVision', 'getVisionPreview',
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
  window.minimize();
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
    window.captureTrace = { phases: [], losses: [], delivered: 0, dropped: 0, maxAckMs: 0 };
    const trace = window.captureTrace;
    const captureNode = AudioWorkletNode;
    window.AudioWorkletNode = class extends captureNode {
      constructor(context, name, options) {
        super(context, name, options);
        if (name !== 'voice-capture') return;
        let receivedAt;
        this.port.addEventListener('message', ({data}) => {
          receivedAt = performance.now();
          window.__audioStress?.('mic-received', data.dropped);
          trace.delivered++;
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
    window.minimize();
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
  await click('Reconnect');
  await until(async () => (await snapshot()).micReady, 'fresh session ready');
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
  assert.equal(fixture.closes, 3);
  console.log('Shared lifecycle passed: one stream and connection across mode changes, all 120 buffers played, settings isolated, capture and transport released');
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
    const during = count(nativeImage.createFromDataURL(await contents.executeJavaScript("document.querySelector('.vision-preview img').src")));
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
  const sourceButton = `document.querySelector('[aria-label=${JSON.stringify('Capture window: ' + fixtureName)}]')`;
  for (const expression of [
    "jarvisDesktop.captureVision('window:1:0')", 'jarvisDesktop.captureVision(42)', "jarvisDesktop.captureVision('00000000-0000-4000-8000-000000000000')",
    'jarvisDesktop.visionPreviewReady(1)', 'jarvisDesktop.visionPreviewReady(1,1)', 'jarvisDesktop.shareVision(1)', 'jarvisDesktop.shareVision(-1)', "jarvisDesktop.getVisionPreview('1')", 'jarvisDesktop.cancelVision(1)',
    'jarvisDesktop.listVisionSources(true)',
  ]) assert.equal(await denied(expression), true, expression + ' is rejected');

  // A visible window with a known colour, captured through the production path and the real Windows capturer.
  const target = new BrowserWindow({ x: 60, y: 60, width: 420, height: 300, show: true, backgroundColor: '#1d7f6e', title: fixtureName });
  target.on('page-title-updated', event => event.preventDefault());
  let measurePhase = () => {};
  const choose = async () => {
    measurePhase('picker');
    if (target.isMinimized()) target.restore();
    await until(() => run("[...document.querySelectorAll('.vision-actions button')].some(b => b.textContent === 'Share screen' && !b.disabled)"), 'picker can start');
    await click('Share screen');
    await until(async () => (await vision()).state === 'choosing', 'source selection starts');
    try {
      await until(() => run(sourceButton + ' !== null'), 'real Windows sources are listed', 10_000);
    } catch (error) {
      console.log('Picker diagnostic', { state: (await vision()).state, minimized: target.isMinimized(),
        offeredCount: await run("document.querySelectorAll('.vision-source').length"), desktop: powerMonitor.getSystemIdleState(1) });
      throw error;
    }
  };
  const timings = { listMs: [], captureMs: [] };
  const shareButton = "[...document.querySelectorAll('button')].find(b => b.textContent === 'Share with Gemini')";
  const ready = () => until(() => run(shareButton + '?.disabled === false'), 'decoded review ready');
  const capture = async () => {
    let mark = Date.now();
    await choose();
    timings.listMs.push(Date.now() - mark);
    mark = Date.now();
    measurePhase('window');
    await run(sourceButton + '.click()');
    await until(async () => (await vision()).state === 'review', 'fixture window captured for review', 10_000);
    timings.captureMs.push(Date.now() - mark);
    measurePhase('review');
    return vision();
  };
  try {
    await new Promise(resolve => setTimeout(resolve, 400));
    await run(`document.querySelector('[aria-label="Live Context"]').click()`);
    await until(() => run("!document.querySelector('#live-context').hidden"), 'Live Context opens');
    await choose();
    const offered = await run("[...document.querySelectorAll('.vision-source')].map(button => button.getAttribute('aria-label'))");
    assert.ok(!offered.some(name => /Jarvis (Command Center|Companion|Control Panel)/.test(name)), 'Jarvis windows are never offered');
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
    await run(`window.originalDecode = HTMLImageElement.prototype.decode;
      HTMLImageElement.prototype.decode = () => Promise.reject(new Error("Synthetic decode failure")); undefined`);
    const review = await capture();
    await until(() => run("document.querySelector('.vision-card').textContent.includes('Retry preview')"), 'decode failure offers retry');
    assert.equal(await run(shareButton + '.disabled'), true);
    await click('Share with Gemini');
    assert.equal(fixture.video.length, 0);
    await run('HTMLImageElement.prototype.decode = window.originalDecode; undefined');
    await click('Retry preview');
    await ready();
    const firstBlock = loop.max / 1e6;
    assert.ok(review.width <= 1280 && review.height <= 1280 && review.bytes <= 1024 * 1024 && review.bytes > 0);
    await until(() => run("document.querySelector('.vision-preview img')?.naturalWidth > 0"), 'review preview renders under the CSP');
    const decoded = nativeImage.createFromDataURL(await run(`jarvisDesktop.getVisionPreview(${review.revision})`));
    const { width, height } = decoded.getSize();
    const bitmap = decoded.toBitmap();
    const centre = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
    const pixel = [bitmap[centre + 2], bitmap[centre + 1], bitmap[centre]];
    assert.ok(Math.abs(pixel[0] - 0x1d) < 24 && Math.abs(pixel[1] - 0x7f) < 24 && Math.abs(pixel[2] - 0x6e) < 24, 'captured fixture colour ' + pixel);
    assert.equal(fixture.video.length, 0, 'nothing is sent before Share');
    await switchTo('companion');
    await until(() => run("document.querySelector('.companion-vision [role=status]')?.textContent.includes('awaiting review')"), 'Companion shows the pending review');
    await switchTo('command');
    assert.equal((await vision()).state, 'review', 'presentation changes keep the review');
    assert.ok((await vision()).revision > review.revision, 'remount invalidates stale review grants');
    await ready();
    await click('Discard');
    await until(async () => (await vision()).state === 'idle', 'discard returns to idle');
    assert.equal(fixture.video.length, 0, 'discard sends nothing');

    // Share while a reply is playing and the microphone keeps streaming.
    const playedBefore = await run('window.fixtureEnds');
    const timelineStart = await run('window.fixtureTimeline.length');
    const micBefore = fixture.micPackets;
    const trace = () => run('({ delivered:captureTrace.delivered, dropped:captureTrace.dropped, maxAckMs:captureTrace.maxAckMs })');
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
    assert.ok(sent.length === shared.bytes && sent[0] === 0xff && sent[1] === 0xd8);
    assert.equal(await denied(`jarvisDesktop.shareVision(${shared.revision})`), true, 'a stale revision cannot resend');
    assert.equal(fixture.video.length, 1);
    await until(() => run("document.querySelector('.vision-chip')?.textContent === 'Screen shared'"), 'shared chip appears');
    assert.match(await run("document.querySelector('.vision-disclosure').textContent"), /does not erase what Gemini already received/);
    await switchTo('companion');
    await until(() => run(`document.querySelector('.companion-vision [role=status]')?.textContent === 'Screen shared: ${fixtureName}'`), 'Companion shows shared context');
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
    const usage = process.cpuUsage(cpu);
    const mainCorePercent = Math.round((usage.user + usage.system) / (performance.now() - started) / 10);
    console.log('Vision paced audio', JSON.stringify({ micPackets, micDelivered, micDropped,
      mainCorePercent, maxAckMs: Math.round(afterTrace.maxAckMs), gapMs, buffers: timeline.length,
      peakMainMiB: Math.round(peakRss / 1048576), rssDeltaMiB: Math.round((peakRss - memoryBefore) / 1048576) }));
    assert.ok(gapMs < 0.001, 'continuous within the same floating-point tolerance as switch stress');
    assert.equal(micDropped, 0, 'no worklet drops while capturing or sharing');
    assert.ok(micDelivered >= 190, 'at least 7.6 seconds of synthetic microphone audio');
    assert.ok(Math.abs(micPackets - micDelivered) <= 1, 'transport matches capture within one in-flight packet');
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
    const blockMs = Math.max(firstBlock, loop.max / 1e6);
    console.log('Vision latency', JSON.stringify({ ...timings, blockMs, blocks, screenMs, screenResult }));
    assert.ok(blockMs <= 120, 'AC2 main event-loop budget');
    assert.ok(Math.max(...timings.captureMs) <= 1500 && screenMs <= 1000, 'AC2 capture latency');
    await click('Share with Gemini');
    await until(async () => (await vision()).state === 'shared', 'second share');
    const images = readdirSync(profile, { recursive: true }).filter(name => /\.(jpe?g|png|bmp)$/i.test(String(name)));
    assert.deepEqual(images, [], 'no screen image is written to the profile');
    await run(`document.querySelector('[aria-label="Close Live Context"]').click()`);
    console.log(`Vision smoke passed: source list ${timings.listMs.join('/')} ms, window capture ${timings.captureMs.join('/')} ms, longest main-thread block ${blockMs} ms, ${review.width}x${review.height} ${review.bytes} B, share during playback without gaps, Jarvis windows excluded, full screen ${screenResult}, nothing stored`);
  } finally {
    target.destroy();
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
  app.exit(1);
});

// Chromium can retain cache files until process exit.
process.on('exit', () => {
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* temporary profile */ }
});
