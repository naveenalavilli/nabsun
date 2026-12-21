import { contextBridge, ipcRenderer } from 'electron';
import type { TabState } from '../shared/types';

contextBridge.exposeInMainWorld('privateBrowser', {
  command: (command: string, value?: string) => ipcRenderer.send('private:command', command, value),
  onState: (listener: (tabs: TabState[], active: string | null) => void) =>
    ipcRenderer.on('private:state', (_event, tabs, active) => listener(tabs, active)),
  onFocus: (listener: () => void) => ipcRenderer.on('private:focus-address', () => listener()),
  onMessage: (listener: (message: string) => void) =>
    ipcRenderer.on('private:message', (_event, message) => listener(message)),
  onNavigationAccepted: (listener: (value: string) => void) =>
    ipcRenderer.on('private:navigation-accepted', (_event, value) => listener(value)),
});
