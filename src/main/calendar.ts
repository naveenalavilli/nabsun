import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { JsonStore } from './store';
import type { CalendarEntry, CalendarInput, CalendarSnapshot } from '../shared/calendar';

interface CalendarFile { entries: CalendarEntry[]; migrated: boolean }

/** Dates are browser-local wall time. Date-only plans alert at 09:00. */
export function calendarDate(date: string, time: string): number {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      typeof time !== 'string' || (time !== '' && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))) {
    throw Error('Choose a valid date and time.');
  }
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = (time || '09:00').split(':').map(Number);
  const value = new Date(year, month - 1, day, hour, minute);
  if (year < 1970 || year > 9999 || value.getFullYear() !== year || value.getMonth() !== month - 1 ||
      value.getDate() !== day || value.getHours() !== hour || value.getMinutes() !== minute) {
    throw Error('That date or local time does not exist. Choose another time.');
  }
  return +value;
}
function validate(input: CalendarInput): CalendarInput {
  if (!input || typeof input.title !== 'string' || !input.title.trim() || input.title.length > 160 ||
      !['appointment', 'reminder'].includes(input.kind) ||
      (input.id !== undefined && (typeof input.id !== 'string' || !input.id || input.id.length > 128))) {
    throw Error('Choose a title (up to 160 characters) and an appointment or reminder.');
  }
  calendarDate(input.date, input.time);
  return { title: input.title.trim(), date: input.date, time: input.time, kind: input.kind, ...(input.id ? { id: input.id } : {}) };
}

/** Shared by Calendar, assistant tools, and browser reminders. Writes commit before notification. */
export class CalendarStore extends EventEmitter {
  private readonly store = new JsonStore<CalendarFile>('calendar.json', { entries: [], migrated: false });
  private timer?: ReturnType<typeof setInterval>;
  private lastSnapshot = '';
  ready: Promise<void> = Promise.resolve();
  constructor(private readonly now = Date.now) { super(); }

  get migrated() { return this.store.get().migrated; }
  importLegacy(raw: string | null) {
    if (this.migrated) return;
    const legacy: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(legacy) || legacy.length > 1000) throw Error('Could not migrate the existing calendar.');
    const entries = new Map(this.store.get().entries.map(entry => [entry.id, entry]));
    for (const candidate of legacy) {
      const input = validate(candidate);
      if (!input.id) throw Error('Existing calendar entry has no identifier.');
      if (!entries.has(input.id)) entries.set(input.id, { ...input, id: input.id, dismissed: false });
    }
    this.store.commit({ entries: [...entries.values()], migrated: true });
    this.tick();
  }
  snapshot(): CalendarSnapshot {
    const entries = structuredClone(this.store.get().entries);
    return {
      entries: entries.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time) || a.id.localeCompare(b.id)),
      due: entries.filter(entry => !entry.dismissed && (entry.snoozedUntil ?? calendarDate(entry.date, entry.time)) <= this.now()),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
  }
  save(input: CalendarInput): CalendarEntry {
    const clean = validate(input);
    const entries = this.store.get().entries;
    const previous = clean.id ? entries.find(entry => entry.id === clean.id) : undefined;
    if (clean.id && !previous) throw Error('This calendar entry no longer exists. Reload Calendar.');
    if (!previous && entries.length >= 1000) throw Error('Calendar is full. Remove an old entry first.');
    const sameDate = previous?.date === clean.date && previous?.time === clean.time;
    const entry: CalendarEntry = { ...clean, id: previous?.id ?? randomUUID(),
      dismissed: sameDate ? previous!.dismissed : false,
      ...(sameDate && previous?.snoozedUntil !== undefined ? { snoozedUntil: previous.snoozedUntil } : {}),
    };
    this.commit(previous ? entries.map(item => item.id === entry.id ? entry : item) : [...entries, entry]);
    return structuredClone(entry);
  }
  remove(id: string) { this.find(id); this.commit(this.store.get().entries.filter(entry => entry.id !== id)); }
  snooze(id: string) { this.respond(id, { dismissed: false, snoozedUntil: this.now() + 10 * 60_000 }); }
  dismiss(id: string) { this.respond(id, { dismissed: true, snoozedUntil: undefined }); }
  private find(id: string) {
    const entry = this.store.get().entries.find(item => item.id === id);
    if (!entry) throw Error('This calendar entry no longer exists.');
    return entry;
  }
  private respond(id: string, response: Pick<CalendarEntry, 'dismissed' | 'snoozedUntil'>) {
    this.find(id);
    this.commit(this.store.get().entries.map(entry => entry.id === id ? { ...entry, ...response } : entry));
  }
  private commit(entries: CalendarEntry[]) { this.store.commit({ ...this.store.get(), entries }); this.tick(); }
  tick() {
    const snapshot = this.snapshot();
    const serialized = JSON.stringify(snapshot);
    if (serialized === this.lastSnapshot) return;
    this.lastSnapshot = serialized;
    this.emit('changed', snapshot);
  }
  start() { if (!this.timer) { this.tick(); this.timer = setInterval(() => this.tick(), 15_000); this.timer.unref(); } }
  close() { clearInterval(this.timer); this.timer = undefined; }
}
