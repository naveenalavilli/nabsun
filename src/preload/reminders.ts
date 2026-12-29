import { contextBridge, ipcRenderer } from 'electron';
import { CALENDAR, type CalendarSnapshot } from '../shared/calendar';
export interface RemindersApi {
  resize(height: number): void;
  list(): Promise<CalendarSnapshot>;
  respond(id: string, action: 'snooze' | 'dismiss'): Promise<CalendarSnapshot>;
  onChanged(callback: (snapshot: CalendarSnapshot) => void): void;
  onAppearance(callback: (theme: string) => void): void;
}
const api: RemindersApi = {
  resize: height => { void ipcRenderer.invoke(CALENDAR.height, height).catch(() => {}); },
  list: () => ipcRenderer.invoke(CALENDAR.list),
  respond: (id, action) => ipcRenderer.invoke(action === 'snooze' ? CALENDAR.snooze : CALENDAR.dismiss, id),
  onChanged: callback => { ipcRenderer.on(CALENDAR.changed, (_event, snapshot) => callback(snapshot)); },
  onAppearance: callback => { ipcRenderer.on('calendar:appearance', (_event, theme) => callback(theme)); },
};
contextBridge.exposeInMainWorld('reminders', api);
