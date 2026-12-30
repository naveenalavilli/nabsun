import type { RemindersApi } from '../../preload/reminders';
import type { CalendarSnapshot } from '../../shared/calendar';
declare global { interface Window { reminders: RemindersApi } }
const items = document.querySelector('#items')!;
const error = document.querySelector('#error')!;
let revision = 0;
function render(snapshot: CalendarSnapshot) {
  revision++;
  error.textContent = '';
  const focused = document.activeElement as HTMLButtonElement | null;
  const focusId = focused?.dataset.id, focusAction = focused?.dataset.action;
  const oldButtons = [...items.querySelectorAll<HTMLButtonElement>('button')];
  const oldIndex = oldButtons.indexOf(focused!);
  document.querySelector('#heading')!.textContent = `${snapshot.due.length} calendar reminder${snapshot.due.length === 1 ? '' : 's'}`;
  items.replaceChildren(...snapshot.due.map(entry => {
    const row = document.createElement('article');
    const title = document.createElement('h2'); title.textContent = entry.title;
    const meta = document.createElement('p');
    meta.textContent = `${entry.date} · ${entry.time || '09:00 (date-only)'} · ${snapshot.timeZone}`;
    const actions = document.createElement('div'); actions.className = 'actions';
    for (const action of ['snooze', 'dismiss'] as const) {
      const button = document.createElement('button'); button.type = 'button';
      button.textContent = action === 'snooze' ? 'Snooze 10 min' : 'Dismiss';
      button.dataset.id = entry.id; button.dataset.action = action;
      button.setAttribute('aria-label', `${button.textContent}: ${entry.title}`);
      button.onclick = async () => {
        for (const sibling of actions.querySelectorAll('button')) sibling.disabled = true;
        error.textContent = '';
        const before = revision;
        try { const next = await window.reminders.respond(entry.id, action); if (revision === before) render(next); }
        catch { error.textContent = 'Could not save your response. Please try again.'; for (const sibling of actions.querySelectorAll('button')) sibling.disabled = false; }
      };
      actions.append(button);
    }
    row.append(title, meta, actions); return row;
  }));
  if (focusId) {
    const buttons = [...items.querySelectorAll<HTMLButtonElement>('button')];
    (buttons.find(button => button.dataset.id === focusId && button.dataset.action === focusAction) ?? buttons[Math.min(oldIndex, buttons.length - 1)])?.focus();
  }
}
window.reminders.onChanged(render);
window.reminders.onAppearance(theme => { document.documentElement.dataset.theme = theme; });
const initial = revision;
void window.reminders.list().then(snapshot => { if (revision === initial) render(snapshot); }).catch(() => { error.textContent = 'Could not load calendar reminders.'; });

let measurement = 0;
new ResizeObserver(() => {
  cancelAnimationFrame(measurement);
  measurement = requestAnimationFrame(() => window.reminders.resize(document.querySelector('main')!.scrollHeight + 18));
}).observe(document.querySelector('main')!);
