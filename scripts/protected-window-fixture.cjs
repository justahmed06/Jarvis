// Smoke helper: a synthetic content-protected window in its own Electron process.
// Before the December beta restriction, Windows' window enumeration stalled Jarvis's
// main process for 2.5–2.7 s while a window like this was open. Prints "ready <protected>".
const { app, BrowserWindow, screen } = require('electron');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

app.setPath('userData', mkdtempSync(path.join(tmpdir(), 'jarvis-protected-fixture-')));
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const area = screen.getPrimaryDisplay().workArea;
  const win = new BrowserWindow({ x: area.x + 20, y: area.y + area.height - 220, width: 320, height: 200,
    show: false, frame: false, skipTaskbar: true, focusable: false, backgroundColor: '#ff8800', title: 'Jarvis Protected Fixture' });
  win.setContentProtection(true);
  win.setAlwaysOnTop(true);
  await win.loadURL('data:text/html,' + encodeURIComponent('<body style="margin:0;background:#ff8800"></body>'));
  win.showInactive();
  await win.webContents.executeJavaScript('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r())))');
  process.stdout.write(`ready ${win.isContentProtected()} ${JSON.stringify(win.getBounds())}\n`);
});
