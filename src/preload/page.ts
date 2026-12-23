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
