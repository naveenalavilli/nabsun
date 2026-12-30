import { calendarDate, type CalendarStore } from '../../calendar';
import type { CalendarInput } from '../../../shared/calendar';
import { assertLive, defineTool, str, type Tool } from './types';
export function calendarTools(calendar: CalendarStore): Tool[] {
  return [
    defineTool({ name: 'calendar_list', source: 'calendar', risk: 'safe', properties: {
      from_date: { type: 'string', description: 'Inclusive YYYY-MM-DD; defaults to today.' },
      to_date: { type: 'string', description: 'Inclusive YYYY-MM-DD.' },
      include_past: { type: 'boolean', description: 'Include past entries when from_date is omitted.' },
      query: { type: 'string', description: 'Match words in the title.' },
      offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 10 },
    }, description: 'Read Nabsun Calendar, starting today by default. Results are paginated: call again with nextOffset until null. Use include_past or date bounds for history. This is not an external calendar.' },
    async input => {
      await calendar.ready;
      const from = input.from_date === undefined ? (input.include_past === true ? undefined : calendar.today()) : str(input.from_date);
      const through = input.to_date === undefined ? undefined : str(input.to_date);
      if (from !== undefined) calendarDate(from, '', false);
      if (through !== undefined) calendarDate(through, '', false);
      if (from && through && through < from) throw Error('End date must be on or after start date.');
      const offset = input.offset === undefined ? 0 : input.offset;
      const limit = input.limit === undefined ? 5 : input.limit;
      if (!Number.isInteger(offset) || Number(offset) < 0 || !Number.isInteger(limit) || Number(limit) < 1 || Number(limit) > 10) throw Error('Choose a valid offset and limit (1–10).');
      const query = input.query === undefined ? '' : str(input.query).toLocaleLowerCase();
      const snapshot = calendar.snapshot();
      const matches = snapshot.entries.filter(entry => (!from || entry.date >= from) && (!through || entry.date <= through) && entry.title.toLocaleLowerCase().includes(query));
      const entries = matches.slice(Number(offset), Number(offset) + Number(limit));
      const response = () => ({ total: matches.length, nextOffset: Number(offset) + entries.length < matches.length ? Number(offset) + entries.length : null,
        timeZone: snapshot.timeZone, from_date: from ?? null, to_date: through ?? null, entries });
      while (entries.length > 1 && JSON.stringify(response()).length > 3500) entries.pop();
      return JSON.stringify(response());
    }),
    defineTool({ name: 'calendar_save', source: 'calendar', risk: 'write',
      description: 'Create or edit an appointment/reminder in Nabsun Calendar. Notifications appear at the top right 15 minutes before a scheduled time while Nabsun is open, or on next launch if overdue. Use browser-local dates/times; date-only entries alert at 09:00. Ask if the intended date/time is unclear. Omit id to create; use an existing id to edit. Confirm success only after this tool succeeds.',
      properties: { id: { type: 'string' }, title: { type: 'string', maxLength: 160 }, date: { type: 'string', description: 'YYYY-MM-DD in browser local time' },
        time: { type: 'string', description: 'HH:mm (24-hour) or empty for date-only at 09:00' }, kind: { type: 'string', enum: ['appointment', 'reminder'] } },
      required: ['title', 'date', 'time', 'kind'] },
    async (input, ctx) => { await calendar.ready; assertLive(ctx, 'saving the calendar entry'); return JSON.stringify({ saved: calendar.save(input as unknown as CalendarInput), timeZone: calendar.snapshot().timeZone }); }),
    defineTool({ name: 'calendar_remove', source: 'calendar', risk: 'write', properties: { id: { type: 'string' } }, required: ['id'],
      description: 'Remove an existing Nabsun Calendar entry by its id, including its reminder.' },
    async (input, ctx) => { await calendar.ready; assertLive(ctx, 'removing the calendar entry'); calendar.remove(str(input.id)); return 'Removed the calendar entry and its reminder.'; }),
  ];
}
