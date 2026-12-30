export interface CalendarInput {
  id?: string;
  title: string;
  date: string;
  time: string;
  kind: 'appointment' | 'reminder';
}
export interface CalendarEntry extends CalendarInput {
  id: string;
  dismissed: boolean;
  timingIssue?: string;
  snoozedUntil?: number;
}
export interface CalendarSnapshot {
  entries: CalendarEntry[];
  due: CalendarEntry[];
  timeZone: string;
  warnings?: string[];
  recoveryNotice?: boolean;
}
export interface CalendarApi {
  list(): Promise<CalendarSnapshot>;
  save(input: CalendarInput): Promise<CalendarSnapshot>;
  remove(id: string): Promise<CalendarSnapshot>;
  snooze(id: string): Promise<CalendarSnapshot>;
  dismissRecoveryNotice(): Promise<CalendarSnapshot>;
  dismiss(id: string): Promise<CalendarSnapshot>;
  onChanged(callback: (snapshot: CalendarSnapshot) => void): () => void;
}
export const CALENDAR = {
  dismissRecoveryNotice: 'calendar:dismiss-recovery-notice',
  height: 'calendar:height', list: 'calendar:list', save: 'calendar:save', remove: 'calendar:remove',
  snooze: 'calendar:snooze', dismiss: 'calendar:dismiss', changed: 'calendar:changed',
} as const;
