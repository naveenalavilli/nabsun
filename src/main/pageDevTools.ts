import { BaseWindow, WebContentsView, type Input, type Rectangle, type WebContents } from 'electron';

type Placement = 'docked' | 'detached';

export function isDevToolsShortcut(input: Input): boolean {
  return input.type === 'keyDown' && (input.key === 'F12' ||
    (input.key.toLowerCase() === 'i' && (process.platform === 'darwin'
      ? input.meta && input.alt
      : input.control && input.shift)));
}

interface Inspector {
  view: WebContentsView;
  contents: WebContents;
  backgroundThrottling: boolean;
  window?: BaseWindow;
  opened: boolean;
  closing: boolean;
  reopen?: Placement;
  selection?: { x: number; y: number };
  timer?: ReturnType<typeof setTimeout>;
}

/** Electron's native dock can leave a WebContentsView at its old viewport size. */
export class PageDevTools {
  private readonly inspectors = new Map<WebContents, Inspector>();
  private disposed = false;
  private visibleTarget: WebContents | null = null;

  constructor(private readonly host: BaseWindow, private readonly relayout: () => void) {}

  show(target: WebContents, action: 'toggle' | 'detach') {
    if (this.disposed || this.host.isDestroyed() || target.isDestroyed()) return;
    const inspector = this.inspectors.get(target);
    if (!inspector) {
      this.open(target, action === 'detach' ? 'detached' : 'docked');
    } else if (inspector.closing) {
      inspector.reopen = action === 'detach' ? 'detached' : inspector.reopen ? undefined : 'docked';
    } else if (action === 'detach') {
      if (!inspector.window) this.detach(target, inspector);
      else if (inspector.opened) inspector.window.show();
    } else {
      this.close(target);
    }
  }

  inspect(target: WebContents, x: number, y: number) {
    if (this.disposed || this.host.isDestroyed() || target.isDestroyed()) return;
    const inspector = this.inspectors.get(target);
    if (!inspector) this.open(target, 'docked', { x, y });
    else if (inspector.opened && !inspector.closing) {
      target.inspectElement(x, y);
      if (inspector.window) inspector.window.show();
      inspector.contents.focus();
    } else {
      inspector.selection = { x, y };
      if (inspector.closing) inspector.reopen ??= 'docked';
    }
  }

  layout(active: WebContents | null, bounds: Rectangle, visible: boolean): Rectangle {
    this.visibleTarget = visible ? active : null;
    for (const [target, inspector] of this.inspectors) {
      if (!inspector.window && !inspector.closing) inspector.view.setVisible(visible && active === target);
    }
    const inspector = active && this.inspectors.get(active);
    if (!visible || !inspector || inspector.window || inspector.closing) return bounds;
    const dockWidth = Math.min(420, Math.floor(bounds.width * 0.45));
    const pageWidth = bounds.width - dockWidth;
    inspector.view.setBounds({ ...bounds, x: bounds.x + pageWidth, width: dockWidth });
    return { ...bounds, width: pageWidth };
  }

  close(target: WebContents) {
    const inspector = this.inspectors.get(target);
    if (!inspector || inspector.closing) return;
    inspector.closing = true;
    clearTimeout(inspector.timer);
    if (!target.isDestroyed()) target.closeDevTools();
    const parent = inspector.window ?? this.host;
    if (!parent.isDestroyed()) parent.contentView.removeChildView(inspector.view);
    if (inspector.window && !inspector.window.isDestroyed()) inspector.window.destroy();
    if (!inspector.contents.isDestroyed()) {
      inspector.contents.close({ waitForBeforeUnload: false });
    }
    if (!this.disposed && !this.host.isDestroyed()) {
      this.relayout();
      if (this.visibleTarget === target && !target.isDestroyed()) target.focus();
    }
    if (!target.isDestroyed()) target.setBackgroundThrottling(inspector.backgroundThrottling);
  }

  dispose() {
    this.disposed = true;
    for (const target of this.inspectors.keys()) this.close(target);
  }

  private open(target: WebContents, placement: Placement, selection?: Inspector['selection']) {
    const view = new WebContentsView({ webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
    } });
    const contents = view.webContents;
    const inspector: Inspector = {
      view, contents, backgroundThrottling: target.getBackgroundThrottling(), closing: false, opened: false, selection,
    };
    this.inspectors.set(target, inspector);
    // The separate inspector can occlude its target while it is being resized.
    target.setBackgroundThrottling(false);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event, url) => {
      if (!url.startsWith('devtools://devtools/')) event.preventDefault();
    });
    contents.on('before-input-event', (event, input) => {
      if (!isDevToolsShortcut(input)) return;
      event.preventDefault();
      if (!input.isAutoRepeat) this.close(target);
    });
    const close = () => this.close(target);
    const opened = () => {
      if (inspector.closing) return;
      clearTimeout(inspector.timer);
      inspector.opened = true;
      if (inspector.selection) {
        target.inspectElement(inspector.selection.x, inspector.selection.y);
        inspector.selection = undefined;
      }
      if (inspector.window) inspector.window.show();
      if (view.getVisible()) contents.focus();
    };
    target.once('destroyed', close);
    target.once('devtools-closed', close);
    target.once('devtools-opened', opened);
    contents.once('destroyed', () => {
      // Wait for Chromium to release the previous frontend before binding a new one.
      close();
      target.removeListener('destroyed', close);
      target.removeListener('devtools-closed', close);
      target.removeListener('devtools-opened', opened);
      setImmediate(() => {
        if (this.inspectors.get(target) !== inspector) return;
        this.inspectors.delete(target);
        if (inspector.reopen && !this.disposed && !this.host.isDestroyed() && !target.isDestroyed()) {
          this.open(target, inspector.reopen, inspector.selection);
        }
      });
    });
    contents.once('render-process-gone', close);

    view.setVisible(false);
    this.host.contentView.addChildView(view);
    if (placement === 'detached') this.detach(target, inspector);
    else this.relayout();
    inspector.timer = setTimeout(close, 8000);
    inspector.timer.unref();
    target.setDevToolsWebContents(contents);
    // The app owns the layout. Chromium must never resize the inspected view.
    target.openDevTools({ mode: 'detach', activate: false });
  }

  private detach(target: WebContents, inspector: Inspector) {
    const window = new BaseWindow({
      parent: this.host, title: 'Page developer tools', width: 1000, height: 720, show: false,
    });
    inspector.window = window;
    this.host.contentView.removeChildView(inspector.view);
    window.contentView.addChildView(inspector.view);
    const resize = () => {
      const [width, height] = window.getContentSize();
      inspector.view.setBounds({ x: 0, y: 0, width, height });
    };
    window.on('resize', resize);
    window.on('close', event => {
      event.preventDefault();
      this.close(target);
    });
    resize();
    inspector.view.setVisible(true);
    this.relayout();
    if (inspector.opened) {
      window.show();
      inspector.contents.focus();
    }
  }
}
