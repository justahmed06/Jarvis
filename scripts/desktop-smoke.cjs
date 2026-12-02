const assert = require('node:assert/strict');
const { mkdtempSync, readdirSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const profile = mkdtempSync(path.join(tmpdir(), 'jarvis-desktop-smoke-'));
app.setPath('userData', profile);
const origin = 'jarvis://desktop/index.html';
const created = new Promise((resolve) => app.once('browser-window-created', (_event, window) => resolve(window)));
const displayMediaHandlers = new WeakMap();
const permissionChecks = new WeakMap();
const permissionRequests = new WeakMap();
app.on('session-created', (desktopSession) => {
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
}, 20_000);

require('../dist/desktop-main/main.cjs');

async function smoke() {
  const window = await created;
  await new Promise((resolve) => window.once('show', resolve));
  const contents = window.webContents;
  assert.equal(contents.getURL(), origin);
  assert.equal(contents.getLastWebPreferences().sandbox, true);
  assert.equal(contents.getLastWebPreferences().contextIsolation, true);
  assert.equal(contents.getLastWebPreferences().nodeIntegration, false);
  assert.deepEqual(await contents.executeJavaScript('[typeof require, typeof process]'), ['undefined', 'undefined']);
  assert.deepEqual(await contents.executeJavaScript('Object.keys(window.jarvisDesktop)'), [
    'getSessionStatus', 'startVoice', 'stopVoice', 'muteVoice', 'interruptVoice', 'sendVoiceAudio', 'onVoiceEvent',
  ]);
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
      if (document.querySelector('[role=status]')?.textContent === 'Provider disconnected') resolve(true);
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
      preload: path.join(__dirname, '../dist/desktop-main/preload.cjs'),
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
  } finally {
    otherWindow.destroy();
  }
  clearTimeout(timeout);
  console.log('Desktop smoke passed: isolated renderer, voice IPC validation, idle microphone denied, display capture denied, navigation and popups blocked');
  window.close();
}

void smoke().catch((error) => {
  clearTimeout(timeout);
  console.error(error);
  app.exit(1);
});

// Chromium can retain cache files until process exit.
process.on('exit', () => {
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* temporary profile */ }
});
