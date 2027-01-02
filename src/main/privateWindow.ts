import { SitePermissions } from './sitePermissions';
import { sitePermissionMenu } from './sitePermissionMenu';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BaseWindow, Menu, WebContentsView, session, type Session } from 'electron';
import type { Bookmark, Settings } from '../shared/types';
import { applyBrowserNetwork, defaultNetwork } from './browserNetwork';
import { privacyPaused, webOrigin } from './blockedHosts';
import { attachContextMenu } from './contextMenu';
import { DownloadManager } from './downloads';
import { resolveNavigationInput } from './history';
import { registerInternalProtocol } from './internalPages';
import { NetworkAuth } from './networkAuth';
import { localizedMenu } from './menuLanguage';
import { interfaceText } from '../shared/interfaceMessages';
import { applyPermissionPolicy, applyTrackerBlocking } from './security';
import { isPrivateWebUrl, TabManager } from './tabs';
import { isTrustedUiSender, lockUiNavigation } from './uiSecurity';
import { brandWindow } from './windowBranding';

const privateSessions = new Map<Session, TabManager>();
let networkQueue: Promise<unknown> = Promise.resolve();

export function withBrowserNetworkLock<T>(operation: () => Promise<T>): Promise<T> {
  const result = networkQueue.then(operation);
  networkQueue = result.catch(() => {});
  return result;
}

export async function applyPrivateBrowserNetwork(config: NonNullable<Settings['browserNetwork']>) {
  const results = await Promise.allSettled([...privateSessions.keys()].map(async target => {
    await applyBrowserNetwork(target, { ...config, integratedDomains: '' });
    await target.clearAuthCache();
  }));
  if (results.some(result => result.status === 'rejected')) {
    throw new Error('Could not update the network settings for all private windows.');
  }
}

export function applyPrivatePageZoom(percent: Settings['defaultPageZoom']) {
  for (const tabs of privateSessions.values()) tabs.setDefaultPageZoom(percent);
}

export function openPrivateWindow(getSettings: () => Settings, owner?: BaseWindow, getRegularMenu?: () => Menu | undefined,
  getBookmarks: () => Bookmark[] = () => []) {
  return withBrowserNetworkLock(() => createPrivateWindow(getSettings, owner, getRegularMenu, getBookmarks));
}

async function createPrivateWindow(getSettings: () => Settings, owner: BaseWindow | undefined,
  getRegularMenu: (() => Menu | undefined) | undefined, getBookmarks: () => Bookmark[]) {
  if (owner?.isDestroyed()) return;
  const partition = 'private-' + randomUUID();
  const privateSession = session.fromPartition(partition);
  await applyBrowserNetwork(privateSession, { ...(getSettings().browserNetwork ?? defaultNetwork), integratedDomains: '' });
  if (owner?.isDestroyed()) {
    await privateSession.closeAllConnections().catch(() => {});
    return;
  }
  const sitePermissions = new SitePermissions(undefined, { persistent: false });
  applyPermissionPolicy(privateSession, sitePermissions, false);
  const siteOverrides = new Map<string, boolean>();
  const getPrivacy = (): Settings => {
    const settings = getSettings();
    if (!siteOverrides.size) return settings;
    const paused = new Set(settings.trackingProtectionExceptions);
    for (const [site, value] of siteOverrides) {
      if (value) paused.add(site);
      else paused.delete(site);
    }
    return { ...settings, trackingProtectionExceptions: [...paused] };
  };
  applyTrackerBlocking(privateSession, getPrivacy);
  registerInternalProtocol(privateSession, () => {
    const language = getSettings().interfaceLanguage;
    return {
      THEME: 'dark', INTERFACE_LANGUAGE: language,
      PAGE_MESSAGES: JSON.stringify(Object.fromEntries(['Continue to HTTP site', 'A secure connection is required',
        'Nabsun could not open this page safely in HTTPS-only mode.', 'Try again', 'Go back']
        .map(text => [text, interfaceText(language, text)]))),
    };
  }, undefined, true);

  const window = new BaseWindow({
    title: interfaceText(getSettings().interfaceLanguage, 'Private Browsing · Nabsun'), width: 1060, height: 720, minWidth: 360, minHeight: 360,
    backgroundColor: '#211e32', show: false,
  });
  brandWindow(window);
  const shellFile = path.join(__dirname, '..', 'renderer', 'private', 'index.html');
  const shell = new WebContentsView({ webPreferences: {
    preload: path.join(__dirname, '..', 'preload', 'private.js'),
    contextIsolation: true, nodeIntegration: false, sandbox: true,
  } });
  const contents = shell.webContents;
  lockUiNavigation(contents);
  window.contentView.addChildView(shell);
  const tabs = new TabManager({
    window, partition, sitePermissions, privateBrowsing: true, privacySettings: getPrivacy, homepage: 'about:blank', onFindResult: () => {},
    defaultPageZoom: getSettings().defaultPageZoom,
    preloadPath: path.join(__dirname, '..', 'preload', 'httpsError.js'),
  });
  privateSessions.set(privateSession, tabs);
  const removeLogin = new NetworkAuth(privateSession, undefined, false).installLogin();
  const closeWithOwner = () => { if (!window.isDestroyed()) window.destroy(); };
  owner?.once('closed', closeWithOwner);
  const blockClientCertificate = (
    event: Electron.Event, webContents: Electron.WebContents | null, _url: string,
    _certificates: Electron.Certificate[], complete: (certificate?: Electron.Certificate) => void,
  ) => {
    if (webContents?.session !== privateSession) return;
    event.preventDefault();
    complete();
  };
  app.on('select-client-certificate', blockClientCertificate);
  let closing = false;
  const downloads = new DownloadManager(getSettings);
  const detachDownloads = downloads.attach(privateSession);
  const sendDownloadCount = () => {
    if (!closing && !contents.isDestroyed()) contents.send('private:download-count', downloads.activeCount);
  };
  downloads.on('change', sendDownloadCount);
  const popup = (items: Electron.MenuItemConstructorOptions[]) =>
    Menu.buildFromTemplate(items).popup({ window });
  const localizedPopup = (items: Electron.MenuItemConstructorOptions[]) =>
    popup(localizedMenu(items, getSettings().interfaceLanguage));
  const downloadMenu = () => {
    const items = downloads.list().slice(0, 30);
    if (!items.length) return localizedPopup([{ label: 'No private downloads yet.', enabled: false }]);
    // Filenames and bookmark titles belong to the user, even if they match a menu command.
    popup(items.map(entry => ({
      label: entry.filename,
      submenu: localizedMenu([
        { label: entry.state === 'progressing' && entry.totalBytes
          ? `${Math.floor(entry.receivedBytes / entry.totalBytes * 100)}%`
          : ({ progressing: 'Downloading', completed: 'Completed', interrupted: 'Interrupted', cancelled: 'Cancelled' })[entry.state],
        enabled: false },
        ...(entry.state === 'completed' ? [
          { label: 'Open', click: () => downloads.open(entry.id) },
          { label: 'Show in folder', click: () => downloads.reveal(entry.id) },
        ] : []),
        ...(entry.state === 'progressing' ? [{ label: 'Cancel download', click: () => downloads.cancel(entry.id) }] : []),
      ], getSettings().interfaceLanguage),
    })));
  };
  const bookmarkMenu = () => {
    const bookmarks = getBookmarks().filter(bookmark => /^https?:\/\//i.test(bookmark.url));
    if (!bookmarks.length) return localizedPopup([{ label: 'No bookmarks yet.', enabled: false }]);
    popup(bookmarks.map(bookmark => ({
      label: bookmark.title || bookmark.url,
      click: () => tabs.create(bookmark.url),
    })));
  };
  const siteMenu = () => {
    const active = tabs.active;
    const origin = webOrigin(active?.liveWc?.getURL() ?? '');
    if (!active || !origin) {
      localizedPopup([{ label: 'Open a website to see site controls.', enabled: false }]);
      return;
    }
    const paused = privacyPaused(origin, getPrivacy());
    localizedPopup([
      { label: origin, enabled: false },
      { label: origin.startsWith('https:') ? 'Connection uses HTTPS' : 'Connection is not encrypted', enabled: false },
      { label: active.blockedPopups ? `${active.blockedPopups} pop-up(s) blocked on this page` : 'Permissions apply only to this private window', enabled: false },
      { label: 'Permission changes reload matching private tabs', enabled: false },
      ...sitePermissionMenu(sitePermissions, origin, () => tabs.active === active && webOrigin(active.liveWc?.getURL() ?? '') === origin, () => { for (const tab of tabs.all) if (webOrigin(tab.liveWc?.getURL() ?? '') === origin) tab.reload(); }),
      { type: 'separator' },
      { label: paused ? 'Resume tracking protection' : 'Pause tracking protection', click: () => {
        siteOverrides.set(origin, !paused);
        if (webOrigin(active.liveWc?.getURL() ?? '') === origin) active.reload();
      } },
    ]);
  };
  const sendState = () => {
    if (closing || contents.isDestroyed() || window.isDestroyed()) return;
    if (!tabs.all.length) addTab();
    contents.send('private:state', tabs.states, tabs.activeTabId, getSettings().interfaceLanguage);
  };
  const focusAddress = () => {
    shell.webContents.focus();
    shell.webContents.send('private:focus-address');
  };
  const addTab = () => {
    tabs.create(undefined, { focus: false });
    focusAddress();
  };
  const closeTab = (id: string) => {
    if (tabs.all.length === 1 && tabs.activeTabId === id) {
      window.close();
      return;
    }
    tabs.close(id);
  };
  const refresh = () => {
    tabs.active?.reload();
  };
  const navigateHistory = (direction: 'back' | 'forward') => {
    tabs.active?.goHistory(direction === 'back' ? -1 : 1);
  };
  tabs.on('update', sendState);
  tabs.on('tab-created', tab => attachContextMenu({
    window, tabs, getSettings, contentBounds: () => ({ x: 0, y: 120 }),
    privateBrowsing: true,
  }, tab));
  const trusted = [{ contents, url: pathToFileURL(shellFile).href }];
  contents.ipc.on('private:command', (event, command: string, value?: unknown) => {
    if (!isTrustedUiSender(event, 'private:command', trusted)) return;
    switch (command) {
      case 'new': addTab(); break;
      case 'back': navigateHistory('back'); break;
      case 'forward': navigateHistory('forward'); break;
      case 'reload': refresh(); break;
      case 'bookmarks': bookmarkMenu(); break;
      case 'downloads': downloadMenu(); break;
      case 'site-controls': siteMenu(); break;
      case 'activate': if (typeof value === 'string') tabs.activate(value); break;
      case 'close': if (typeof value === 'string') closeTab(value); break;
      case 'navigate': {
        if (typeof value !== 'string' || value.length > 8192) break;
        const input = value.trim();
        if (!input) break;
        const url = /^blob:/i.test(input) ? input : resolveNavigationInput(input, getSettings());
        if (!isPrivateWebUrl(url)) contents.send('private:message', 'Enter a website address or search term.');
        else {
          const tab = tabs.active ?? tabs.create(undefined, { focus: false });
          contents.send('private:navigation-accepted', value);
          tabs.navigate(tab.id, url);
          tab.liveWc?.focus();
        }
        break;
      }
    }
  });
  const normalMenu = Menu.getApplicationMenu();
  const menu = Menu.buildFromTemplate(localizedMenu([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    { label: 'File', submenu: [
      { label: 'New Private Tab', accelerator: 'CmdOrCtrl+T', click: addTab },
      { id: 'close-private-tab', label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => { if (tabs.active) closeTab(tabs.active.id); } },
      { label: 'Focus Address Bar', accelerator: 'CmdOrCtrl+L', click: focusAddress },
      { label: 'Bookmarks', click: bookmarkMenu },
      { label: 'Downloads', click: downloadMenu },
      { id: 'close-private-window', label: 'Close Private Window', accelerator: 'CmdOrCtrl+Shift+W', click: () => window.close() },
    ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: refresh },
      ...(['in', 'out', 'reset'] as const).map((direction, index) => ({
        label: ['Zoom In', 'Zoom Out', 'Reset Zoom'][index],
        accelerator: ['CmdOrCtrl+=', 'CmdOrCtrl+-', 'CmdOrCtrl+0'][index],
        click: () => { if (tabs.active) tabs.zoom(tabs.active.id, direction); },
      })),
    ] },
  ], getSettings().interfaceLanguage));
  const restoreMenu = () => {
    if (process.platform === 'darwin' && Menu.getApplicationMenu() === menu) {
      Menu.setApplicationMenu(getRegularMenu ? getRegularMenu() ?? null : normalMenu);
    }
  };
  if (process.platform === 'darwin') {
    window.on('focus', () => Menu.setApplicationMenu(menu));
    window.on('blur', restoreMenu);
  } else window.setMenu(menu);
  const layout = () => {
    const [width, height] = window.getContentSize();
    shell.setBounds({ x: 0, y: 0, width, height: 120 });
    tabs.setBounds({ x: 0, y: 120, width, height: Math.max(0, height - 120) });
  };
  window.on('resize', layout);
  window.on('close', () => { closing = true; });
  window.once('closed', () => {
    closing = true;
    detachDownloads();
    downloads.off('change', sendDownloadCount);
    for (const entry of downloads.list()) {
      if (entry.state === 'progressing' || entry.state === 'interrupted') downloads.cancel(entry.id);
    }
    privateSessions.delete(privateSession);
    owner?.removeListener('closed', closeWithOwner);
    removeLogin();
    app.removeListener('select-client-certificate', blockClientCertificate);
    restoreMenu();
    tabs.destroyAll();
    if (!contents.isDestroyed()) contents.close();
    privateSession.webRequest.onBeforeRequest(null);
    privateSession.protocol.unhandle('nabsun');
    privateSession.protocol.unhandle('smart');
    void Promise.allSettled([
      privateSession.closeAllConnections(), privateSession.clearAuthCache(), privateSession.clearData(),
    ]);
  });
  try {
    await contents.loadFile(shellFile);
    if (window.isDestroyed()) return;
    layout();
    window.show();
    addTab();
    return { window, tabs, privateSession, menu };
  } catch (error) {
    if (closing || window.isDestroyed() || owner?.isDestroyed()) return;
    window.destroy();
    throw error;
  }
}
