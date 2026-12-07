const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { app, BaseWindow, WebContentsView, ipcMain, powerSaveBlocker, screen, session } = require('electron');
const { WindowPresentation } = require('../../dist/desktop-main/presentation.cjs');
const variant = process.argv.find(arg => ['hud', 'glass', 'baseline'].includes(arg)) || 'glass';
const mode = process.argv.find(arg => ['--measure', '--verify', '--record'].includes(arg));
if (mode) app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const buildDirectory = path.resolve(__dirname, '../../dist/visual-spike');
app.setPath('userData', path.join(app.getPath('temp'), 'jarvis-rendering-study'));

app.whenReady().then(async () => {
  const partition = session.fromPartition('visual-spike');
  partition.setPermissionCheckHandler(() => false);
  partition.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  partition.setDisplayMediaRequestHandler((_request, callback) => callback(null));
  partition.webRequest.onBeforeRequest((request, callback) => {
    let allowed = false;
    const resource = new URL(request.url);
    if (resource.protocol === 'file:' && !resource.hostname) {
      const relative = path.relative(buildDirectory, fileURLToPath(resource));
      allowed = relative === 'index.html' || /^assets[\\/]index-[\w-]+\.(?:js|css)$/.test(relative);
    }
    callback({ cancel: !allowed });
  });
  const shell = new BaseWindow({ title: 'Jarvis rendering study', width: 890, height: 710, minWidth: 560, minHeight: 470, show: false, backgroundColor: '#070d17' });
  const mini = new BaseWindow({ title: 'Jarvis study companion', width: 224, height: 88, show: false, frame: false, resizable: false, backgroundColor: '#070d17' });
  shell.removeMenu();
  const view = new WebContentsView({ webPreferences: { session: partition, preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const wc = view.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', event => event.preventDefault());
  wc.on('will-frame-navigate', event => event.preventDefault());
  wc.on('will-attach-webview', event => event.preventDefault());
  const presenter = new WindowPresentation(shell, mini, view, screen);
  const visibility = (win, visible) => {
    if (!wc.isDestroyed() && presenter.window === win) wc.send('visual-spike:visible', visible);
  };
  for (const win of [shell, mini]) {
    for (const event of ['minimize', 'hide']) win.on(event, () => visibility(win, false));
    for (const event of ['restore', 'show']) win.on(event, () => visibility(win, true));
  }
  const url = pathToFileURL(path.resolve(__dirname, '../../dist/visual-spike/index.html'));
  url.searchParams.set('variant', variant);
  ipcMain.handle('visual-spike:window', (event, name) => {
    if (event.sender !== wc || event.senderFrame !== wc.mainFrame || event.senderFrame.url !== url.href) throw new Error('Unknown sender');
    switch (name) {
      case 'float': presenter.switchTo('companion'); break;
      case 'restore': presenter.switchTo('command'); break;
      case 'expand': presenter.setExpanded(!presenter.expanded); break;
      case 'pin': presenter.setPinned(!presenter.pinned); break;
      case 'close': setImmediate(() => app.quit()); break;
      default: throw new Error('Unknown window action');
    }
    if (name === 'restore' || name === 'float') {
      const active = presenter.window;
      visibility(active, active.isVisible() && !active.isMinimized());
    }
    return { compact: presenter.mode === 'companion', expanded: presenter.expanded, pinned: presenter.pinned };
  });
  let disposing = false;
  const dispose = () => {
    if (disposing) return;
    disposing = true;
    if (!wc.isDestroyed()) wc.close();
    for (const win of [mini, shell]) if (!win.isDestroyed()) win.destroy();
    app.quit();
  };
  shell.on('closed', dispose);
  mini.on('closed', dispose);
  screen.on('display-removed', presenter.recoverPosition);
  await wc.loadURL(url.href);
  shell.show();
  if (mode) shell.moveTop();
  if (mode) {
    wc.debugger.attach();
    await wc.debugger.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
    });
    console.log('Running', mode, variant, await wc.executeJavaScript('[document.hidden,matchMedia("(prefers-reduced-motion: reduce)").matches,study.engine.stats().backend]'));
    const deadline = setTimeout(() => { console.error('Experiment timed out', mode, variant); app.exit(1); }, mode === '--measure' ? 420000 : 110000);
    const awake = mode === '--measure' ? powerSaveBlocker.start('prevent-display-sleep') : undefined;
    try {
      await require('./evidence.cjs').run({ mode, variant, wc, shell, mini, presenter });
    } finally {
      if (awake !== undefined) powerSaveBlocker.stop(awake);
    }
    clearTimeout(deadline);
    app.exit(0);
  }
}).catch(error => { console.error(error); app.exit(1); });
