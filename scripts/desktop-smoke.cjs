const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const profile = mkdtempSync(path.join(tmpdir(), 'jarvis-desktop-smoke-'));
app.setPath('userData', profile);
const origin = 'jarvis://desktop/index.html';
const created = new Promise((resolve) => app.once('browser-window-created', (_event, window) => resolve(window)));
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
  assert.deepEqual(await contents.executeJavaScript('Object.keys(window.jarvisDesktop)'), ['getSessionStatus']);
  assert.deepEqual(await contents.executeJavaScript('window.jarvisDesktop.getSessionStatus()'), { provider: 'disconnected' });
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
  } finally {
    otherWindow.destroy();
  }
  clearTimeout(timeout);
  console.log('Desktop smoke passed: isolated renderer, status IPC, denied payload and sender, blocked navigation and popups');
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
