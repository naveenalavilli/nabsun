import type { CalendarStore } from '../../calendar';
import type { CalendarInput } from '../../../shared/calendar';
import { assertLive, defineTool, str, type Tool } from './types';
export function calendarTools(calendar: CalendarStore): Tool[] {
  return [
    defineTool({ name: 'calendar_list', source: 'calendar', risk: 'safe', properties: {},
      description: 'Read appointments and reminders in Nabsun’s built-in local Calendar, including IDs and browser time zone. This is not Google, Outlook, or Apple Calendar.' },
    async () => { await calendar.ready; return JSON.stringify(calendar.snapshot()); }),
    defineTool({ name: 'calendar_save', source: 'calendar', risk: 'write',
      description: 'Create or edit an appointment/reminder in Nabsun Calendar. Notifications appear at the top right while Nabsun is open, or on next launch if overdue. Use browser-local dates/times; date-only entries alert at 09:00. Ask if the intended date/time is unclear. Omit id to create; use an existing id to edit. Confirm success only after this tool succeeds.',
      properties: { id: { type: 'string' }, title: { type: 'string', maxLength: 160 }, date: { type: 'string', description: 'YYYY-MM-DD in browser local time' },
        time: { type: 'string', description: 'HH:mm (24-hour) or empty for date-only at 09:00' }, kind: { type: 'string', enum: ['appointment', 'reminder'] } },
      required: ['title', 'date', 'time', 'kind'] },
    async (input, ctx) => { await calendar.ready; assertLive(ctx, 'saving the calendar entry'); return JSON.stringify({ saved: calendar.save(input as unknown as CalendarInput), timeZone: calendar.snapshot().timeZone }); }),
    defineTool({ name: 'calendar_remove', source: 'calendar', risk: 'write', properties: { id: { type: 'string' } }, required: ['id'],
      description: 'Remove an existing Nabsun Calendar entry by its id, including its reminder.' },
    async (input, ctx) => { await calendar.ready; assertLive(ctx, 'removing the calendar entry'); calendar.remove(str(input.id)); return 'Removed the calendar entry and its reminder.'; }),
  ];
}
