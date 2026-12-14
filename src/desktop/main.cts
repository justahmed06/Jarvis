import { app, BaseWindow, BrowserWindow, desktopCapturer, dialog, ipcMain, powerMonitor, protocol, screen, session, WebContentsView, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { readLiveConfig } from './live-config.cjs';
import { CAPTURE_BYTES, LiveVoiceSession } from './live-session.cjs';

import { WindowPresentation } from './presentation.cjs';
import type { CockpitSnapshot, Presentation } from './session-status.cjs';
import { defaultPreferences, panelStatus, personalityInstruction, preferencePatch, PreferenceStore } from './preferences.cjs';
import type { PanelStatus, Preferences } from './preference-types.js';
import { configureWindowsCapture, WindowProtection } from './window-protection.cjs';
import { displaysOnly, VISION_TOKEN, VisionController } from './vision.cjs';
import { actionDeclaration, ExecutionController, showApproval } from './execution.cjs';
import { createNativeOps, type Elevation } from './windows-launch.cjs';
import { StartGuard } from './start-guard.cjs';

const settingsUrl = 'jarvis://desktop/settings.html';
const scheme = 'jarvis';
const home = 'jarvis://desktop/index.html';
const partition = 'persist:jarvis-desktop';
const rendererDir = path.join(__dirname, '../desktop-renderer');
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

app.enableSandbox();
configureWindowsCapture(app.commandLine);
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
  const desktopSession = session.fromPartition(partition, { cache: false });
  const config = readLiveConfig();
  const preferences = new PreferenceStore(path.join(app.getPath('userData'), 'cockpit-preferences.json'), defaultPreferences(config));
  await preferences.load();
  let panel: BrowserWindow | null = null;
  let primary: WebContents | null = null;
  let presentation: WindowPresentation;
  let revision = 0;
  let micReady = false;
  let visible = false;
  let panelVisible = false;
  let transcribing = false;
  let reported: PanelStatus = { microphones: [] };
  function snapshot(): CockpitSnapshot {
    return { revision, mode: presentation.mode, expanded: presentation.expanded, pinned: presentation.pinned, visible,
      voice: voice.snapshot(), micReady, preferences: preferences.current, preferenceWarning: preferences.warning, panelVisible, transcribing,
      vision: vision.status, execution: execution.status };
  }
  function publish() {
    revision++;
    for (const [contents, url] of [[primary, home], [panel?.webContents, settingsUrl]] as const) {
      if (contents && !contents.isDestroyed() && contents.getURL() === url) {
        contents.send('cockpit:changed', snapshot());
      }
    }
  }

  const voice = new LiveVoiceSession(config, (event) => {
    const contents = primary;
    if (contents && !contents.isDestroyed() && contents.getURL() === home) contents.send('voice:event', event);
    if (event.type === 'status') {
      if (event.status.provider !== 'live') micReady = false;
      vision.setSession(event.status.provider === 'live' ? event.status.id : 0);
      // Stop, Reconnect, errors and the session limit end any pending action request (D5).
      execution.revalidate();
      publish();
    }
  });
  const ownWindows = () => [command, companion, panel].filter((window): window is BaseWindow => !!window && !window.isDestroyed());
  const protection = new WindowProtection();
  const vision = new VisionController({
    // December beta: whole displays only. Windows' window enumeration can block
    // this process for seconds (2.5–2.7 s with a protected window), stalling voice.
    listSources: displaysOnly(options => desktopCapturer.getSources({ ...options, fetchWindowIcons: false })),
    excludedIds: () => ownWindows().map(window => window.getMediaSourceId()),
    protect: enabled => enabled ? protection.enable(ownWindows()) : protection.restore(),
    // The Windows compositor applies affinity asynchronously. Match the G1
    // pixel probe and avoid creating visible windows during this interval.
    settle: () => new Promise(resolve => setTimeout(resolve, 300)),
    yieldToVoice: () => new Promise(resolve => setTimeout(resolve, 1)),
    send: jpeg => {
      const result = voice.shareImage(voice.snapshot().id, jpeg);
      if (!result) throw new Error('Voice session unavailable');
      if (result === 'rate-limited') return result;
    },
    changed: () => publish(),
  });
  // Operation Execution (ADR-004): approval-gated launching of catalog applications.
  const starts = new StartGuard();
  // Every stop also cancels a Start that is still preparing its session.
  const stopVoice = () => { starts.cancel(); voice.stop(); };
  let desktopLocked = false;
  let actionsDeclared = false;
  let elevation: Elevation | 'checking' = 'checking';
  const nativeOps = createNativeOps();
  const elevationChecked = nativeOps.elevation().catch((): Elevation => 'unknown').then(level => {
    elevation = level;
    execution.revalidate();
    publish();
  });
  const execution = new ExecutionController({
    ops: nativeOps,
    enabled: () => !preferences.current.actions ? 'disabled'
      : elevation === 'standard' ? 'enabled' : elevation === 'elevated' ? 'elevated' : 'unverified',
    liveSession: () => { const status = voice.snapshot(); return status.provider === 'live' ? status.id : 0; },
    visible: () => visible && !!primary,
    // Fail closed, as Vision does: a locked or unknown desktop state denies actions.
    locked: () => desktopLocked || ['locked', 'unknown'].includes(powerMonitor.getSystemIdleState(1)),
    userSpoke: (id, withinMs) => voice.userSpoke(id, withinMs),
    // Unparented on purpose (review P1-02): Stop, Cancel and the presentation switch stay usable while it is open.
    confirm: (request, signal) => showApproval({ showMessageBox: options => dialog.showMessageBox(options) }, request, signal),
    respond: (id, callId, response) => { voice.respondTool(id, callId, response); },
    declared: () => actionsDeclared && voice.snapshot().provider === 'live',
    changed: () => publish(),
  });
  voice.onTools({
    call: (id, calls) => execution.handleCalls(id, calls),
    cancel: (id, ids) => execution.cancelCalls(id, ids),
  });
  const locked = () => { desktopLocked = true; vision.setLocked(true); execution.revalidate(); };
  const unlocked = () => { desktopLocked = false; vision.setLocked(false); };
  powerMonitor.on('lock-screen', locked);
  powerMonitor.on('unlock-screen', unlocked);
  const checkDesktop = () => {
    const state = powerMonitor.getSystemIdleState(1);
    if (state === 'locked' || state === 'unknown') locked();
  };
  checkDesktop();
  const canUseMicrophone = (contents: Electron.WebContents | null, topFrame: boolean, url?: string) =>
    voice.canCapture() && topFrame && contents === primary && url === home;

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
    const contents = fromPanel ? panel?.webContents : primary;
    const frame = event.senderFrame;
    if (!contents || !frame || event.sender !== contents || frame !== contents.mainFrame || frame.url !== (fromPanel ? settingsUrl : home)) {
      throw new Error('Session status request denied');
    }
  }
  function assertPanel(event: IpcMainInvokeEvent) {
    assertSender(event, true);
    if (!panel || event.sender !== panel.webContents) throw new Error('Control Panel request denied');
  }
  function applyCompanionPreferences() {
    const { companionExpanded, companionPinned } = preferences.current;
    presentation.setExpanded(companionExpanded);
    presentation.setPinned(companionPinned);
  }
  async function savePreferences(patch: Partial<Preferences> | null) {
    await preferences.save(patch);
    // Turning actions off ends a pending request at once.
    execution.revalidate();
    if (!primary || primary.isDestroyed()) return;
    applyCompanionPreferences();
    publish();
  }
  const handle = <Args extends unknown[]>(
    channel: string, validate: (args: unknown[]) => args is Args, run: (...args: Args) => unknown,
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
  ipcMain.handle('settings:save', (event, ...args: unknown[]) => {
    assertPanel(event);
    if (args.length !== 1) throw new Error('Preference request denied');
    const parsed = preferencePatch.safeParse(args[0]);
    if (!parsed.success) throw new Error('Preference request denied');
    return savePreferences(parsed.data);
  });
  ipcMain.handle('settings:reset', (event, ...args: unknown[]) => {
    assertPanel(event);
    if (!noArgs(args)) throw new Error('Preference request denied');
    return savePreferences(null);
  });
  ipcMain.handle('settings:status', (event, ...args: unknown[]) => {
    assertPanel(event);
    if (!noArgs(args)) throw new Error('Diagnostics request denied');
    return reported;
  });
  for (const field of ['appearance', 'motion'] as const) {
    ipcMain.handle('cockpit:' + field, (event, ...args: unknown[]) => {
      assertSender(event);
      if (args.length !== 1) throw new Error('Preference request denied');
      const parsed = preferencePatch.safeParse({ [field]: args[0] });
      if (!parsed.success || args[0] === undefined) throw new Error('Preference request denied');
      return savePreferences(parsed.data);
    });
  }
  handle('cockpit:report-panel', (args): args is [PanelStatus] => args.length === 1 && panelStatus.safeParse(args[0]).success,
    status => {
      if (!panelVisible || !panel || panel.isDestroyed()) return;
      reported = status;
      panel.webContents.send('settings:status-changed', reported);
    });
  handle('cockpit:default-microphone', noArgs, () => savePreferences({ microphone: null }));
  handle('cockpit:presentation', (args): args is [Presentation] =>
    args.length === 1 && (args[0] === 'companion' || args[0] === 'command'), (mode) => {
    if (presentation.mode !== mode) {
      if (mode === 'companion') vision.leaveCommand();
      // The approval dialog belongs to the window being hidden.
      execution.invalidateAll('hidden');
      presentation.switchTo(mode);
      visible = presentation.window.isVisible() && !presentation.window.isMinimized();
      publish();
    }
  });
  const oneBoolean = (args: unknown[]): args is [boolean] => args.length === 1 && typeof args[0] === 'boolean';
  handle('cockpit:expand', oneBoolean, expanded => {
    if (presentation.mode === 'companion') return savePreferences({ companionExpanded: expanded });
  });
  handle('cockpit:pin', oneBoolean, pinned => {
    if (presentation.mode === 'companion') return savePreferences({ companionPinned: pinned });
  });
  handle('cockpit:close-companion', noArgs, () => {
    if (presentation.mode === 'companion') presentation.window.close();
  });
  handle('voice:capture-ready', oneId, (id) => {
    const status = voice.snapshot();
    if (status.id === id && status.provider === 'live' && !micReady) { micReady = true; publish(); }
  });
  handle('cockpit:settings', noArgs, async () => {
    if (panel) { if (panel.isMinimized()) panel.restore(); panel.focus(); return; }
    if (protection.active) throw new Error('Wait for screen capture to finish');
    const window = createWindow('Jarvis Control Panel', 'settings-preload.cjs', 600, 735);
    panel = window;
    const updatePanelVisibility = (next: boolean) => {
      if (panelVisible === next) return;
      panelVisible = next;
      if (!next) reported = { microphones: [] };
      publish();
    };
    window.on('show', () => updatePanelVisibility(true));
    window.on('restore', () => updatePanelVisibility(true));
    window.on('minimize', () => updatePanelVisibility(false));
    window.on('hide', () => updatePanelVisibility(false));
    window.on('closed', () => { panel = null; updatePanelVisibility(false); });
    window.webContents.on('render-process-gone', () => window.destroy());
    try {
      await window.loadURL(settingsUrl);
      if (!window.isDestroyed()) window.show();
    } catch {
      if (!window.isDestroyed()) { window.destroy(); throw new Error('Control Panel unavailable'); }
    }
  });
  const isToken = (args: unknown[]): args is [string] => args.length === 1 && typeof args[0] === 'string' && VISION_TOKEN.test(args[0]);
  function checkCommand() {
    checkDesktop();
    if (presentation.mode !== 'command' || !visible) throw new Error('Vision request denied');
  }
  handle('vision:list', noArgs, () => { checkCommand(); return vision.list(); });
  handle('vision:capture', isToken, token => { checkCommand(); return vision.capture(token); });
  handle('vision:ready', oneId, revision => { checkCommand(); return vision.previewReady(revision); });
  handle('vision:share', (args): args is [number, string] =>
    args.length === 2 && isId(args[0]) && typeof args[1] === 'string' && VISION_TOKEN.test(args[1]),
    (revision, grant) => { checkCommand(); vision.share(revision, grant); });
  handle('vision:cancel', noArgs, () => vision.cancel());
  handle('vision:clear', noArgs, () => vision.clear());
  handle('vision:preview', oneId, revision => { checkCommand(); return vision.preview(revision); });
  // Revocation only: the sidebar closed, so outstanding preview grants and pickers end.
  handle('vision:conceal', noArgs, () => vision.leaveCommand());
  handle('voice:start', noArgs, async () => {
    const busy = () => ['connecting', 'live'].includes(voice.snapshot().provider);
    if (busy()) return;
    // Review P1-01: Stop, navigation, shutdown or a newer Start during the awaits below cancels this Start.
    const current = starts.begin();
    let selected = preferences.current;
    // The function and its enum are fixed when the session connects. Absent when actions are off or unverified.
    let actions: { declaration: object } | undefined;
    if (selected.actions) {
      await elevationChecked;
      const available = elevation === 'standard' ? await execution.available() : [];
      if (!current() || busy() || !primary) return;
      selected = preferences.current;
      if (selected.actions && available.length) actions = { declaration: actionDeclaration(available) };
    }
    transcribing = selected.captions;
    actionsDeclared = Boolean(actions);
    voice.start({ voice: selected.voice, captions: selected.captions, personality: personalityInstruction(selected), actions });
  });
  const isActionId = (args: unknown[]): args is [string] => args.length === 1 && typeof args[0] === 'string' && VISION_TOKEN.test(args[0]);
  // Revocation only. No channel can approve or launch an action.
  handle('execution:cancel', isActionId, id => execution.cancel(id));
  handle('execution:clear-history', noArgs, () => execution.clearHistory());
  handle('voice:stop', noArgs, () => stopVoice());
  handle('voice:mute', (args): args is [number, boolean] => args.length === 2 && isId(args[0]) && typeof args[1] === 'boolean',
    (id: number, muted: boolean) => voice.mute(id, muted));
  handle('voice:interrupt', oneId, (id: number) => voice.interrupt(id));
  handle('voice:audio', (args): args is [number, Uint8Array] => args.length === 2 && isId(args[0])
    && args[1] instanceof Uint8Array && args[1].byteLength === CAPTURE_BYTES,
    (id: number, pcm: Uint8Array) => voice.sendAudio(id, pcm));

  function webPreferences(preload: string) {
    return { partition, preload: path.join(__dirname, preload), sandbox: true, contextIsolation: true,
      nodeIntegration: false, webviewTag: false, devTools: false };
  }
  function secureNavigation(contents: WebContents) {
    contents.on('will-frame-navigate', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  }

  function createWindow(title: string, preload: string, width: number, height: number) {
    const window = new BrowserWindow({
      title, width, height,
      minWidth: 420,
      minHeight: 360,
      show: false,
      backgroundColor: '#0f111a',
      webPreferences: webPreferences(preload),
    });
    window.removeMenu();
    window.on('page-title-updated', event => event.preventDefault());
    secureNavigation(window.webContents);
    return window;
  }
  const command = new BaseWindow({
    title: 'Jarvis Command Center', width: 960, height: 680, minWidth: 420, minHeight: 360,
    show: false, autoHideMenuBar: true, backgroundColor: '#0b1018',
  });
  command.removeMenu();
  const companion = new BaseWindow({
    title: 'Jarvis Companion', width: 224, height: 88, frame: false, resizable: false,
    maximizable: false, fullscreenable: false, show: false, backgroundColor: '#0b1018',
  });
  const view = new WebContentsView({ webPreferences: webPreferences('preload.cjs') });
  const contents = view.webContents;
  primary = contents;
  secureNavigation(contents);
  presentation = new WindowPresentation(command, companion, view, screen);
  applyCompanionPreferences();
  for (const window of [command, companion]) {
    const setVisibility = (next: boolean) => {
      if (presentation.window === window && visible !== next) {
        visible = next;
        if (!next) { vision.leaveCommand(); execution.revalidate(); }
        publish();
      }
    };
    window.on('hide', () => setVisibility(false));
    window.on('minimize', () => setVisibility(false));
    window.on('show', () => setVisibility(true));
    window.on('restore', () => setVisibility(true));
  }
  screen.on('display-removed', presentation.recoverPosition);
  screen.on('display-metrics-changed', presentation.recoverPosition);
  contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) stopVoice();
  });
  contents.on('render-process-gone', () => presentation.window.destroy());
  function shutdown() {
    if (!primary) return;
    primary = null;
    powerMonitor.removeListener('lock-screen', locked);
    powerMonitor.removeListener('unlock-screen', unlocked);
    screen.removeListener('display-removed', presentation.recoverPosition);
    screen.removeListener('display-metrics-changed', presentation.recoverPosition);
    execution.shutdown();
    stopVoice();
    if (!contents.isDestroyed()) contents.close();
    if (!command.isDestroyed()) command.destroy();
    if (!companion.isDestroyed()) companion.destroy();
    panel?.destroy();
  }
  command.on('closed', shutdown);
  companion.on('closed', shutdown);
  app.on('second-instance', () => {
    const window = presentation.window;
    if (!primary || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    if (!window.isVisible()) window.show();
    window.focus();
  });
  await contents.loadURL(home);
  command.show();
}

if (app.requestSingleInstanceLock()) {
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(start).catch(() => {
    console.error('Jarvis Command Center failed to start.');
    app.exit(1);
  });
} else {
  app.quit();
}
