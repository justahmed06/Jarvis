import { app, BrowserWindow, ipcMain, protocol, session, type IpcMainInvokeEvent } from 'electron';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { readLiveConfig } from './live-config.cjs';
import { CAPTURE_BYTES, LiveVoiceSession } from './live-session.cjs';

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

  const contentType = pathname === '/index.html' ? 'text/html; charset=utf-8'
    : /^\/assets\/(?:index|capture\.worklet)-[a-zA-Z0-9_-]+\.js$/.test(pathname) ? 'text/javascript; charset=utf-8'
    : /^\/assets\/[a-zA-Z0-9_-]+\.css$/.test(pathname) ? 'text/css; charset=utf-8'
    : null;
  if (!contentType) return new Response(null, { status: 404 });

  try {
    const bytes = await readFile(path.join(rendererDir, pathname.slice(1)));
    return new Response(new Uint8Array(bytes), {
      headers: { 'Content-Type': contentType, 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff' },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}

async function start(): Promise<void> {
  const desktopSession = session.fromPartition(partition);
  const voice = new LiveVoiceSession(readLiveConfig(), (event) => {
    const contents = commandCenter?.webContents;
    if (contents && !contents.isDestroyed() && contents.getURL() === home) contents.send('voice:event', event);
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

  function assertSender(event: IpcMainInvokeEvent) {
    const contents = commandCenter?.webContents;
    const frame = event.senderFrame;
    if (!contents || !frame || event.sender !== contents || frame !== contents.mainFrame || frame.url !== home) {
      throw new Error('Session status request denied');
    }
  }
  const handle = <Args extends unknown[]>(
    channel: string, validate: (args: unknown[]) => args is Args, run: (...args: Args) => void,
  ) => {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      assertSender(event);
      if (!validate(args)) throw new Error('Voice request denied');
      run(...args);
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
  handle('voice:start', noArgs, () => voice.start());
  handle('voice:stop', noArgs, () => voice.stop());
  handle('voice:mute', (args): args is [number, boolean] => args.length === 2 && isId(args[0]) && typeof args[1] === 'boolean',
    (id: number, muted: boolean) => voice.mute(id, muted));
  handle('voice:interrupt', oneId, (id: number) => voice.interrupt(id));
  handle('voice:audio', (args): args is [number, Uint8Array] => args.length === 2 && isId(args[0])
    && args[1] instanceof Uint8Array && args[1].byteLength === CAPTURE_BYTES,
    (id: number, pcm: Uint8Array) => voice.sendAudio(id, pcm));

  const window = new BrowserWindow({
    title: 'Jarvis Command Center',
    width: 960,
    height: 680,
    minWidth: 420,
    minHeight: 360,
    show: false,
    backgroundColor: '#0f111a',
    webPreferences: {
      partition,
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      devTools: false,
    },
  });
  commandCenter = window;
  window.removeMenu();
  window.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) voice.stop();
  });
  window.webContents.on('will-frame-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('render-process-gone', () => voice.stop());
  window.on('closed', () => {
    commandCenter = null;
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
