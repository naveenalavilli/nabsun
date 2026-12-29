import type { SitePermissions } from './sitePermissions';
import path from 'node:path';
import { CALENDAR, type CalendarSnapshot } from '../shared/calendar';
import { app, autoUpdater, BaseWindow, WebContentsView, screen, type Menu } from 'electron';
import type { Settings, WindowState } from '../shared/types';
import { CH } from '../shared/ipc';
import type { HistoryStore } from './history';
import type { SettingsStore } from './store';
import { TabManager } from './tabs';
import { bindWheelZoom } from './viewZoom';
import { lockUiNavigation } from './uiSecurity';
import { brandWindow } from './windowBranding';

/** Height of the tab strip plus the toolbar, in CSS pixels. */
const TOP_CHROME_H = 88;
const FIND_BAR_H = 40;
const BOOKMARK_BAR_H = 34;
const INFO_BAR_H = 46;
const MIN_SIDEBAR = 300;
const MAX_SIDEBAR_RATIO = 0.6;
const SETTINGS_URL = 'nabsun://settings';
const isSettingsUrl = (url: string) => url === SETTINGS_URL || url === SETTINGS_URL + '/';

/** One renderer moves between hosts, preserving live chat and approval state. */
class AssistantWindow extends BaseWindow {
  readonly view: WebContentsView;
  get webContents() { return this.view.webContents; }

  constructor(width: number, height: number) {
    super({ title: 'Nabsun Assistant', width, height, minWidth: 380, minHeight: 480, show: false, backgroundColor: '#f4f2eb' });
    brandWindow(this);
    this.view = new WebContentsView({ webPreferences: {
      partition: 'assistant-ui', preload: path.join(__dirname, '..', 'preload', 'shell.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    } });
    this.contentView.addChildView(this.view);
    this.on('resize', () => {
      if (!this.contentView.children.includes(this.view)) return;
      const [width, height] = this.getContentSize();
      this.view.setBounds({ x: 0, y: 0, width, height });
    });
  }
}

export class AppWindow {
  browserMenu?: Menu;
  readonly reminders: WebContentsView;
  private reminderHeight = 200;
  private calendarSnapshot: CalendarSnapshot = { entries: [], due: [], timeZone: '' };
  readonly window: BaseWindow;
  readonly shell: WebContentsView;
  readonly overlay: WebContentsView;
  readonly tabs: TabManager;
  readonly assistant: AssistantWindow;
  private assistantDetached: boolean;
  private assistantReady = false;
  private assistantCommands: unknown[] = [];
  private assistantMessages: { channel: string; payload: unknown }[] = [];

  private shellReady = false;
  private disposed = false;
  private quitting = false;
  private noticeVisible = false;
  private lastWindowState: WindowState | null = null;
  private lastContentRect = { x: 0, y: 0, width: 0, height: 0 };
  private readonly onTabsUpdated = () => {
    const active = this.tabs.active;
    const settingsTab = active && (isSettingsUrl(active.url) || (!active.url && active.id === this.pendingSettingsTabId));
    if (settingsTab && this.workspaceName === null) this.showWorkspace('settings');
    else if (!settingsTab && this.workspaceName === 'settings') this.showWorkspace(null);
    else this.pushState();
    this.layoutReminders();
  };
  private pendingSettingsTabId?: string;
  private settingsReturnTabId?: string;
  private workspaceName: 'settings' | 'onboarding' | 'workflows' | 'activity' | null = null;
  private workspaceOpen = false;
  private sidebarOpen: boolean;
  private sidebarWidth: number;
  private findOpen = false;
  private bookmarksBarVisible = true;
  private ribbonVisible = false;
  /**
   * A credential captured from a sign-in form, held in memory only until the
   * user answers the save prompt. Never written to disk before they agree.
   */
  pendingLogin: { origin: string; username: string; password: string } | null = null;
  private overlayVisible = false;
  private readonly overlayLoaded: Promise<void>;

  constructor(
    private readonly settings: SettingsStore,
    private readonly history: HistoryStore,
    sitePermissions?: SitePermissions,
  ) {
    const config = settings.get();
    this.sidebarOpen = config.sidebarOpen;
    this.assistantDetached = config.assistantDetached;
    this.sidebarWidth = config.sidebarWidth;
    this.bookmarksBarVisible = config.bookmarksBarVisible;
    this.ribbonVisible = config.browserRibbonVisible;

    const display = screen.getPrimaryDisplay().workAreaSize;
    this.window = new BaseWindow({
      width: Math.min(1680, Math.round(display.width * 0.92)),
      height: Math.min(1000, Math.round(display.height * 0.92)),
      minWidth: 900,
      minHeight: 600,
      // macOS supplies genuine traffic lights; Windows uses caption buttons in the tab strip.
      frame: process.platform === 'darwin',
      ...(process.platform === 'darwin' ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 14, y: 12 } } : {}),
      // Painted before the renderer has anything up, so it should be the
      // theme's paper rather than a dark flash on a light desktop.
      backgroundColor: '#f4f2eb',
      title: 'Nabsun',
    });
    brandWindow(this.window);

    // The mouse's side buttons. Windows delivers these as app commands rather
    // than as key events, so no menu accelerator can pick them up — and they
    // are how a lot of people navigate without thinking about it.
    this.window.on('app-command', (_event, command) => {
      if (command === 'browser-backward') this.tabs.active?.goHistory(-1);
      else if (command === 'browser-forward') this.tabs.active?.goHistory(1);
    });

    this.shell = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'shell.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.window.contentView.addChildView(this.shell);
    this.reminders = new WebContentsView({ webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'reminders.js'), sandbox: true,
      contextIsolation: true, nodeIntegration: false,
    } });
    this.reminders.setBackgroundColor('#00000000');
    lockUiNavigation(this.reminders.webContents);
    this.reminders.webContents.on('did-finish-load', () => this.setCalendarReminders(this.calendarSnapshot));
    void this.reminders.webContents.loadFile(path.join(__dirname, '..', 'renderer', 'reminders', 'index.html'));

    lockUiNavigation(this.shell.webContents);
    void this.shell.webContents.loadFile(path.join(__dirname, '..', 'renderer', 'shell', 'index.html'));

    this.assistant = new AssistantWindow(Math.min(560, display.width), Math.min(820, display.height));
    const clearAttention = () => {
      if (!this.window.isDestroyed()) this.window.flashFrame(false);
    };
    this.window.on('focus', clearAttention);
    this.assistant.on('focus', clearAttention);
    this.assistant.setMenuBarVisibility(false);
    lockUiNavigation(this.assistant.webContents);
    this.assistant.on('close', event => {
      // A refused close would cancel the quit, and with it a system shutdown.
      if (this.quitting) return;
      // Keep the renderer and pending approval cards alive when hidden.
      event.preventDefault();
      this.toggleSidebar(false);
    });
    const assistantContents = this.assistant.webContents;
    assistantContents.setZoomMode('isolated');
    bindWheelZoom(assistantContents, direction => this.zoomAssistant(direction === 'in' ? 0.1 : -0.1),
      () => this.sidebarOpen && (this.assistantDetached ? this.assistant.isVisible() : this.assistant.view.getVisible()));
    assistantContents.on('before-input-event', (event, input) => {
      const modifier = process.platform === 'darwin' ? input.meta : input.control;
      if (input.type !== 'keyDown' || !modifier || input.alt) return;
      const delta = ['+', '='].includes(input.key) ? 0.1 : input.key === '-' ? -0.1 : null;
      if (delta !== null || input.key === '0') {
        event.preventDefault();
        this.zoomAssistant(delta);
      }
    });
    void this.assistant.webContents.loadFile(path.join(__dirname, '..', 'renderer', 'shell', 'index.html'), { query: { assistant: '1' } });

    // A thrown exception in the shell silently kills the browser chrome — no
    // tab strip, no buttons — with nothing visible anywhere. Surface it.
    if (!app.isPackaged) {
      this.shell.webContents.on('console-message', (event) => {
        if (event.level === 'error' || event.level === 'warning') {
          console.error(`[shell:${event.level}] ${event.message} (${event.sourceId}:${event.lineNumber})`);
        }
      });
    }
    this.shell.webContents.on('preload-error', (_e, preloadPath, error) => {
      if (app.isPackaged) console.error('[shell] preload failed');
      else console.error(`[shell] preload failed: ${preloadPath}`, error);
    });
    this.shell.webContents.on('render-process-gone', (_e, details) => {
      console.error('[shell] renderer process gone:', details.reason);
    });

    this.overlay = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'overlay.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        transparent: true,
      },
    });
    this.overlay.setBackgroundColor('#00000000');
    lockUiNavigation(this.overlay.webContents);
    this.overlayLoaded = this.overlay.webContents.loadFile(
      path.join(__dirname, '..', 'renderer', 'overlay', 'index.html'),
    );

    this.tabs = new TabManager({
      window: this.window,
      preloadPath: path.join(__dirname, '..', 'preload', 'page.js'),
      partition: 'persist:nabsun',
      history: this.history,
      privacySettings: () => settings.get(),
      sitePermissions,
      getRegularMenu: () => this.browserMenu,
      homepage: config.homepage,
      defaultPageZoom: config.defaultPageZoom,
      onFindResult: (r) => this.send(CH.findResult, r),
    });

    this.tabs.on('update', this.onTabsUpdated);
    this.window.on('resize', () => this.layout());
    this.window.on('maximize', () => this.layout());
    this.window.on('unmaximize', () => this.layout());
    // Native update installation closes windows before app's before-quit.
    // Allow the assistant to close instead of vetoing the restart by hiding.
    const prepareForUpdate = () => this.prepareToQuit();
    autoUpdater.on('before-quit-for-update', prepareForUpdate);
    this.window.on('closed', () => {
      autoUpdater.removeListener('before-quit-for-update', prepareForUpdate);
      this.disposed = true;
      this.overlayRequest++;
      this.tabs.off('update', this.onTabsUpdated);
      this.assistantCommands = [];
      this.assistantMessages = [];
      if (!this.assistant.isDestroyed()) {
        const assistantContents = this.assistant.webContents;
        this.assistant.destroy();
        if (!assistantContents.isDestroyed()) assistantContents.close();
      }
      this.tabs.destroyAll();
      this.hideExtensionPopup();
      // BaseWindow does not own the lifetime of its WebContentsViews.
      for (const view of [this.shell, this.overlay, this.reminders]) {
        const contents = view.webContents;
        if (contents && !contents.isDestroyed()) contents.close();
      }
      this.pendingLogin = null;
    });

    this.layout();
  }

  /* ------------------------------------------------------------- layout -- */

  /** Extra chrome rows stacked under the toolbar, each shrinking the page. */
  private chromeHeight(): number {
    return (
      TOP_CHROME_H +
      (this.ribbonVisible ? 44 : 0) +
      (this.bookmarksBarVisible ? BOOKMARK_BAR_H : 0) +
      (this.findOpen ? FIND_BAR_H : 0) +
      ((this.pendingLogin || this.noticeVisible) ? INFO_BAR_H : 0)
    );
  }

  private contentRect() {
    if (this.disposed || this.window.isDestroyed()) return this.lastContentRect;
    const [width, height] = this.window.getContentSize();
    const top = this.chromeHeight();
    const sidebar = this.sidebarOpen && !this.assistantDetached ? this.clampSidebar(this.sidebarWidth) + 3 : 0;
    return this.lastContentRect = {
      x: 0,
      y: top,
      width: Math.max(0, width - sidebar),
      height: Math.max(0, height - top),
    };
  }

  private clampSidebar(width: number): number {
    if (this.disposed || this.window.isDestroyed()) return this.lastWindowState?.sidebarWidth ?? width;
    const [winWidth] = this.window.getContentSize();
    return Math.max(MIN_SIDEBAR, Math.min(width, Math.round(winWidth * MAX_SIDEBAR_RATIO)));
  }

  /** Where the page view sits, for translating page coordinates to window ones. */
  get contentBounds() {
    return this.contentRect();
  }

  layout() {
    if (this.disposed || this.window.isDestroyed()) return;
    const [width, height] = this.window.getContentSize();
    this.shell.setBounds({ x: 0, y: 0, width, height });
    this.overlay.setBounds({ x: 0, y: 0, width, height });
    this.tabs.setBounds(this.contentRect());
    this.layoutReminders();
    if (!this.assistantDetached) {
      this.assistant.view.setVisible(this.sidebarOpen && !this.workspaceOpen);
      const sidebarWidth = this.clampSidebar(this.sidebarWidth);
      this.assistant.view.setBounds({ x: width - sidebarWidth, y: this.chromeHeight(), width: sidebarWidth, height: Math.max(0, height - this.chromeHeight()) });
    } else {
      const [assistantWidth, assistantHeight] = this.assistant.getContentSize();
      this.assistant.view.setBounds({ x: 0, y: 0, width: assistantWidth, height: assistantHeight });
    }
    this.pushState();
  }

  setCalendarReminders(snapshot: CalendarSnapshot) {
    if (this.disposed || this.reminders.webContents.isDestroyed()) return;
    this.calendarSnapshot = snapshot;
    this.reminders.webContents.send(CALENDAR.changed, snapshot);
    this.reminders.webContents.send('calendar:appearance', this.settings.get().theme);
    this.layoutReminders();
  }

  setReminderHeight(height: number) {
    const next = Math.max(80, Math.min(510, Math.ceil(height)));
    if (this.reminderHeight === next) return;
    this.reminderHeight = next;
    this.layoutReminders();
  }

  private layoutReminders() {
    if (this.disposed || this.window.isDestroyed() || !this.reminders) return;
    const parent = this.window.contentView;
    if (!this.calendarSnapshot.due.length) {
      if (parent.children.includes(this.reminders)) {
        const hadFocus = this.reminders.webContents.isFocused();
        parent.removeChildView(this.reminders);
        if (hadFocus) (this.workspaceOpen ? this.shell.webContents : this.tabs.active?.liveWc ?? this.shell.webContents).focus();
      }
      return;
    }
    const [width, height] = this.window.getContentSize();
    const cardWidth = Math.min(380, width);
    const y = Math.min(this.chromeHeight() + 4, Math.max(0, height - 80));
    this.reminders.setBounds({ x: Math.max(0, width - cardWidth - 4), y,
      width: cardWidth, height: Math.max(1, Math.min(height - y, this.reminderHeight)) });
    parent.addChildView(this.reminders);
    // Address suggestions and command palette keep priority while open.
    if (this.overlayVisible) parent.addChildView(this.overlay);
  }

  /** From here on the assistant window closes for real instead of hiding. */
  prepareToQuit() {
    this.quitting = true;
  }

  openWorkspace(name: 'settings' | 'onboarding' | 'workflows' | 'activity' | null) {
    if (this.disposed || this.window.isDestroyed()) return;
    if (name === 'settings') {
      const previous = this.tabs.active;
      const tab = this.tabs.all.find(tab => isSettingsUrl(tab.url) || (!tab.url && tab.id === this.pendingSettingsTabId))
        ?? this.tabs.create(SETTINGS_URL, { background: true });
      if (!tab.url) this.pendingSettingsTabId = tab.id;
      if (previous && previous.id !== tab.id) this.settingsReturnTabId = previous.id;
      if (this.tabs.activeTabId !== tab.id) this.tabs.activate(tab.id, false);
      if (this.workspaceName === 'settings') return;
    }
    this.showWorkspace(name);
  }

  closeWorkspace() {
    const active = this.tabs.active;
    if (!active || (!isSettingsUrl(active.url) && (active.url || active.id !== this.pendingSettingsTabId))) {
      this.showWorkspace(null);
      return;
    }
    const previous = this.settingsReturnTabId && this.tabs.byId(this.settingsReturnTabId);
    const browserTab = previous && !isSettingsUrl(previous.url) ? previous
      : this.tabs.all.find(tab => tab.id !== this.tabs.activeTabId && !isSettingsUrl(tab.url));
    if (browserTab) this.tabs.activate(browserTab.id);
    else this.tabs.create();
    if (this.workspaceName) this.showWorkspace(null);
  }

  private showWorkspace(name: 'settings' | 'onboarding' | 'workflows' | 'activity' | null) {
    if (this.disposed || this.window.isDestroyed()) return;
    this.workspaceName = name;
    this.workspaceOpen = name !== null;
    this.hideOverlay();
    this.hideExtensionPopup();
    this.tabs.setContentVisible(!this.workspaceOpen);
    this.layout();
    if (this.shellReady) this.shell.webContents.send(CH.overlayCommand, { command: 'workspace', arg: name });
    if (name) {
      this.window.show();
      this.window.focus();
      this.shell.webContents.focus();
    } else this.tabs.active?.wc.focus();
  }

  /* -------------------------------------------------------------- state -- */

  get state(): WindowState {
    if (this.disposed || this.window.isDestroyed()) {
      return this.lastWindowState ?? {
        tabs: [], activeTabId: null, maximized: false, sidebarOpen: this.sidebarOpen,
        assistantDetached: this.assistantDetached, sidebarWidth: this.sidebarWidth,
        findOpen: this.findOpen, bookmarksBarVisible: this.bookmarksBarVisible,
      };
    }
    return this.lastWindowState = {
      ribbonVisible: this.ribbonVisible,
      pageZoom: Math.round((this.tabs.active?.liveWc?.getZoomFactor() ?? 1) * 100),
      pageActionsAvailable: !!this.tabs.active?.liveWc && !this.workspaceOpen && this.tabs.active.view.getVisible(),
      maximized: this.window.isMaximized(),
      tabs: this.tabs.states,
      activeTabId: this.tabs.activeTabId,
      sidebarOpen: this.sidebarOpen,
      assistantDetached: this.assistantDetached,
      sidebarWidth: this.clampSidebar(this.sidebarWidth),
      findOpen: this.findOpen,
      bookmarksBarVisible: this.bookmarksBarVisible,
    };
  }

  pushState() {
    if (this.disposed || this.window.isDestroyed()) return;
    this.send(CH.windowState, this.state);
  }

  send(channel: string, payload?: unknown) {
    if (this.disposed || this.window.isDestroyed()) return;
    if (channel === CH.notice) {
      this.noticeVisible = true;
      this.layout();
    }
    if (channel === CH.overlayCommand) {
      const command = (payload as { command?: string })?.command;
      if (command === 'open-settings' || command === 'open-clear-data') {
        this.openWorkspace('settings');
        if (command === 'open-clear-data') this.shell.webContents.send(channel, { command: 'reveal-clear-data' });
        return;
      }
      if (command && ['ask-ai', 'ask-selection', 'open-bookmarks', 'open-passwords', 'open-downloads'].includes(command)) {
        this.showAssistantCommand(payload);
        return;
      }
      if (!this.shell.webContents.isDestroyed()) this.shell.webContents.send(channel, payload);
      return;
    }
    if (new Set<string>([CH.agentEvent, CH.agentApprovalRequest, CH.agentQuestion]).has(channel)) {
      if (this.assistant.isDestroyed()) return;
      if (channel !== CH.agentEvent) {
        const focused = this.window.isFocused() || this.assistant.isFocused();
        if (focused) this.toggleSidebar(true);
        else {
          this.sidebarOpen = true;
          if (this.assistantDetached && this.assistantReady && !this.assistant.isVisible() && !this.assistant.isMinimized()) {
            this.assistant.showInactive();
          }
          this.layout();
          this.window.flashFrame(true);
        }
      }
      if (this.assistantReady) this.assistant.webContents.send(channel, payload);
      else this.assistantMessages.push({ channel, payload });
      return;
    }
    if (this.shell.webContents.isDestroyed()) return;
    this.shell.webContents.send(channel, payload);
    if (this.assistantReady && !this.assistant.isDestroyed()) this.assistant.webContents.send(channel, payload);
  }

  readyShell() {
    if (this.disposed || this.window.isDestroyed()) return;
    this.shellReady = true;
    this.pushState();
    if (this.workspaceName) this.shell.webContents.send(CH.overlayCommand, { command: 'workspace', arg: this.workspaceName });
  }

  readyAssistant() {
    if (this.disposed || this.window.isDestroyed()) return;
    this.assistantReady = true;
    this.applySettings(this.settings.get());
    this.pushState();
    for (const { channel, payload } of this.assistantMessages.splice(0)) this.assistant.webContents.send(channel, payload);
    for (const payload of this.assistantCommands.splice(0)) this.assistant.webContents.send(CH.overlayCommand, payload);
    this.setAssistantDetached(this.assistantDetached, false);
  }

  showAssistantCommand(payload: unknown) {
    if (this.disposed || this.window.isDestroyed()) return;
    this.toggleSidebar(true);
    if (this.assistantReady) this.assistant.webContents.send(CH.overlayCommand, payload);
    else this.assistantCommands.push(payload);
  }

  zoomAssistant(delta: number | null) {
    if (this.disposed || this.window.isDestroyed()) return;
    const wc = this.assistant.webContents;
    const factor = delta === null ? 1 : Math.max(0.75, Math.min(2, Math.round((wc.getZoomFactor() + delta) * 100) / 100));
    wc.setZoomFactor(factor);
    this.settings.set({ assistantZoom: factor });
  }

  sendOverlay(channel: string, payload?: unknown) {
    if (this.disposed || this.window.isDestroyed()) return;
    if (this.overlay.webContents.isDestroyed()) return;
    this.overlay.webContents.send(channel, payload);
  }

  /* ------------------------------------------------------------ sidebar -- */

  toggleSidebar(open?: boolean) {
    if (this.disposed || this.window.isDestroyed()) return;
    if ((open ?? !this.sidebarOpen) && this.workspaceOpen) this.closeWorkspace();
    this.sidebarOpen = open ?? !this.sidebarOpen;
    if (this.sidebarOpen && this.assistantReady) {
      if (this.assistantDetached) {
        this.assistant.show();
        this.assistant.focus();
      } else {
        this.window.show();
        this.window.focus();
        this.assistant.webContents.focus();
      }
    } else if (!this.sidebarOpen) this.assistant.hide();
    this.settings.set({ sidebarOpen: this.sidebarOpen });
    this.layout();
  }

  setAssistantDetached(detached: boolean, save = true) {
    if (this.disposed || this.window.isDestroyed()) return;
    this.assistantDetached = detached;
    const view = this.assistant.view;
    for (const host of [this.window, this.assistant]) {
      if (host.contentView.children.includes(view)) host.contentView.removeChildView(view);
    }
    (detached ? this.assistant : this.window).contentView.addChildView(view);
    if (this.overlayVisible) {
      this.window.contentView.removeChildView(this.overlay);
      this.window.contentView.addChildView(this.overlay);
    }
    view.setVisible(true);
    if (!detached || !this.sidebarOpen) this.assistant.hide();
    else if (this.assistantReady) this.assistant.show();
    if (save) this.settings.set({ assistantDetached: detached });
    this.layout();
    if (this.sidebarOpen && this.assistantReady) this.assistant.webContents.focus();
  }

  resizeSidebar(width: number) {
    if (this.disposed || this.window.isDestroyed()) return;
    this.sidebarWidth = this.clampSidebar(width);
    this.settings.set({ sidebarWidth: this.sidebarWidth });
    this.layout();
  }

  toggleBookmarksBar(visible?: boolean) {
    if (this.disposed || this.window.isDestroyed()) return;
    this.bookmarksBarVisible = visible ?? !this.bookmarksBarVisible;
    this.settings.set({ bookmarksBarVisible: this.bookmarksBarVisible });
    this.layout();
  }

  /** Shows or hides the "save password?" bar, which shrinks the page area. */
  setPendingLogin(login: { origin: string; username: string; password: string } | null, keepNotice = false) {
    if (this.disposed || this.window.isDestroyed()) return;
    const had = Boolean(this.pendingLogin || this.noticeVisible);
    this.pendingLogin = login;
    if (!keepNotice) this.noticeVisible = false;
    if (had !== Boolean(login || this.noticeVisible)) this.layout();
  }

  setFindOpen(open: boolean) {
    if (this.disposed || this.window.isDestroyed()) return;
    if (this.findOpen === open) return;
    this.findOpen = open;
    if (!open) this.tabs.stopFind();
    this.layout();
  }

  /* ------------------------------------------------------------ overlay -- */

  /**
   * The overlay is only attached while something is showing. A permanently
   * attached transparent view would swallow every click meant for the page.
   */
  private overlayRequest = 0;

  focusNewTabAddress(tabId: string) {
    const focus = () => {
      if (this.disposed || this.tabs.activeTabId !== tabId || this.workspaceOpen || this.overlayVisible) return;
      this.window.focus();
      this.shell.webContents.focus();
      this.shell.webContents.send(CH.overlayCommand, { command: 'focus-new-tab-address', arg: tabId });
    };
    focus();
    // Chromium may move focus back to the page when its first navigation commits.
    const contents = this.tabs.byId(tabId)?.liveWc;
    if (!contents?.isLoading()) return;
    const cancel = () => contents.removeListener('did-stop-loading', restore);
    const restore = () => {
      contents.removeListener('before-mouse-event', onMouse);
      if (this.window.isFocused()) focus();
    };
    const onMouse = (_event: Electron.Event, input: Electron.MouseInputEvent) => {
      if (input.type !== 'mouseDown') return;
      cancel();
      contents.removeListener('before-mouse-event', onMouse);
    };
    contents.on('before-mouse-event', onMouse);
    contents.once('did-stop-loading', restore);
  }

  showOverlay(kind: 'omnibox' | 'palette', payload: unknown) {
    if (this.disposed || this.window.isDestroyed()) return;
    const request = ++this.overlayRequest;
    if (kind === 'omnibox') {
      // Measure the actual toolbar, including extension buttons and window size.
      void this.shell.webContents.executeJavaScript(`(() => {
        const r = document.getElementById('omnibox').getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height, viewportWidth: innerWidth };
      })()`).then(async anchor => {
        await this.overlayLoaded;
        if (request === this.overlayRequest) this.presentOverlay(kind, { ...(payload as object), anchor });
      }).catch(err => console.error('[omnibox] Could not measure address bar', err));
      return;
    }
    void this.overlayLoaded.then(() => {
      if (request === this.overlayRequest) this.presentOverlay(kind, payload);
    }).catch(err => console.error('[overlay] Could not open command palette', err));
  }

  private presentOverlay(kind: 'omnibox' | 'palette', payload: unknown) {
    if (this.disposed || this.window.isDestroyed()) return;
    this.window.contentView.addChildView(this.overlay);
    if (!this.overlayVisible) {
      this.overlayVisible = true;
      this.layout();
    }
    // The overlay has no settings channel of its own, and it is only ever on
    // screen in response to this message — so the theme rides along with it
    // rather than the overlay guessing from the OS and mismatching the shell.
    const theme = this.settings.get().theme;
    this.overlay.webContents.focus();
    this.sendOverlay(CH.overlayOpen, {
      kind,
      payload,
      theme: theme === 'system' ? null : theme,
      appearance: this.settings.get().appearance,
    });
  }

  hideOverlay() {
    if (this.disposed || this.window.isDestroyed()) return;
    this.overlayRequest++;
    if (!this.overlayVisible) return;
    this.window.contentView.removeChildView(this.overlay);
    this.overlayVisible = false;
    this.tabs.active?.wc.focus();
  }

  get isOverlayVisible(): boolean {
    return this.overlayVisible;
  }

  /* -------------------------------------------------- extension popups -- */

  private popup: WebContentsView | null = null;
  /** Resolves an extension id to its popup URL and size. */
  private popupResolver: ((id: string) => { url: string } | null) | null = null;

  setExtensionPopupResolver(resolve: (id: string) => { url: string } | null) {
    this.popupResolver = resolve;
  }

  /**
   * Chromium does not draw extension toolbar buttons or their popups — that is
   * browser UI, and in Electron the browser is us. The popup is a plain view in
   * the extension's own session, anchored under its button.
   */
  showExtensionPopup(extensionId: string, anchorX: number) {
    if (this.disposed || this.window.isDestroyed()) return;
    this.hideExtensionPopup();
    const target = this.popupResolver?.(extensionId);
    if (!target) return;

    const width = 380;
    const height = 520;
    const [winWidth] = this.window.getContentSize();

    const view = new WebContentsView({
      webPreferences: {
        // Must match the tabs' partition, or the extension is not installed
        // in the session this view runs in.
        partition: 'persist:nabsun',
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    this.popup = view;
    this.window.contentView.addChildView(view);
    view.setBorderRadius(8);
    view.setBounds({
      // Keep the popup on screen when its button is near the right edge.
      x: Math.max(8, Math.min(Math.round(anchorX) - width + 20, winWidth - width - 8)),
      y: TOP_CHROME_H - 4,
      width,
      height,
    });
    void view.webContents.loadURL(target.url);

    // Dismiss the way a real popup does: on blur, or on Escape.
    view.webContents.on('blur', () => this.hideExtensionPopup());
    view.webContents.on('before-input-event', (_e, input) => {
      if (input.key === 'Escape') this.hideExtensionPopup();
    });
    view.webContents.focus();
  }

  hideExtensionPopup() {
    if (!this.popup) return;
    const view = this.popup;
    this.popup = null;
    try {
      this.window.contentView.removeChildView(view);
    } catch {
      /* already gone */
    }
    const contents = view.webContents;
    if (contents && !contents.isDestroyed()) contents.close();
  }

  applySettings(next: Settings) {
    if (this.disposed || this.window.isDestroyed()) return;
    this.reminders.webContents.send('calendar:appearance', next.theme);
    this.tabs.setDefaultPageZoom(next.defaultPageZoom);
    if (this.ribbonVisible !== next.browserRibbonVisible) {
      this.ribbonVisible = next.browserRibbonVisible;
      this.layout();
    }
    if (next.assistantDetached !== this.assistantDetached) this.setAssistantDetached(next.assistantDetached, false);
    if (!this.assistant.isDestroyed()) {
      const zoom = Number.isFinite(next.assistantZoom) ? Math.max(0.75, Math.min(2, next.assistantZoom)) : 1;
      this.assistant.webContents.setZoomFactor(zoom);
    }
    if (next.sidebarWidth !== this.sidebarWidth) {
      this.sidebarWidth = next.sidebarWidth;
      this.layout();
    }
  }
}

