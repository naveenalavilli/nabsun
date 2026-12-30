import { enableWheelZoom } from './wheelZoom';
import { contextBridge, ipcRenderer } from 'electron';
import { CH } from '../shared/ipc';
import './httpsError';

// The sandboxed preload also runs in frames so a wheel gesture over an iframe
// zooms the whole tab. Selection and password features remain top-frame only.
if (process.isMainFrame) require('./pageFeatures');
if (process.isMainFrame && location.protocol === 'nabsun:' && location.hostname === 'history' && location.pathname === '/') {
  contextBridge.exposeInMainWorld('nabsunHistory', {
    removeEntry: (id: number) => ipcRenderer.invoke(CH.historyRemoveEntry, id),
    removeRange: (from: number, through: number) => ipcRenderer.invoke(CH.historyRemoveRange, from, through),
  });
}

enableWheelZoom();

if (process.isMainFrame && location.protocol === 'nabsun:' && location.hostname === 'desk' && location.pathname === '/') {
  contextBridge.exposeInMainWorld('nabsunCalendar', {
    list: () => ipcRenderer.invoke('calendar:list'),
    save: (input: unknown) => ipcRenderer.invoke('calendar:save', input),
    remove: (id: string) => ipcRenderer.invoke('calendar:remove', id),
    snooze: (id: string) => ipcRenderer.invoke('calendar:snooze', id),
    dismissRecoveryNotice: () => ipcRenderer.invoke('calendar:dismiss-recovery-notice'),
    dismiss: (id: string) => ipcRenderer.invoke('calendar:dismiss', id),
    onChanged: (callback: (snapshot: unknown) => void) => {
      const listener = (_event: unknown, snapshot: unknown) => callback(snapshot);
      ipcRenderer.on('calendar:changed', listener);
      return () => ipcRenderer.removeListener('calendar:changed', listener);
    },
  });
}
