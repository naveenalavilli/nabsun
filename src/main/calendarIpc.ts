import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ipcMain, WebContentsView, type IpcMainInvokeEvent, type Session, type WebContents } from 'electron';
import { CALENDAR, type CalendarInput } from '../shared/calendar';
import type { CalendarStore } from './calendar';
import { isTrustedUiSender } from './uiSecurity';

export function isCalendarPage(event: IpcMainInvokeEvent, pages: readonly WebContents[]) {
  if (event.sender.isDestroyed() || !pages.includes(event.sender) || !event.senderFrame ||
      event.senderFrame !== event.sender.mainFrame) return false;
  try {
    const url = new URL(event.senderFrame.url);
    return url.protocol === 'nabsun:' && url.hostname === 'desk' && url.pathname === '/';
  } catch { return false; }
}
export function registerCalendarIpc(calendar: CalendarStore, pages: () => WebContents[], reminders?: WebContents, resize?: (height: number) => void) {
  const channels = [CALENDAR.height, CALENDAR.list, CALENDAR.save, CALENDAR.remove, CALENDAR.snooze, CALENDAR.dismiss, CALENDAR.dismissRecoveryNotice];
  for (const channel of channels) {
    ipcMain.handle(channel, async (event, input) => {
      const toast = reminders && isTrustedUiSender(event, channel, [{ contents: reminders,
        url: pathToFileURL(path.join(__dirname, '..', 'renderer', 'reminders', 'index.html')).href,
        channels: new Set([CALENDAR.height, CALENDAR.list, CALENDAR.snooze, CALENDAR.dismiss]),
      }]);
      if (channel === CALENDAR.height) {
        if (!toast || typeof input !== 'number' || !Number.isFinite(input)) throw Error('Untrusted reminder size.');
        resize?.(input); return;
      }
      if (!toast && !isCalendarPage(event, pages())) throw Error('Untrusted Calendar sender.');
      await calendar.ready;
      // Recheck after asynchronous migration; a page may have navigated away.
      if (!toast && !isCalendarPage(event, pages())) throw Error('Calendar page changed.');
      if (channel === CALENDAR.dismissRecoveryNotice) calendar.dismissRecoveryNotice();
      if (channel === CALENDAR.save) calendar.save(input as CalendarInput);
      if (channel === CALENDAR.remove) calendar.remove(input);
      if (channel === CALENDAR.snooze) calendar.snooze(input);
      if (channel === CALENDAR.dismiss) calendar.dismiss(input);
      return calendar.snapshot();
    });
  }
  const changed = (snapshot: unknown) => {
    for (const page of pages()) {
      if (page.isDestroyed()) continue;
      try {
        const url = new URL(page.getURL());
        if (url.protocol === 'nabsun:' && url.hostname === 'desk') page.send(CALENDAR.changed, snapshot);
      } catch { /* A tab may be between documents. */ }
    }
  };
  calendar.on('changed', changed);
  return () => { for (const channel of channels) ipcMain.removeHandler(channel); calendar.off('changed', changed); };
}

/** Import once from the original Chromium origin, even if Calendar is never opened. */
export async function migrateCalendar(calendar: CalendarStore, session: Session) {
  if (calendar.migrated) return;
  const view = new WebContentsView({ webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  try {
    await view.webContents.loadURL('nabsun://desk?view=calendar');
    const raw: string | null = await view.webContents.executeJavaScript("localStorage.getItem('nabsun.calendar')");
    calendar.importLegacy(raw);
  } finally { view.webContents.close(); }
}
