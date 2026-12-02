import { app, BrowserWindow, ipcMain, protocol, screen, session, type IpcMainInvokeEvent } from 'electron';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { readLiveConfig } from './live-config.cjs';
import { CAPTURE_BYTES, LiveVoiceSession } from './live-session.cjs';

import { WindowPresentation } from './presentation.cjs';
import type { CockpitSnapshot, Presentation } from './session-status.cjs';

const settingsUrl = 'jarvis://desktop/settings.html';
const scheme = 'jarvis';
const home = 'jarvis://desktop/index.html';
const partition = 'jarvis-desktop';
const rendererDir = path.join(__dirname, '../desktop-renderer');
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
let commandCenter: BrowserWindow | null = null;

app.enableSandbox();
protocol.registerSchemesAsPrivileged([
  { scheme, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

async function serveRenderer(request: Request): Promise<Response> {
  const { hostname, host, pathname, username, password, search } = new URL(request.url);
  if (request.method !== 'GET' || hostname !== 'desktop' || host !== hostname || username || password || search) {
    return new Response(null, { status: 404 });
  }

  const contentType = (pathname === '/index.html' || pathname === '/settings.html') ? 'text/html; charset=utf-8'
    : /^\/assets\/(?:index|capture\.worklet)-[a-zA-Z0-9_-]+\.js$/.test(pathname) ? 'text/javascript; charset=utf-8'
    : /^\/assets\/[a-zA-Z0-9_-]+\.css$/.test(pathname) ? 'text/css; charset=utf-8'
    : null;
  if (!contentType) return new Response(null, { status: 404 });

  try {
    const bytes = await readFile(path.join(rendererDir, pathname === '/settings.html' ? 'index.html' : pathname.slice(1)));
    return new Response(new Uint8Array(bytes), {
      headers: { 'Content-Type': contentType, 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff' },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}

async function start(): Promise<void> {
  const desktopSession = session.fromPartition(partition);
  let panel: BrowserWindow | null = null;
  let presentation: WindowPresentation;
  let revision = 0;
  let micReady = false;
  function snapshot(): CockpitSnapshot {
    return { revision, mode: presentation.mode, voice: voice.snapshot(), micReady };
  }
  function publish() {
    revision++;
    for (const [window, url] of [[commandCenter, home], [panel, settingsUrl]] as const) {
      if (window && !window.isDestroyed() && window.webContents.getURL() === url) {
        window.webContents.send('cockpit:changed', snapshot());
      }
    }
  }

  const voice = new LiveVoiceSession(readLiveConfig(), (event) => {
    const contents = commandCenter?.webContents;
    if (contents && !contents.isDestroyed() && contents.getURL() === home) contents.send('voice:event', event);
    if (event.type === 'status') {
      if (event.status.provider !== 'live') micReady = false;
      publish();
    }
  });
  const canUseMicrophone = (contents: Electron.WebContents | null, topFrame: boolean, url?: string) =>
    voice.canCapture() && topFrame && contents === commandCenter?.webContents && url === home;

  desktopSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
    permission === 'media' && details.mediaType === 'audio'
    && canUseMicrophone(contents, details.isMainFrame, details.requestingUrl));
  desktopSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const media = details as Electron.MediaAccessPermissionRequest;
    callback(permission === 'media' && media.mediaTypes?.length === 1 && media.mediaTypes[0] === 'audio'
      && canUseMicrophone(contents, details.isMainFrame, details.requestingUrl));
  });
  desktopSession.setDisplayMediaRequestHandler((_request, callback) => callback(null));
  desktopSession.protocol.handle(scheme, serveRenderer);

  function assertSender(event: IpcMainInvokeEvent, allowPanel = false) {
    const fromPanel = allowPanel && panel && event.sender === panel.webContents;
    const contents = fromPanel ? panel?.webContents : commandCenter?.webContents;
    const frame = event.senderFrame;
    if (!contents || !frame || event.sender !== contents || frame !== contents.mainFrame || frame.url !== (fromPanel ? settingsUrl : home)) {
      throw new Error('Session status request denied');
    }
  }
  const handle = <Args extends unknown[]>(
    channel: string, validate: (args: unknown[]) => args is Args, run: (...args: Args) => void,
  ) => {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      assertSender(event);
      if (!validate(args)) throw new Error('Voice request denied');
      return run(...args);
    });
  };
  const noArgs = (args: unknown[]): args is [] => args.length === 0;
  const isId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
  const oneId = (args: unknown[]): args is [number] => args.length === 1 && isId(args[0]);
  ipcMain.handle('session:get-status', (event, ...payload: unknown[]) => {
    assertSender(event);
    if (!noArgs(payload)) throw new Error('Session status request denied');
    return voice.snapshot();
  });
  ipcMain.handle('cockpit:get', (event, ...args: unknown[]) => {
    assertSender(event, true);
    if (!noArgs(args)) throw new Error('Cockpit request denied');
    return snapshot();
  });
  handle('cockpit:presentation', (args): args is [Presentation] =>
    args.length === 1 && (args[0] === 'companion' || args[0] === 'command'), (mode) => {
    if (presentation.mode !== mode) { presentation.switchTo(mode); publish(); }
  });
  handle('voice:capture-ready', oneId, (id) => {
    const status = voice.snapshot();
    if (status.id === id && status.provider === 'live' && !micReady) { micReady = true; publish(); }
  });
  handle('cockpit:settings', noArgs, async () => {
    if (panel) { if (panel.isMinimized()) panel.restore(); panel.focus(); return; }
    const window = createWindow('Jarvis Control Panel', 'settings-preload.cjs', 480, 380);
    panel = window;
    window.on('closed', () => { panel = null; });
    window.webContents.on('render-process-gone', () => window.destroy());
    try {
      await window.loadURL(settingsUrl);
      if (!window.isDestroyed()) window.show();
    } catch {
      if (!window.isDestroyed()) { window.destroy(); throw new Error('Control Panel unavailable'); }
    }
  });
  handle('voice:start', noArgs, () => voice.start());
  handle('voice:stop', noArgs, () => voice.stop());
  handle('voice:mute', (args): args is [number, boolean] => args.length === 2 && isId(args[0]) && typeof args[1] === 'boolean',
    (id: number, muted: boolean) => voice.mute(id, muted));
  handle('voice:interrupt', oneId, (id: number) => voice.interrupt(id));
  handle('voice:audio', (args): args is [number, Uint8Array] => args.length === 2 && isId(args[0])
    && args[1] instanceof Uint8Array && args[1].byteLength === CAPTURE_BYTES,
    (id: number, pcm: Uint8Array) => voice.sendAudio(id, pcm));

  function createWindow(title: string, preload: string, width: number, height: number) {
    const window = new BrowserWindow({
      title, width, height,
      minWidth: 420,
      minHeight: 360,
      show: false,
      backgroundColor: '#0f111a',
      webPreferences: {
        partition,
        preload: path.join(__dirname, preload),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        devTools: false,
      },
    });
    window.removeMenu();
    window.on('page-title-updated', event => event.preventDefault());
    window.webContents.on('will-frame-navigate', (event) => event.preventDefault());
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    return window;
  }
  const window = createWindow('Jarvis Command Center', 'preload.cjs', 960, 680);
  commandCenter = window;
  presentation = new WindowPresentation(window, screen);
  screen.on('display-removed', presentation.recoverPosition);
  screen.on('display-metrics-changed', presentation.recoverPosition);
  window.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) voice.stop();
  });
  window.webContents.on('render-process-gone', () => window.destroy());
  window.on('closed', () => {
    screen.removeListener('display-removed', presentation.recoverPosition);
    screen.removeListener('display-metrics-changed', presentation.recoverPosition);
    commandCenter = null;
    panel?.destroy();
    voice.stop();
  });
  await window.loadURL(home);
  window.show();
}

app.on('window-all-closed', () => app.quit());
void app.whenReady().then(start).catch(() => {
  console.error('Jarvis Command Center failed to start.');
  app.exit(1);
});
