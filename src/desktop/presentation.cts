import type { BaseWindow, Rectangle, Screen, WebContentsView } from 'electron';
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
  expanded = false;
  pinned = false;
  private placed = false;

  constructor(
    private readonly command: BaseWindow,
    private readonly companion: BaseWindow,
    private readonly view: WebContentsView,
    private readonly screen: Screen,
  ) {
    command.contentView.addChildView(view);
    command.on('resize', this.layout);
    companion.on('resize', this.layout);
    this.layout();
  }

  get window() { return this.mode === 'command' ? this.command : this.companion; }

  switchTo(mode: Presentation) {
    if (mode === this.mode) return;
    const previous = this.window;
    if (mode === 'companion' && !this.placed) {
      const area = this.screen.getDisplayMatching(previous.getBounds()).workArea;
      const { width, height } = this.companion.getBounds();
      this.place(this.companion, { x: area.x + area.width - width - 24, y: area.y + area.height - height - 24, width, height });
      this.placed = true;
    }
    this.mode = mode;
    this.recoverPosition();
    previous.contentView.removeChildView(this.view);
    this.window.contentView.addChildView(this.view);
    this.layout();
    if (mode === 'companion') this.companion.showInactive();
    else this.command.show(); // Explicitly restoring Command Center is a user action.
    previous.hide();
  }

  setExpanded(expanded: boolean) {
    if (this.mode !== 'companion' || this.expanded === expanded) return;
    const previous = this.companion.getBounds();
    const width = expanded ? 346 : 224;
    const height = expanded ? 300 : 88;
    this.expanded = expanded;
    this.place(this.companion, { x: previous.x, y: previous.y, width, height });
    this.layout();
  }

  setPinned(pinned: boolean) {
    if (this.mode !== 'companion' || this.pinned === pinned) return;
    this.companion.setAlwaysOnTop(pinned);
    this.pinned = pinned;
  }

  recoverPosition = () => {
    const window = this.window;
    if (!window.isDestroyed() && !window.isMaximized()) this.place(window, window.getBounds());
  };

  private layout = () => {
    const { width, height } = this.window.getContentBounds();
    this.view.setBounds({ x: 0, y: 0, width, height });
  };

  private place(window: BaseWindow, bounds: Rectangle) {
    const area = this.screen.getDisplayMatching(bounds).workArea;
    const clamped = clampBounds(bounds, area);
    const current = window.getBounds();
    if (clamped.x !== current.x || clamped.y !== current.y || clamped.width !== current.width || clamped.height !== current.height) {
      window.setBounds(clamped);
    }
  }
}
