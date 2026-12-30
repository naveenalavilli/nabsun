import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { app, clipboard, dialog } from 'electron';
import type { AppWindow } from './appWindow';
import type { RibbonAction, RibbonResult } from '../shared/browserRibbon';

export function browserRibbonActions(win: AppWindow) {
  let busy = false;
  return async (action: RibbonAction): Promise<RibbonResult> => {
    if (!['screenshot', 'zoom-in', 'zoom-out', 'zoom-reset', 'copy-link', 'print'].includes(action)) throw Error('Unknown browser tool.');
    const tab = win.tabs.active, contents = tab?.liveWc;
    if (!tab || !contents || !win.state.pageActionsAvailable) throw Error('Open a visible browser page first.');
    if (busy) throw Error('Finish the current browser action first.');
    if (action.startsWith('zoom-')) {
      win.tabs.zoom(tab.id, action === 'zoom-in' ? 'in' : action === 'zoom-out' ? 'out' : 'reset');
      return { message: `Page zoom ${Math.round(contents.getZoomFactor() * 100)}%` };
    }
    if (action === 'copy-link') { await clipboard.writeText(tab.failedUrl ?? contents.getURL()); return { message: 'Page link copied.' }; }
    busy = true;
    try {
      if (action === 'print') return await new Promise<RibbonResult>((resolve, reject) => {
        contents.print({ silent: false, printBackground: true }, (success, reason) => {
          if (success) resolve({ message: 'Page sent to the printer.' });
          else if (/cancel/i.test(reason)) resolve({ message: '', canceled: true });
          else reject(Error(reason || 'Could not print this page.'));
        });
      });
      const url = contents.getURL();
      const image = await contents.capturePage().catch(() => { throw Error('The page is not ready to capture. Wait for it to finish drawing, then try again.'); });
      if (image.isEmpty()) throw Error('The page has no image to capture yet. Try again after it loads.');
      if (contents.isDestroyed() || win.tabs.active !== tab || contents.getURL() !== url || !win.state.pageActionsAvailable) throw Error('The page changed during capture. Try again.');
      const title = (contents.getTitle() || 'Nabsun screenshot').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/[. ]+$/g, '').slice(0, 100) || 'Nabsun screenshot';
      const selected = await dialog.showSaveDialog(win.window, { title: 'Save visible page screenshot',
        defaultPath: path.join(app.getPath('downloads'), title + '.png'), filters: [{ name: 'PNG image', extensions: ['png'] }] });
      if (selected.canceled || !selected.filePath) return { message: '', canceled: true };
      const temporary = path.join(path.dirname(selected.filePath), `.nabsun-screenshot-${randomUUID()}.tmp`);
      try { await fs.writeFile(temporary, image.toPNG(), { flag: 'wx' }); await fs.rename(temporary, selected.filePath); }
      finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
      return { message: 'Screenshot saved.' };
    } finally { busy = false; }
  };
}
