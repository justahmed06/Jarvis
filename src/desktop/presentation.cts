import type { BrowserWindow, Rectangle, Screen } from 'electron';
import type { Presentation } from './session-status.cjs';

export function clampBounds(bounds: Rectangle, area: Rectangle): Rectangle {
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  return {
    width, height,
    x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
  };
}

export class WindowPresentation {
  mode: Presentation = 'command';
  private normal?: Rectangle;
  private compact?: Rectangle;
  private maximized = false;

  constructor(private window: BrowserWindow, private screen: Screen) {}

  switchTo(mode: Presentation) {
    if (mode === this.mode) return;
    if (mode === 'companion') {
      this.normal = this.window.getNormalBounds();
      this.maximized = this.window.isMaximized();
      const area = this.screen.getDisplayMatching(this.window.getBounds()).workArea;
      if (this.maximized) this.window.unmaximize();
      this.window.setMinimumSize(320, 200);
      const bounds = this.compact ?? { x: area.x + area.width - 416, y: area.y + area.height - 292, width: 400, height: 276 };
      this.place(bounds);
    } else {
      this.compact = this.window.getBounds();
      this.window.setMinimumSize(420, 360);
      if (this.normal) this.place(this.normal);
      if (this.maximized) this.window.maximize();
    }
    this.mode = mode;
    this.window.setTitle(mode === 'command' ? 'Jarvis Command Center' : 'Jarvis Companion');
  }

  recoverPosition = () => {
    if (!this.window.isDestroyed() && !this.window.isMaximized()) this.place(this.window.getBounds());
  };

  private place(bounds: Rectangle) {
    const area = this.screen.getDisplayMatching(bounds).workArea;
    const clamped = clampBounds(bounds, area);
    const current = this.window.getBounds();
    if (clamped.x !== current.x || clamped.y !== current.y || clamped.width !== current.width || clamped.height !== current.height) {
      this.window.setBounds(clamped);
    }
  }
}
