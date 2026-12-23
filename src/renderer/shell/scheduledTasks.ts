import type { ScheduledTask, ScheduledTaskInput, ScheduledTaskRun } from '../../shared/types';

const runLabels: Record<ScheduledTaskRun['state'], string> = {
  running: 'Running', finished: 'Finished', failed: 'Could not finish',
  interrupted: 'Stopped or interrupted', missed: 'Missed',
};
const cadenceLabels = { once: 'Once', hourly: 'Every hour', daily: 'Every day', weekly: 'Every week', weekdays: 'Weekdays' };
const formatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function inputDate(time: number) {
  const date = new Date(time);
  return new Date(time - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export class ScheduledTasksView {
  private readonly api = window.nabsun.scheduledTasks;
  private readonly editor: HTMLDetailsElement;
  private readonly form: HTMLFormElement;
  private readonly status: HTMLElement;
  private readonly list: HTMLElement;
  private readonly cancel: HTMLButtonElement;
  private editing?: string;
  private revision = 0;
  private busy = false;

  constructor(private readonly root: HTMLElement, private readonly openChat: (id: string) => Promise<boolean>,
    private readonly bell: HTMLButtonElement) {
    this.editor = root.querySelector('#scheduled-task-editor')!;
    this.form = root.querySelector('#scheduled-task-form')!;
    this.status = root.querySelector('#scheduled-tasks-status')!;
    this.list = root.querySelector('#scheduled-tasks-list')!;
    this.cancel = root.querySelector('#scheduled-task-cancel')!;
    this.cancel.addEventListener('click', () => this.reset());
    this.editor.addEventListener('toggle', () => {
      if (this.editor.open && !this.field('firstAt').value) {
        this.field('firstAt').value = inputDate(Date.now() + 5 * 60_000);
      }
    });
    this.form.addEventListener('submit', event => {
      event.preventDefault();
      const name = this.field('name').value.trim();
      const prompt = this.field('prompt').value.trim();
      const firstAt = new Date(this.field('firstAt').value).getTime();
      const url = this.field('url').value.trim();
      if (!name || !prompt || !/^https?:\/\//i.test(url) || !Number.isFinite(firstAt) ||
        firstAt <= Date.now() || firstAt > Date.now() + 366 * 24 * 60 * 60_000) {
        this.status.textContent = 'Enter a name, an HTTP or HTTPS website, a task, and a start time in the next year.';
        return;
      }
      void this.perform(async () => {
        await this.api.save({
          name, prompt, url, firstAt, cadence: this.field('cadence').value as ScheduledTaskInput['cadence'],
          notifyWhen: this.field('notifyWhen').value.trim(),
          desktopNotification: (this.field('desktopNotification') as HTMLInputElement).checked,
        }, this.editing);
        this.reset();
        this.status.textContent = 'Schedule saved.';
      }, 'Could not save the schedule. Check the website and start time, then try again.');
    });
    this.api.onChanged(() => void this.render());
    void this.render();
  }

  async render() {
    const revision = ++this.revision;
    try {
      const tasks = await this.api.list();
      if (revision !== this.revision) return;
      const unread = tasks.reduce((count, task) => count + task.runs.filter(run => run.unread === true).length, 0);
      const badge = this.bell.querySelector<HTMLElement>('#scheduled-task-badge')!;
      badge.hidden = unread === 0;
      badge.textContent = unread > 99 ? '99+' : String(unread);
      this.bell.setAttribute('aria-label', unread
        ? `Scheduled tasks, ${unread} unread ${unread === 1 ? 'result' : 'results'}` : 'Scheduled tasks');
      if (!this.root.closest('.view')?.classList.contains('active')) return;
      const anyRunning = tasks.some(task => task.runs[0]?.state === 'running');
      const expanded = new Set([...this.list.querySelectorAll<HTMLDetailsElement>('details[open]')].map(item => item.dataset.task));
      tasks.sort((a, b) => Number(b.runs.some(run => run.unread)) - Number(a.runs.some(run => run.unread)));
      this.list.replaceChildren(...tasks.map(task => this.card(task, expanded.has(task.id), anyRunning)));
      if (!tasks.length) this.list.textContent = 'No scheduled tasks yet.';
    } catch {
      if (revision === this.revision) this.status.textContent = 'Could not load scheduled tasks.';
    }
  }

  private field(name: keyof ScheduledTaskInput) {
    return this.form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  }

  private reset() {
    this.editing = undefined;
    this.form.reset();
    this.cancel.hidden = true;
    this.editor.querySelector('summary')!.textContent = 'Schedule a task';
    this.editor.open = false;
    this.editor.querySelector('summary')!.focus();
  }

  private card(task: ScheduledTask, expanded: boolean, anyRunning: boolean) {
    const card = document.createElement('article');
    card.className = 'saved-workspace-card';
    const title = document.createElement('h3');
    title.textContent = task.name;
    const timing = document.createElement('p');
    timing.className = 'muted';
    timing.textContent = task.enabled && task.nextAt !== null
      ? `${cadenceLabels[task.cadence]} · Next ${formatter.format(task.nextAt)}`
      : task.nextAt === null ? 'No upcoming run' : 'Paused';
    const last = document.createElement('p');
    last.className = 'muted';
    const lastRun = task.runs[0];
    last.textContent = lastRun
      ? `Last ${lastRun.manual ? 'preview' : 'run'}: ${runLabels[lastRun.state]} · ${formatter.format(lastRun.at)}`
      : 'No runs yet';
    const actions = document.createElement('div');
    actions.className = 'saved-workspace-actions';
    const running = task.runs[0]?.state === 'running';
    const unread = task.runs.filter(run => run.unread === true);
    if (unread.length) actions.append(this.button('Mark as read', () => this.api.markRead(task.id, Math.max(...unread.map(run => run.at)))));
    if (running) actions.append(this.button('Stop run', () => this.api.stop(task.id)));
    if (!running) {
      const preview = this.button('Run now (read-only)', () => this.api.runNow(task.id));
      preview.disabled = anyRunning;
      preview.title = 'Read the website now without changing your schedule or taking actions on the page';
      actions.append(preview);
      actions.append(this.button('Edit', async () => {
        this.editing = task.id;
        this.field('name').value = task.name;
        this.field('url').value = task.url;
        this.field('prompt').value = task.prompt;
        this.field('notifyWhen').value = task.notifyWhen ?? '';
        (this.field('desktopNotification') as HTMLInputElement).checked = task.desktopNotification === true;
        this.field('cadence').value = task.cadence;
        const time = task.nextAt !== null && task.nextAt > Date.now() ? task.nextAt : Date.now() + 5 * 60_000;
        this.field('firstAt').value = inputDate(time);
        this.editor.querySelector('summary')!.textContent = 'Edit schedule';
        this.cancel.hidden = false;
        this.editor.open = true;
        this.field('name').focus();
      }));
    }
    if (task.nextAt !== null) actions.append(this.button(task.enabled ? 'Pause schedule' : 'Resume schedule',
      () => this.api.setEnabled(task.id, !task.enabled)));
    if (!running) actions.append(this.button('Remove', async () => {
      if (!window.confirm(`Remove the schedule for “${task.name}”?`)) return;
      await this.api.remove(task.id);
      if (this.editing === task.id) this.reset();
    }));
    card.append(title, timing, last, actions);
    if (task.runs.length) {
      const history = document.createElement('details');
      history.dataset.task = task.id;
      history.open = expanded || running || unread.length > 0;
      const summary = document.createElement('summary');
      summary.textContent = unread.length ? `Results · ${unread.length} unread` : `Results · ${runLabels[task.runs[0].state]}`;
      const list = document.createElement('ul');
      for (const run of task.runs) {
        const row = document.createElement('li');
        row.textContent = `${formatter.format(run.at)} · ${run.manual ? 'Read-only preview · ' : ''}${runLabels[run.state]}${run.unread ? ' · New' : ''}`;
        if (typeof run.result === 'string' && run.result) {
          const result = document.createElement('p');
          result.className = 'scheduled-task-result';
          result.textContent = run.result;
          row.append(result);
        }
        if (run.chatId) {
          const id = run.chatId;
          row.append(' ', this.button('Open chat', async () => {
            if (!await this.openChat(id)) this.status.textContent = 'Finish your current draft or check whether the run’s chat still exists.';
          }));
        }
        list.append(row);
      }
      history.append(summary, list);
      card.append(history);
    }
    return card;
  }

  private button(label: string, action: () => Promise<void>) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ghost';
    button.textContent = label;
    button.addEventListener('click', () => void this.perform(action, 'Could not complete that action. Try again.'));
    return button;
  }

  private async perform(action: () => Promise<void>, message: string) {
    if (this.busy) return;
    this.busy = true;
    this.status.textContent = '';
    try {
      await action();
    } catch {
      this.status.textContent = message;
    } finally {
      this.busy = false;
    }
  }
}
