// Electron 45 probes DirectX synchronously in desktopCapturer, even for a
// small picker thumbnail. Use Chromium's built-in Windows fallback. This is
// version-sensitive: rerun gate-c.cjs on Electron upgrades (ADR-003).
export function configureWindowsCapture(commandLine: Pick<Electron.CommandLine, 'getSwitchValue' | 'appendSwitch'>) {
  if (process.platform !== 'win32') return;
  const disabled = new Set(commandLine.getSwitchValue('disable-features').split(',').filter(Boolean));
  disabled.add('DirectXCapturer');
  commandLine.appendSwitch('disable-features', [...disabled].join(','));
}

interface ProtectedWindow {
  isDestroyed(): boolean;
  isContentProtected(): boolean;
  setContentProtection(enabled: boolean): void;
}

/** Hold the original affinity per native window until every restore succeeds. */
export class WindowProtection {
  private readonly saved = new Map<ProtectedWindow, boolean>();

  get active() { return this.saved.size > 0; }

  enable(windows: ProtectedWindow[]) {
    for (const window of windows) {
      if (window.isDestroyed() || this.saved.has(window)) continue;
      this.saved.set(window, window.isContentProtected());
      window.setContentProtection(true);
      if (!window.isContentProtected()) throw new Error('Protection unavailable');
    }
  }

  restore() {
    for (let attempt = 0; attempt < 2 && this.active; attempt++) {
      for (const [window, previous] of this.saved) {
        try {
          if (!window.isDestroyed()) {
            window.setContentProtection(previous);
            if (window.isContentProtected() !== previous) continue;
          }
          this.saved.delete(window);
        } catch { /* Retry independently so one window cannot strand the others. */ }
      }
    }
    if (this.active) throw new Error('Window protection restoration failed');
  }
}
