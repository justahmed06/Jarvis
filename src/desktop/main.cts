import { app, BrowserWindow, ipcMain, protocol, session } from 'electron';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { DesktopSessionStatus } from './session-status.cjs';

const scheme = 'jarvis';
const home = 'jarvis://desktop/index.html';
const partition = 'jarvis-desktop';
const rendererDir = path.join(__dirname, '../desktop-renderer');
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
let commandCenter: BrowserWindow | null = null;
const status: DesktopSessionStatus = { provider: 'disconnected' };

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
    : /^\/assets\/[a-zA-Z0-9_-]+\.js$/.test(pathname) ? 'text/javascript; charset=utf-8'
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
  desktopSession.setPermissionCheckHandler(() => false);
  desktopSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  desktopSession.setDisplayMediaRequestHandler((_request, callback) => callback(null));
  desktopSession.protocol.handle(scheme, serveRenderer);

  ipcMain.handle('session:get-status', (event, ...payload: unknown[]): DesktopSessionStatus => {
    const contents = commandCenter?.webContents;
    const frame = event.senderFrame;
    if (!contents || !frame || event.sender !== contents || frame !== contents.mainFrame || frame.url !== home || payload.length !== 0) {
      throw new Error('Session status request denied');
    }
    return status;
  });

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
  window.webContents.on('will-frame-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.on('closed', () => { commandCenter = null; });
  await window.loadURL(home);
  window.show();
}

app.on('window-all-closed', () => app.quit());
void app.whenReady().then(start).catch(() => {
  console.error('Jarvis Command Center failed to start.');
  app.exit(1);
});
