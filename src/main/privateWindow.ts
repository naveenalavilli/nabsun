import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BaseWindow, Menu, WebContentsView, session } from 'electron';
import type { Settings } from '../shared/types';
import { applyBrowserNetwork, defaultNetwork } from './browserNetwork';
import { resolveNavigationInput } from './history';
import { isPrivateWebUrl, TabManager } from './tabs';
import { isTrustedUiSender, lockUiNavigation } from './uiSecurity';

export async function openPrivateWindow(settings: Settings) {
  const partition = 'private-' + randomUUID();
  const privateSession = session.fromPartition(partition);
  await applyBrowserNetwork(privateSession, { ...(settings.browserNetwork ?? defaultNetwork), integratedDomains: '' });
  privateSession.setPermissionCheckHandler(() => false);
  privateSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));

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
    if (!contents.isDestroyed()) contents.send('private:state', tabs.states, tabs.activeTabId);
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
        if (typeof value !== 'string' || value.length > 8192 || !tabs.active) break;
        const input = value.trim();
        if (!input) break;
        const url = resolveNavigationInput(input, settings.searchEngine);
        if (isPrivateWebUrl(url)) tabs.navigate(tabs.active.id, url);
        else contents.send('private:message', 'Enter a website address or search term.');
        break;
      }
    }
  });
  const normalMenu = Menu.getApplicationMenu();
  const menu = Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    { label: 'File', submenu: [
      { label: 'New Private Tab', accelerator: 'CmdOrCtrl+T', click: addTab },
      { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => { if (tabs.active) closeTab(tabs.active.id); } },
      { label: 'Focus Address Bar', accelerator: 'CmdOrCtrl+L', click: focusAddress },
      { role: 'close' },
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
    return { window, tabs, privateSession };
  } catch (error) {
    if (!window.isDestroyed()) window.destroy();
    throw error;
  }
}
