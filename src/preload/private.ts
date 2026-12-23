import { contextBridge, ipcRenderer } from 'electron';
import type { InterfaceLanguage } from '../shared/interfaceLanguage';
import type { TabState } from '../shared/types';

contextBridge.exposeInMainWorld('privateBrowser', {
  command: (command: string, value?: string) => ipcRenderer.send('private:command', command, value),
  onState: (listener: (tabs: TabState[], active: string | null, language: InterfaceLanguage) => void) =>
    ipcRenderer.on('private:state', (_event, tabs, active, language) => listener(tabs, active, language)),
  onFocus: (listener: () => void) => ipcRenderer.on('private:focus-address', () => listener()),
  onMessage: (listener: (message: string) => void) =>
    ipcRenderer.on('private:message', (_event, message) => listener(message)),
  onNavigationAccepted: (listener: (value: string) => void) =>
    ipcRenderer.on('private:navigation-accepted', (_event, value) => listener(value)),
  onDownloadCount: (listener: (count: number) => void) =>
    ipcRenderer.on('private:download-count', (_event, count) => listener(count)),
});
