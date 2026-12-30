import { permissionOrigin, type SitePermissions } from './sitePermissions';
import { withResponsivePage } from './pageResponsiveness';
import type { BrowserPrivacySettings } from './blockedHosts';
import { protectPage } from './pagePrivacy';
import { allowHttpSite, clearHttpsUpgrade, failedHttpsUpgrade } from './httpsNavigation';
import { bindWheelZoom } from './viewZoom';
import { FrameBridge } from './frameBridge';
import type { PageSnapshot } from '../shared/types';
import { interfaceText } from '../shared/interfaceMessages';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { BaseWindow, dialog, Menu, screen, WebContentsView, type Point, type WebContents, type WebContentsViewConstructorOptions } from 'electron';
import { CH } from '../shared/ipc';
import { lockUiNavigation } from './uiSecurity';
import { requestExternalLink } from './externalLinks';
import { isDevToolsShortcut, PageDevTools } from './pageDevTools';
import type { TabState } from '../shared/types';
import type { InterfaceLanguage } from '../shared/interfaceLanguage';
import type { HistoryStore } from './history';
import type { PageZoom } from '../shared/pageZoom';
import { brandWindow } from './windowBranding';
import { applySiteBrowserIdentity } from './siteBrowserIdentity';

/** Isolated world reserved for the agent bridge; page scripts cannot reach it. */
const AGENT_WORLD_ID = 1729;

let bridgeSource: string | null = null;
const frameBridge=new FrameBridge(loadBridgeSource);

function loadBridgeSource(): string {
  if (bridgeSource) return bridgeSource;
  const file = path.join(__dirname, '..', 'page', 'agent-bridge.js');
  bridgeSource = fs.readFileSync(file, 'utf8');
  return bridgeSource;
}

export class Tab {
  blockedPopups = 0;
  manualZoomLevel?: number;
  readonly id = randomUUID();
  readonly view: WebContentsView;
  pinned = false;
  error: string | null = null;
  /**
   * The address the user asked for when a navigation failed. A failed first
   * load commits no entry, so `getURL()` is empty and this is what the omnibox
   * has to show.
   */
  failedUrl: string | null = null;
  agentControlled = false;
  /** Set when the tab was created by the agent, so it can be cleaned up. */
  createdByAgent = false;

  constructor(preloadPath: string | undefined, partition: string, popupOptions?: WebContentsViewConstructorOptions,
    preloadInSubframes = Boolean(preloadPath)) {
    this.view = new WebContentsView({
      ...(popupOptions?.webContents ? { webContents: popupOptions.webContents } : {}),
      webPreferences: {
        ...popupOptions?.webPreferences,
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: preloadInSubframes,
        sandbox: true,
        partition,
        // Pages get the standard web security model; the agent reaches them
        // through the isolated world, never by relaxing this.
        webSecurity: true,
        spellcheck: true,
      },
    });
  }

  get wc(): WebContents {
    return this.view.webContents;
  }

  /**
   * The webContents, or null once it has gone away.
   *
   * `view.webContents` is typed as always present and is not: a page can end
   * its own renderer — `window.close()` at the tail of an SSO or logout flow is
   * the usual way — and Electron then leaves the property undefined. Anything
   * that can run after that point has to ask here instead of trusting `wc`.
   */
  get liveWc(): WebContents | null {
    const wc = (this.view as { webContents?: WebContents }).webContents;
    return wc && !wc.isDestroyed() ? wc : null;
  }

  get alive(): boolean {
    return this.liveWc !== null;
  }

  /**
   * The last state read off a live webContents.
   *
   * Kept so a tab whose renderer has gone can still describe itself: the strip
   * kept its title and address before the page died, and showing those beats
   * blanking the tab or, as this used to do, throwing inside a getter that the
   * coalesced update walks 16ms later.
   */
  private lastState: TabState | null = null;

  get state(): TabState {
    const wc = this.liveWc;
    if (!wc) {
      return (
        this.lastState ?? {
          id: this.id,
          url: this.failedUrl ?? '',
          title: this.failedUrl || 'New Tab',
          favicon: this.favicon,
          loading: false,
          canGoBack: false,
          canGoForward: false,
          audible: false,
          muted: false,
          pinned: this.pinned,
          error: this.error,
          agentControlled: this.agentControlled,
        }
      );
    }
    const state: TabState = {
      blockedPopups: this.blockedPopups,
      id: this.id,
      // Show the address that was asked for, even though it never committed.
      url: this.failedUrl ?? wc.getURL(),
      title: wc.getTitle() || this.failedUrl || wc.getURL() || 'New Tab',
      favicon: this.favicon,
      loading: wc.isLoading(),
      canGoBack: this.historyIndex(-1) !== undefined,
      canGoForward: this.historyIndex(1) !== undefined,
      audible: wc.isCurrentlyAudible(),
      muted: wc.isAudioMuted(),
      pinned: this.pinned,
      error: this.error,
      agentControlled: this.agentControlled,
    };
    this.lastState = state;
    return state;
  }

  /** The tab's address, safe to ask for after the renderer has gone. */
  get url(): string {
    return this.liveWc?.getURL() ?? this.lastState?.url ?? this.failedUrl ?? '';
  }

  private historyIndex(direction: -1 | 1): number | undefined {
    const history = this.liveWc?.navigationHistory;
    if (!history) return;
    const count = history.length();
    for (let i = history.getActiveIndex() + direction; i >= 0 && i < count; i += direction) {
      const entry = history.getEntryAtIndex(i);
      if (!entry || isErrorDocument(entry.url)) continue;
      const next = i + 1 < count ? history.getEntryAtIndex(i + 1) : null;
      // Chromium may record a failed address immediately before our error UI.
      if (next?.url.startsWith('nabsun://error') &&
          new URL(next.url).searchParams.get('url') === entry.url) continue;
      return i;
    }
  }

  goHistory(direction: -1 | 1): boolean {
    const index = this.historyIndex(direction);
    const wc = this.liveWc;
    if (index === undefined || !wc) return false;
    wc.navigationHistory.goToIndex(index);
    return true;
  }

  reload(hard = false): void {
    const wc = this.liveWc;
    if (!wc) return;
    if (this.failedUrl) void wc.loadURL(this.failedUrl).catch(() => {});
    else if (hard) wc.reloadIgnoringCache();
    else wc.reload();
  }

  favicon: string | null = null;

  destroy() {
    try {
      this.wc.close();
    } catch {
      /* already gone */
    }
  }
}

export interface TabManagerOptions {
  window: BaseWindow;
  preloadPath?: string;
  partition: string;
  history?: HistoryStore;
  privateBrowsing?: boolean;
  sitePermissions?: SitePermissions;
  privacySettings?: () => BrowserPrivacySettings & { httpsOnly?: boolean; blockPopups?: boolean; interfaceLanguage?: InterfaceLanguage };
  getRegularMenu?: () => Menu | undefined;
  homepage: string;
  defaultPageZoom?: PageZoom;
  onFindResult: (r: { activeMatch: number; matches: number }) => void;
}

export declare interface TabManager {
  on(event: 'update', listener: () => void): this;
  on(event: 'tab-navigated', listener: (tab: Tab) => void): this;
  on(event: 'tab-created', listener: (tab: Tab) => void): this;
  emit(event: 'update'): boolean;
  emit(event: 'tab-navigated', tab: Tab): boolean;
  emit(event: 'tab-created', tab: Tab): boolean;
}

export class TabManager extends EventEmitter {
  private tabs: Tab[] = [];
  private activeId: string | null = null;
  private readonly detached = new Map<string, BaseWindow>();
  private previews = new Map<string, string>();
  private previewGeneration = 0;
  private capturingPreview = false;
  private contentVisible = true;
  private bounds = { x: 0, y: 0, width: 800, height: 600 };
  private opts: TabManagerOptions;
  private readonly inspector: PageDevTools;

  constructor(opts: TabManagerOptions) {
    super();
    this.opts = opts;
    this.inspector = new PageDevTools(opts.window, () => this.layoutActive());
  }

  get all(): Tab[] {
    return this.tabs;
  }

  get active(): Tab | null {
    return this.tabs.find((t) => t.id === this.activeId) ?? null;
  }

  get activeTabId(): string | null {
    return this.activeId;
  }

  previewFor(url: string): string | undefined {
    return this.previews.get(url);
  }

  clearPreviews(): void {
    this.previewGeneration++;
    this.previews.clear();
  }

  private async capturePreview(tab: Tab): Promise<void> {
    const wc = tab.liveWc;
    const url = wc?.getURL();
    if (!wc || !url || !/^https?:\/\//i.test(url) || wc.isLoading() || tab.error || this.capturingPreview) return;
    const generation = this.previewGeneration;
    this.capturingPreview = true;
    try {
      const image = await wc.capturePage();
      if (generation !== this.previewGeneration || wc.isDestroyed() || wc.getURL() !== url || image.isEmpty()) return;
      const bytes = image.resize({ width: 240 }).toJPEG(65);
      if (bytes.length > 40_000) return;
      this.previews.delete(url);
      this.previews.set(url, 'data:image/jpeg;base64,' + bytes.toString('base64'));
      if (this.previews.size > 32) this.previews.delete(this.previews.keys().next().value!);
    } catch {
      // Closing or navigating a page can interrupt capture.
    } finally {
      this.capturingPreview = false;
    }
  }

  get states(): TabState[] {
    return this.tabs.map(tab => ({ ...tab.state, detached: this.detached.has(tab.id) }));
  }

  byId(id: string): Tab | null {
    return this.tabs.find((t) => t.id === id) ?? null;
  }

  /** The tab tools operate on: the agent's target, else the active tab. */
  resolveTarget(tabId?: string): Tab {
    const tab = tabId ? this.byId(tabId) : this.active;
    if (!tab) throw new Error(tabId ? `No tab with id ${tabId}` : 'No active tab');
    return tab;
  }

  create(url?: string, opts: { background?: boolean; byAgent?: boolean; focus?: boolean } = {}): Tab {
    return this.createTab(url, opts);
  }

  private createTab(url: string | undefined, opts: { background?: boolean; byAgent?: boolean; focus?: boolean }, popupOptions?: WebContentsViewConstructorOptions): Tab {
    const tab = new Tab(this.opts.preloadPath, this.opts.partition, popupOptions,
      Boolean(this.opts.preloadPath) && !this.opts.privateBrowsing);
    tab.createdByAgent = Boolean(opts.byAgent);
    this.wire(tab);
    this.tabs.push(tab);
    this.opts.window.contentView.addChildView(tab.view);
    tab.view.setVisible(false);
    this.emit('tab-created', tab);

    // Electron navigates native popups with their original referrer and POST body.
    // Loading the URL ourselves would discard that context and break OAuth.
    if (!popupOptions) void this.loadUrl(tab, url || this.opts.homepage);

    if (!opts.background || this.tabs.length === 1) this.activate(tab.id, opts.focus);
    else this.emitUpdate();
    return tab;
  }

  private async loadUrl(tab: Tab, url: string) {
    try {
      await tab.wc.loadURL(url);
    } catch (err: unknown) {
      // ERR_ABORTED fires for ordinary redirect/cancel races; surfacing it as a
      // tab error would flag healthy navigations as failures.
      const message = err instanceof Error ? err.message : String(err);
      if (!/ERR_ABORTED/.test(message)) {
        tab.error = message;
        this.emitUpdate();
      }
    }
  }

  close(id: string) {
    const idx = this.tabs.findIndex((t) => t.id === id);
    if (idx === -1) return;
    const [tab] = this.tabs.splice(idx, 1);
    const detached = this.detached.get(id);
    this.detached.delete(id);
    const contents = tab.liveWc;
    if (contents) this.inspector.close(contents);

    const url = tab.url;
    if (/^https?:/i.test(url)) {
      this.closed.push({ url, index: idx });
      if (this.closed.length > 25) this.closed.shift();
    }

    try {
      (detached ?? this.opts.window).contentView.removeChildView(tab.view);
    } catch {
      /* view already detached */
    }
    tab.destroy();
    if (detached && !detached.isDestroyed()) detached.destroy();

    if (this.activeId === id) {
      const attached = this.tabs.filter(candidate => !this.detached.has(candidate.id));
      const next = attached[Math.min(idx, attached.length - 1)];
      this.activeId = next?.id ?? null;
      if (next) {
        next.view.setVisible(this.contentVisible);
        this.layoutActive();
        if (this.contentVisible) next.liveWc?.focus();
      }
    }
    this.emitUpdate();
  }

  activate(id: string, focus = true) {
    const tab = this.byId(id);
    if (!tab) return;
    const detached = this.detached.get(id);
    if (detached) {
      if (focus) {
        if (detached.isMinimized()) detached.restore();
        detached.focus();
        tab.liveWc?.focus();
      }
      return;
    }
    for (const t of this.tabs) {
      if (!this.detached.has(t.id)) t.view.setVisible(this.contentVisible && t.id === id);
    }
    this.activeId = id;
    // Re-adding raises the view above the shell so it is not painted over.
    this.opts.window.contentView.addChildView(tab.view);
    this.layoutActive();
    if (focus && this.contentVisible) tab.liveWc?.focus();
    this.emitUpdate();
  }

  canDetach(id: string): boolean {
    const tab = this.byId(id);
    return !this.opts.privateBrowsing && !!tab?.liveWc && /^https?:\/\//i.test(tab.url) && !this.detached.has(id);
  }

  isDetached(id: string): boolean {
    return this.detached.has(id);
  }

  hostWindow(id: string): BaseWindow {
    return this.detached.get(id) ?? this.opts.window;
  }

  reattach(id: string): void {
    const tab = this.byId(id);
    const window = this.detached.get(id);
    const owner = this.opts.window;
    if (!tab || !window || window.isDestroyed() || owner.isDestroyed()) return;
    this.detached.delete(id);
    window.contentView.removeChildView(tab.view);
    owner.contentView.addChildView(tab.view);
    window.destroy();
    owner.show();
    this.activate(id);
  }

  detach(id: string, cursor?: Point): BaseWindow | undefined {
    const tab = this.byId(id);
    if (!tab || !this.canDetach(id) || this.disposed) return;
    const owner = this.opts.window;
    const area = cursor ? screen.getDisplayNearestPoint(cursor).workArea : undefined;
    const width = Math.min(1000, area?.width ?? 1000);
    const height = Math.min(700, area?.height ?? 700);
    const position = cursor && area ? {
      x: Math.max(area.x, Math.min(cursor.x - 100, area.x + area.width - width)),
      y: Math.max(area.y, Math.min(cursor.y - 44, area.y + area.height - height)),
    } : {};
    const detached = new BaseWindow({ ...position, width, height, minWidth: 360, minHeight: 300, show: false });
    brandWindow(detached);
    const strip = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    const stripContents = strip.webContents;
    lockUiNavigation(stripContents);
    detached.contentView.addChildView(strip);
    void stripContents.loadFile(path.join(__dirname, '..', 'renderer', 'detached', 'index.html'), { hash: id }).catch(() => {});
    const regularMenu = Menu.getApplicationMenu();
    const restoreMenu = () => {
      if (process.platform === 'darwin' && Menu.getApplicationMenu() === menu) {
        Menu.setApplicationMenu(this.opts.getRegularMenu ? this.opts.getRegularMenu() ?? null : regularMenu);
      }
    };
    const menu = Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
      { label: 'Tab', submenu: [
        { label: 'Move Tab Back', click: () => this.reattach(id) },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => this.close(id) },
      ] },
      { role: 'editMenu' },
      { label: 'View', submenu: [
        { label: 'Back', accelerator: 'Alt+Left', click: () => tab.goHistory(-1) },
        { label: 'Forward', accelerator: 'Alt+Right', click: () => tab.goHistory(1) },
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => tab.reload() },
      ] },
    ]);
    if (process.platform === 'darwin') {
      detached.on('focus', () => Menu.setApplicationMenu(menu));
      detached.on('blur', restoreMenu);
    } else detached.setMenu(menu);
    const updateTitle = () => {
      const url = tab.state.url;
      // Use the browser's address rather than the website-controlled title.
      const origin = /^https?:\/\//i.test(url) && URL.canParse(url) ? new URL(url).origin : 'Detached tab';
      detached.setTitle(origin + ' · Nabsun');
    };
    const layout = () => {
      const [width, height] = detached.getContentSize();
      strip.setBounds({ x: 0, y: 0, width, height: 36 });
      tab.view.setBounds({ x: 0, y: 36, width, height: Math.max(0, height - 36) });
    };
    detached.on('resize', layout);
    detached.once('close', event => {
      event.preventDefault();
      this.close(id);
    });
    detached.once('closed', () => {
      if (!stripContents.isDestroyed()) stripContents.close();
      this.removeListener('update', updateTitle);
      restoreMenu();
    });
    this.on('update', updateTitle);
    const contents = tab.liveWc;
    if (contents) this.inspector.close(contents);
    this.detached.set(id, detached);
    owner.contentView.removeChildView(tab.view);
    detached.contentView.addChildView(tab.view);
    tab.view.setVisible(true);
    layout();
    updateTitle();
    if (this.activeId === id) {
      const next = this.tabs.find(candidate => !this.detached.has(candidate.id));
      if (next) this.activate(next.id, false);
      else this.create(undefined, { focus: false });
    }
    detached.show();
    tab.liveWc?.focus();
    this.emitUpdate();
    return detached;
  }

  reorder(id: string, toIndex: number) {
    const from = this.tabs.findIndex((t) => t.id === id);
    if (from === -1) return;
    const [tab] = this.tabs.splice(from, 1);
    this.tabs.splice(Math.max(0, Math.min(toIndex, this.tabs.length)), 0, tab);
    this.emitUpdate();
  }

  duplicate(id: string) {
    const tab = this.byId(id);
    if (!tab) return;
    this.create(tab.url);
  }

  /** Closed tabs, most recent last, for Ctrl+Shift+T. */
  private closed: { url: string; index: number }[] = [];

  reopenLast() {
    const entry = this.closed.pop();
    if (!entry) return;
    const tab = this.create(entry.url);
    this.reorder(tab.id, entry.index);
  }

  /* ---------------------------------------------------------------- zoom -- */

  private static readonly ZOOM_STEPS = [-3, -2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2, 2.5, 3, 4];

  setDefaultPageZoom(percent: PageZoom) {
    if (this.opts.defaultPageZoom === percent) return;
    this.opts.defaultPageZoom = percent;
    for (const tab of this.tabs) {
      if (tab.manualZoomLevel === undefined && tab.liveWc) this.applyPageZoom(tab, tab.liveWc.getURL());
    }
  }

  private applyPageZoom(tab: Tab, url: string) {
    if (tab.manualZoomLevel !== undefined) {
      tab.wc.setZoomLevel(tab.manualZoomLevel);
    } else {
      const percent = /^(?:https?|file|blob|data):/i.test(url) ? this.opts.defaultPageZoom ?? 100 : 100;
      tab.wc.setZoomFactor(percent / 100);
    }
  }

  /** Chrome-like stepping, rather than free-running zoom levels. */
  zoom(id: string, direction: 'in' | 'out' | 'reset') {
    const tab = this.byId(id);
    if (!tab) return;
    if (direction === 'reset') {
      tab.manualZoomLevel = undefined;
    } else {
      const current = tab.wc.getZoomLevel();
      const steps = TabManager.ZOOM_STEPS;
      const nearest = steps.reduce((a, b) => (Math.abs(b - current) < Math.abs(a - current) ? b : a));
      const i = steps.indexOf(nearest);
      const next = steps[Math.max(0, Math.min(steps.length - 1, i + (direction === 'in' ? 1 : -1)))];
      tab.manualZoomLevel = next;
    }
    this.applyPageZoom(tab, tab.wc.getURL());
    this.emitUpdate();
  }

  /* ------------------------------------------------- selection / cycling -- */

  /** Moves the active tab by `delta`, wrapping around like Ctrl+Tab. */
  cycle(delta: number) {
    if (this.tabs.length < 2) return;
    const i = this.tabs.findIndex((t) => t.id === this.activeId);
    const next = (i + delta + this.tabs.length) % this.tabs.length;
    this.activate(this.tabs[next].id);
  }

  /** Ctrl+1..8 select by position; Ctrl+9 selects the last tab. */
  activateByIndex(index: number) {
    const tab = index === -1 ? this.tabs[this.tabs.length - 1] : this.tabs[index];
    if (tab) this.activate(tab.id);
  }

  /* ------------------------------------------------------ session restore -- */

  /** URLs worth restoring on the next launch. */
  snapshot(): { urls: string[]; activeIndex: number } {
    const urls = this.tabs
      .map((t) => t.url)
      .filter((u) => /^(https?|nabsun|smart):/i.test(u));
    return {
      urls,
      activeIndex: Math.max(0, this.tabs.findIndex((t) => t.id === this.activeId)),
    };
  }

  restore(session: { urls: string[]; activeIndex: number }): boolean {
    if (!session.urls?.length) return false;
    session.urls.forEach((url, i) => this.create(url, { background: i !== session.activeIndex }));
    return true;
  }

  navigate(id: string, url: string) {
    const tab = this.byId(id);
    if (!tab) return;
    tab.error = null;
    void this.loadUrl(tab, url);
  }

  setContentVisible(visible: boolean) {
    this.contentVisible = visible;
    for (const tab of this.tabs) {
      if (!this.detached.has(tab.id)) tab.view.setVisible(visible && tab.id === this.activeId);
    }
    this.layoutActive();
  }

  /** Content-area rectangle, in window coordinates. */
  setBounds(b: { x: number; y: number; width: number; height: number }) {
    this.bounds = b;
    this.layoutActive();
  }

  private layoutActive() {
    const tab = this.active;
    const bounds = this.inspector.layout(tab?.liveWc ?? null, this.bounds, this.contentVisible);
    tab?.view.setBounds(bounds);
  }

  /* ------------------------------------------------------------- events -- */

  private wire(tab: Tab) {
    const wc = tab.wc;
    applySiteBrowserIdentity(wc);
    if (this.opts.privacySettings) protectPage(wc, this.opts.privacySettings);
    const update = () => this.emitUpdate();
    let popupGestureAt = 0;
    let mouseGestureConsumed = false;
    let touchGestureAt = 0;
    wc.on('before-mouse-event', (_event, input) => {
      if (input.type === 'mouseDown' && !(mouseGestureConsumed && Date.now() - touchGestureAt < 1000)) { mouseGestureConsumed = false; popupGestureAt = Date.now(); }
      else if (input.type === 'mouseUp' && !mouseGestureConsumed) popupGestureAt = Date.now();
    });
    // Native touch events do not necessarily synthesize before-mouse-event.
    // Arm once on touch start; ending/click synthesis must not rearm a consumed tap.
    wc.on('input-event', (_event, input) => {
      if (input.type === 'touchStart') { touchGestureAt = Date.now(); popupGestureAt = touchGestureAt; mouseGestureConsumed = false; }
      if (input.type === 'touchCancel' || input.type === 'touchScrollStarted') { popupGestureAt = 0; touchGestureAt = 0; }
    });
    wc.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown' && !input.isAutoRepeat && ['Enter', ' '].includes(input.key)) popupGestureAt = Date.now();
    });
    wc.on('did-start-navigation', details => {
      if (details.isMainFrame && !details.isSameDocument) { popupGestureAt = 0; touchGestureAt = 0; tab.blockedPopups = 0; update(); }
    });

    // Isolated mode applies zoom without affecting other tabs on the same site.
    wc.setZoomMode('isolated');
    bindWheelZoom(wc, direction => this.zoom(tab.id, direction),
      () => !this.disposed && (this.detached.has(tab.id) || (this.activeId === tab.id && this.contentVisible)));
    wc.on('before-input-event', (event, input) => {
      if (isDevToolsShortcut(input)) {
        event.preventDefault();
        if (!input.isAutoRepeat) {
          if (!this.detached.has(tab.id)) this.pageDevTools('toggle');
          else if (wc.isDevToolsOpened()) wc.closeDevTools();
          else wc.openDevTools({ mode: 'detach' });
        }
        return;
      }
      const zoomModifier = process.platform === 'darwin' ? input.meta : input.control;
      if (!(this.detached.has(tab.id) || (this.contentVisible && this.activeId === tab.id)) ||
          input.type !== 'keyDown' || !zoomModifier || input.alt) return;
      const direction = input.key === '+' || input.key === '=' ? 'in' : input.key === '-' ? 'out' : input.key === '0' ? 'reset' : null;
      if (!direction) return;
      event.preventDefault();
      this.zoom(tab.id, direction);
    });

    wc.on('page-title-updated', (_e, title) => {
      this.opts.history?.updateTitle(wc.getURL(), title);
      update();
    });
    wc.on('page-favicon-updated', (_e, favicons) => {
      tab.favicon = favicons[0] ?? null;
      update();
    });
    wc.on('did-start-loading', update);
    wc.on('did-stop-loading', () => {
      update();
      if (!this.opts.privateBrowsing && this.contentVisible && this.activeId === tab.id) void this.capturePreview(tab);
    });
    let navigationVersion = 0;
    let httpFallback: { page: string; target: URL; version: number } | null = null;
    let confirmingHttp = false;
    wc.ipc.handle(CH.continueHttp, async event => {
      const fallback = httpFallback;
      const isCurrent = () => fallback && fallback === httpFallback && !wc.isDestroyed() &&
        navigationVersion === fallback.version && wc.getURL() === fallback.page && this.opts.privacySettings?.().httpsOnly;
      if (!fallback || confirmingHttp || event.senderFrame !== wc.mainFrame || !isCurrent()) return;
      const owner = this.hostWindow(tab.id);
      if (owner.isDestroyed()) return;
      confirmingHttp = true;
      try {
        const language = this.opts.privacySettings?.().interfaceLanguage ?? 'en';
        const localize = (message: string) => interfaceText(language, message);
        const answer = await dialog.showMessageBox(owner, {
          type: 'warning',
          message: localize('Continue without a secure connection?'),
          detail: fallback.target.origin + '\n\n' +
            localize('People on your network may be able to read or change what you send. Avoid entering passwords or payment details.'),
          buttons: [localize('Cancel'), localize('Continue to HTTP site')],
          defaultId: 0, cancelId: 0, noLink: true,
        });
        if (answer.response !== 1 || !isCurrent()) return;
        httpFallback = null;
        allowHttpSite(wc, fallback.target.origin);
        void wc.loadURL(fallback.target.href).catch(() => {});
      } finally {
        confirmingHttp = false;
      }
    });
    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      if (details.url && !isErrorDocument(details.url)) {
        navigationVersion++;
        httpFallback = null;
        if (details.url !== tab.failedUrl) {
          tab.error = null;
          tab.failedUrl = null;
        }
      }
      update();
    });
    wc.on('did-navigate', (_e, url) => {
      this.applyPageZoom(tab, url);
      if (!isErrorDocument(url)) {
        if (failedHttpsUpgrade(wc, url)) clearHttpsUpgrade(wc);
        httpFallback = null;
        tab.error = null;
        tab.failedUrl = null;
      }
      if (this.findTabId === tab.id) this.findTabId = null;
      this.opts.history?.record(url, wc.getTitle());
      this.emit('tab-navigated', tab);
      update();
    });
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (isMainFrame) this.opts.history?.record(url, wc.getTitle());
      update();
    });
    wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      // -3 is ERR_ABORTED, emitted on ordinary navigation cancellation.
      if (!isMainFrame || code === -3 || url.startsWith('nabsun://error')) return;
      tab.error = `${desc} (${code}) while loading ${url}`;
      const upgrade = this.opts.privacySettings?.().httpsOnly ? failedHttpsUpgrade(wc, url) : null;
      if (upgrade) clearHttpsUpgrade(wc);
      const retryUrl = upgrade?.original ?? url;
      tab.failedUrl = retryUrl;
      const failedVersion = navigationVersion;
      // `desc` is the symbolic name, e.g. ERR_NAME_NOT_RESOLVED.
      const query = new URLSearchParams({ url: retryUrl, code: upgrade ? 'NABSUN_HTTPS_ONLY' : desc,
        desc: `${desc} (${code})`, ...(upgrade?.canContinue ? { allowHttp: '1' } : {}) });
      const page = `nabsun://error/?${query}`;
      httpFallback = upgrade?.canContinue ? { page, target: new URL(upgrade.original), version: failedVersion } : null;
      renderErrorPage(wc, page, () => navigationVersion === failedVersion && tab.failedUrl === retryUrl);
      update();
    });
    wc.on('media-started-playing', update);
    wc.on('media-paused', update);
    wc.on('audio-state-changed', update);
    wc.on('found-in-page', (_e, result) => {
      this.opts.onFindResult({ activeMatch: result.activeMatchOrdinal, matches: result.matches });
    });
    wc.on('render-process-gone', (_e, details) => {
      tab.error = `Page process ended: ${details.reason}`;
      update();
    });

    // A page can end its own webContents — `window.close()` at the end of an
    // SSO or logout flow is the common case, and an expired session is what
    // usually triggers one. Nothing went through `close()`, so without this the
    // Tab stays in the list with a webContents that no longer exists, and the
    // coalesced update walks it 16ms later and throws in the main process.
    wc.once('destroyed', () => {
      if (this.tabs.some((t) => t.id === tab.id)) this.close(tab.id);
    });

    wc.setWindowOpenHandler(({ url, disposition }) => {
      const allowed = this.opts.privateBrowsing ? isPrivateWebUrl(url)
        : /^(https?|file|about|data|nabsun|smart|view-source|chrome):/i.test(url);
      if (!allowed) {
        if (!this.opts.privateBrowsing) void requestExternalLink(this.opts.window, wc, url);
        return { action: 'deny' };
      }
      const origin = permissionOrigin(wc.getURL()) ?? permissionOrigin(wc.mainFrame.origin);
      if (this.opts.sitePermissions) {
        const choice = origin ? this.opts.sitePermissions.decision(origin, 'popups') : 'ask';
        const userGesture = popupGestureAt > 0 && Date.now() - popupGestureAt <= 5000;
        popupGestureAt = 0; // A gesture authorizes one new window, not a popup flood.
        mouseGestureConsumed = true;
        const blocked = choice === 'block' || (choice !== 'allow' && this.opts.privacySettings?.().blockPopups !== false && !userGesture);
        if (blocked) { tab.blockedPopups = Math.min(99, tab.blockedPopups + 1); update(); return { action: 'deny' }; }
      }
      // Preserve Chromium's opener, window proxy, referrer and POST navigation.
      // OAuth popups need these to report completion to the original app.
      return {
        action: 'allow',
        outlivesOpener: true,
        overrideBrowserWindowOptions: {
          webPreferences: {
            preload: this.opts.preloadPath, partition: this.opts.partition,
            nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
          },
        },
        createWindow: options => this.createTab(undefined, {
          background: disposition === 'background-tab',
        }, options).wc,
      };
    });

    // External schemes (mailto:, tel:, custom app links) leave the browser.
    wc.on('will-navigate', (event, url) => {
      const allowed = this.opts.privateBrowsing ? isPrivateWebUrl(url)
        : /^(https?|file|about|data|nabsun|smart|view-source|chrome):/i.test(url);
      if (!allowed) {
        event.preventDefault();
        if (!this.opts.privateBrowsing) void requestExternalLink(this.opts.window, wc, url);
      }
    });
    if (this.opts.privateBrowsing) {
      wc.on('will-redirect', (event, url) => {
        if (!isPrivateWebUrl(url)) event.preventDefault();
      });
    }
  }

  private disposed = false;
  /** Chromium's own inspector supplies Elements, Console, Network, Sources, and more. */
  pageDevTools(action: 'toggle' | 'detach' = 'toggle') {
    if (this.disposed || this.opts.window.isDestroyed()) return;
    const wc = this.active?.liveWc;
    if (!wc) return;
    this.inspector.show(wc, action);
  }

  inspectPageElement(tab: Tab, x: number, y: number) {
    const target = tab.liveWc;
    if (!target) return;
    if (this.detached.has(tab.id)) {
      target.openDevTools({ mode: 'detach' });
      target.inspectElement(x, y);
    } else this.inspector.inspect(target, x, y);
  }
  private updateTimer: ReturnType<typeof setTimeout> | null = null;

  emitUpdate() {
    // Chromium fires navigation/loading events in bursts; coalescing them into
    // one frame keeps the shell from re-rendering dozens of times per load.
    if (this.disposed || this.updateTimer) return;
    this.updateTimer = setTimeout(() => {
      this.updateTimer = null;
      if (!this.disposed) this.emit('update');
    }, 16);
  }

  /* ---------------------------------------------------------- find --------*/

  private findQuery = '';
  private findTabId: string | null = null;

  find(query: string, forward = true, findNext = false) {
    const tab = this.active;
    if (!tab) return;
    if (!findNext) this.findQuery = query;
    const text = findNext ? this.findQuery : query;
    if (!text) {
      tab.wc.stopFindInPage('clearSelection');
      return;
    }
    // Electron's flag starts a new session when true, despite its name.
    tab.wc.findInPage(text, { forward, findNext: !findNext || this.findTabId !== tab.id });
    this.findTabId = tab.id;
  }

  stopFind() {
    this.findQuery = '';
    this.findTabId = null;
    this.active?.wc.stopFindInPage('clearSelection');
  }

  /* --------------------------------------------------- agent bridge ------ */

  /**
   * Evaluates an expression against the agent bridge in the tab's isolated
   * world, injecting the bridge first if this document has not seen it yet.
   */
  refOrigin(tab:Tab,ref:string):string {
    try{return new URL(frameBridge.origin(tab.wc,ref)??tab.url).origin}catch{return 'unknown origin'}
  }

  async callBridge<T>(tab: Tab, expression: string, signal?: AbortSignal): Promise<T> {
    return withResponsivePage(tab.wc, () => this.runBridge<T>(tab, expression, signal), signal);
  }

  private async runBridge<T>(tab: Tab, expression: string, signal?: AbortSignal): Promise<T> {
    const routed=await frameBridge.route(tab.wc,expression,signal);
    if(routed.handled)return routed.value as T;
    const result=await this.callMainBridge<T>(tab,expression,signal);
    if(expression.startsWith('window.__nabsunAgent.snapshot(')){
      const maxChars=Number(/maxChars:\s*(\d+)/.exec(expression)?.[1]??8000);
      const snapshot=result as PageSnapshot;
      snapshot.elements=snapshot.elements.map(element=>({...element,origin:this.refOrigin(tab,'')}));
      return await frameBridge.append(tab.wc,snapshot,maxChars,signal) as T;
    }
    return result;
  }

  private async callMainBridge<T>(tab: Tab, expression: string, signal?: AbortSignal): Promise<T> {
    const wc = tab.wc;

    /**
     * Cancellation is rechecked after every await on the way to the page.
     *
     * Checking once in the tool handler was not enough, because the journey
     * from there to the renderer contains awaits of its own: the isolated-world
     * presence check, and possibly injecting the bridge. A Stop landing during
     * either still ended with the click being submitted afterwards. The last
     * check sits immediately before the expression is handed to the renderer,
     * which is the real boundary — anything above it is a layer that a later
     * layer can outlive.
     *
     * What remains is the synchronous window between that final check and the
     * IPC send, which cannot be closed from this side: once the renderer has
     * the expression, only the page could refuse it.
     */
    const stillWanted = () => {
      if (signal?.aborted) throw new Error('Stopped before this action reached the page.');
    };

    stillWanted();
    const present = await wc.executeJavaScriptInIsolatedWorld(AGENT_WORLD_ID, [
      { code: 'typeof window.__nabsunAgent !== "undefined" && window.__nabsunAgent.version === 1' },
    ]);
    stillWanted();
    if (!present) {
      await wc.executeJavaScriptInIsolatedWorld(AGENT_WORLD_ID, [{ code: loadBridgeSource() }]);
      stillWanted();
    }
    // Errors thrown inside the page are returned as a tagged object so that the
    // real message survives the IPC boundary instead of becoming "Script error".
    const wrapped = `(() => { try { return { ok: true, value: ${expression} }; }
      catch (e) { return { ok: false, error: (e && e.message) ? e.message : String(e) }; } })()`;
    stillWanted();
    const result = (await wc.executeJavaScriptInIsolatedWorld(
      AGENT_WORLD_ID,
      [{ code: wrapped }],
      true,
    )) as { ok: true; value: T } | { ok: false; error: string };
    if (!result || typeof result !== 'object') throw new Error('Page bridge returned no result');
    if (!result.ok) throw new Error(result.error);
    return result.value;
  }

  /** Waits until the document is complete and the network has gone quiet. */
  async waitForSettled(tab: Tab, timeoutMs = 15_000, signal?: AbortSignal): Promise<void> {
    const contents = tab.liveWc;
    if (!contents) return;
    await withResponsivePage(contents, async () => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline && !contents.isDestroyed()) {
        signal?.throwIfAborted();
        if (!contents.isLoading()) {
          try {
            const result = await this.callBridge<{ ready: boolean }>(tab, 'window.__nabsunAgent.readyState()', signal);
            if (result.ready) return;
          } catch {
            signal?.throwIfAborted();
            // Mid-navigation the world is torn down; retry on the next tick.
          }
        }
        await delay(150);
      }
    }, signal);
  }

  async screenshot(tab: Tab, maxWidth = 1200): Promise<{ data: string; mediaType: string }> {
    const image = await tab.wc.capturePage();
    const size = image.getSize();
    const scaled = size.width > maxWidth
      ? image.resize({ width: maxWidth, quality: 'good' })
      : image;
    return { data: scaled.toPNG().toString('base64'), mediaType: 'image/png' };
  }

  destroyAll() {
    this.disposed = true;
    this.inspector.dispose();
    if (this.updateTimer) clearTimeout(this.updateTimer);
    this.updateTimer = null;
    const tabs = this.tabs;
    this.tabs = [];
    this.activeId = null;
    const detached = [...this.detached.values()];
    this.detached.clear();
    for (const tab of tabs) tab.destroy();
    for (const window of detached) if (!window.isDestroyed()) window.destroy();
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isPrivateWebUrl(url: string): boolean {
  if (/^https?:\/\//i.test(url) || url === 'about:blank') return true;
  if (!/^blob:/i.test(url)) return false;
  try {
    return /^https?:\/\//i.test(new URL(url).origin);
  } catch {
    return false;
  }
}

/**
 * Replaces Chromium's built-in error page with one that names the problem in
 * plain language and offers a retry.
 *
 * Two things were tried first and did not work. Rewriting the existing document
 * with `executeJavaScript` would have preserved the URL and reload behaviour,
 * but scripts do not run reliably inside Chromium's error pages. Navigating
 * synchronously from inside `did-fail-load` gets aborted while the failed
 * navigation is still being torn down. So: navigate, but on the next tick.
 *
 * A failed first navigation commits no entry, so `getURL()` stays empty
 * afterwards. `Tab.failedUrl` records the address for the omnibox.
 */
function renderErrorPage(wc: WebContents, page: string, stillFailed: () => boolean): void {
  setTimeout(() => {
    if (wc.isDestroyed() || !stillFailed()) return;
    void wc.loadURL(page).catch(() => {});
  }, 0);
}

function isErrorDocument(url: string): boolean {
  return url.startsWith('chrome-error://') || url.startsWith('nabsun://error');
}

