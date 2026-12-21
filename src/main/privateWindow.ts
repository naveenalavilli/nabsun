import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BaseWindow, Menu, WebContentsView, session, type Session } from 'electron';
import type { Settings } from '../shared/types';
import { applyBrowserNetwork, defaultNetwork } from './browserNetwork';
import { attachContextMenu } from './contextMenu';
import { resolveNavigationInput } from './history';
import { registerInternalProtocol } from './internalPages';
import { NetworkAuth } from './networkAuth';
import { applyPermissionPolicy, applyTrackerBlocking } from './security';
import { isPrivateWebUrl, TabManager } from './tabs';
import { isTrustedUiSender, lockUiNavigation } from './uiSecurity';

const privateSessions = new Set<Session>();
let networkQueue: Promise<unknown> = Promise.resolve();

export function withBrowserNetworkLock<T>(operation: () => Promise<T>): Promise<T> {
  const result = networkQueue.then(operation);
  networkQueue = result.catch(() => {});
  return result;
}

export async function applyPrivateBrowserNetwork(config: NonNullable<Settings['browserNetwork']>) {
  const results = await Promise.allSettled([...privateSessions].map(async target => {
    await applyBrowserNetwork(target, { ...config, integratedDomains: '' });
    await target.clearAuthCache();
  }));
  if (results.some(result => result.status === 'rejected')) {
    throw new Error('Could not update the network settings for all private windows.');
  }
}

export function openPrivateWindow(getSettings: () => Settings, owner?: BaseWindow) {
  return withBrowserNetworkLock(() => createPrivateWindow(getSettings, owner));
}

async function createPrivateWindow(getSettings: () => Settings, owner?: BaseWindow) {
  if (owner?.isDestroyed()) return;
  const partition = 'private-' + randomUUID();
  const privateSession = session.fromPartition(partition);
  await applyBrowserNetwork(privateSession, { ...(getSettings().browserNetwork ?? defaultNetwork), integratedDomains: '' });
  if (owner?.isDestroyed()) return;
  applyPermissionPolicy(privateSession, undefined, false);
  applyTrackerBlocking(privateSession, getSettings);
  registerInternalProtocol(privateSession, () => ({ THEME: 'dark' }), undefined, true);

  const window = new BaseWindow({
    title: 'Private Browsing · Nabsun', width: 1060, height: 720, minWidth: 360, minHeight: 360,
    backgroundColor: '#211e32', show: false,
  });
  const shellFile = path.join(__dirname, '..', 'renderer', 'private', 'index.html');
  const shell = new WebContentsView({ webPreferences: {
    preload: path.join(__dirname, '..', 'preload', 'private.js'),
    contextIsolation: true, nodeIntegration: false, sandbox: true,
  } });
  const contents = shell.webContents;
  lockUiNavigation(contents);
  window.contentView.addChildView(shell);
  const tabs = new TabManager({
    window, partition, privateBrowsing: true, homepage: 'about:blank', onFindResult: () => {},
  });
  privateSessions.add(privateSession);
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
  const sendState = () => {
    if (contents.isDestroyed() || window.isDestroyed()) return;
    if (!tabs.all.length) addTab();
    contents.send('private:state', tabs.states, tabs.activeTabId);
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
    tabs.close(id);
    if (!tabs.all.length) window.close();
  };
  const refresh = () => {
    const tab = tabs.active;
    if (!tab) return;
    if (tab.failedUrl) tabs.navigate(tab.id, tab.failedUrl);
    else tab.liveWc?.reload();
  };
  const navigateHistory = (direction: 'back' | 'forward') => {
    const history = tabs.active?.liveWc?.navigationHistory;
    if (direction === 'back' && history?.canGoBack()) history.goBack();
    if (direction === 'forward' && history?.canGoForward()) history.goForward();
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
      case 'activate': if (typeof value === 'string') tabs.activate(value); break;
      case 'close': if (typeof value === 'string') closeTab(value); break;
      case 'navigate': {
        if (typeof value !== 'string' || value.length > 8192) break;
        const input = value.trim();
        if (!input) break;
        const url = resolveNavigationInput(input, getSettings().searchEngine);
        if (!isPrivateWebUrl(url)) contents.send('private:message', 'Enter a website address or search term.');
        else {
          const tab = tabs.active ?? tabs.create(undefined, { focus: false });
          tabs.navigate(tab.id, url);
          tab.liveWc?.focus();
        }
        break;
      }
    }
  });
  const normalMenu = Menu.getApplicationMenu();
  const menu = Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    { label: 'File', submenu: [
      { label: 'New Private Tab', accelerator: 'CmdOrCtrl+T', click: addTab },
      { id: 'close-private-tab', label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => { if (tabs.active) closeTab(tabs.active.id); } },
      { label: 'Focus Address Bar', accelerator: 'CmdOrCtrl+L', click: focusAddress },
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
  ]);
  const restoreMenu = () => {
    if (process.platform === 'darwin' && Menu.getApplicationMenu() === menu) {
      Menu.setApplicationMenu(normalMenu);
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
  window.once('closed', () => {
    privateSessions.delete(privateSession);
    owner?.removeListener('closed', closeWithOwner);
    removeLogin();
    app.removeListener('select-client-certificate', blockClientCertificate);
    restoreMenu();
    tabs.destroyAll();
    if (!contents.isDestroyed()) contents.close();
    void privateSession.clearData().catch(() => { /* Session is in memory and will not be reused. */ });
  });
  try {
    await contents.loadFile(shellFile);
    if (window.isDestroyed()) return;
    layout();
    window.show();
    addTab();
    return { window, tabs, privateSession, menu };
  } catch (error) {
    if (!window.isDestroyed()) window.destroy();
    throw error;
  }
}
