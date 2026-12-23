import { contextBridge, ipcRenderer } from 'electron';
import { CH } from '../shared/ipc';

if (process.isMainFrame && location.protocol === 'nabsun:' && location.hostname === 'error' && location.pathname === '/') {
  contextBridge.exposeInMainWorld('nabsunHttpsError', {
    continueToHttp: () => ipcRenderer.invoke(CH.continueHttp),
  });
}
