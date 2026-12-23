import { randomUUID } from 'node:crypto';
import type { ScheduledTask, ScheduledTaskInput, ScheduledTaskRun } from '../shared/types';
import { JsonStore } from './store';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const MAX_FIRST_DELAY = 366 * DAY;
const GRACE = 5 * 60_000;
const CADENCES: ReadonlySet<unknown> = new Set(['once', 'hourly', 'daily', 'weekly', 'weekdays']);

export function scheduledResult(text: string, conditional: boolean) {
  const answer = text.trim();
  const marker = conditional ? /(?:^|\n)NABSUN_NOTIFY:[ \t]*(YES|NO|UNKNOWN)$/i.exec(answer) : null;
  return { text: marker ? answer.slice(0, marker.index).trim() : answer, notify: marker?.[1].toUpperCase() !== 'NO' };
}

function website(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    const url = new URL(value.trim());
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** Advance by calendar date to preserve local wall time across DST. */
function nextTime(task: Pick<ScheduledTask, 'cadence' | 'nextAt' | 'firstAt'>, now: number): number | null {
  if (task.cadence === 'once') return null;
  const due = task.nextAt ?? task.firstAt;
  if (task.cadence === 'hourly') return due + (Math.floor(Math.max(0, now - due) / HOUR) + 1) * HOUR;
  const first = new Date(task.firstAt);
  const day = new Date(Math.max(now, task.firstAt));
  day.setHours(12, 0, 0, 0);
  for (;;) {
    const weekday = day.getDay();
    const next = new Date(day);
    next.setHours(first.getHours(), first.getMinutes(), first.getSeconds(), first.getMilliseconds());
    if (+next > now && (task.cadence !== 'weekly' || weekday === first.getDay()) &&
        (task.cadence !== 'weekdays' || (weekday > 0 && weekday < 6))) return +next;
    day.setDate(day.getDate() + 1);
  }
}

function validate(input: unknown, now: number): ScheduledTaskInput {
  const data = input as Partial<ScheduledTaskInput> | null;
  const name = typeof data?.name === 'string' ? data.name.trim() : '';
  const prompt = typeof data?.prompt === 'string' ? data.prompt.trim() : '';
  const url = website(data?.url);
  if (!name || name.length > 80 || !prompt || prompt.length > 4000) throw Error('Enter a name and task.');
  if (!url) throw Error('Enter a website address.');
  const cadence = data?.cadence;
  if (!cadence || !CADENCES.has(cadence)) throw Error('Choose how often to run.');
  const firstAt = data?.firstAt;
  if (typeof firstAt !== 'number' || !Number.isFinite(firstAt) || firstAt <= now || firstAt > now + MAX_FIRST_DELAY) {
    throw Error('Choose a start time in the next year.');
  }
  const notifyWhen = typeof data?.notifyWhen === 'string' ? data.notifyWhen.trim() : '';
  if (notifyWhen.length > 500) throw Error('Keep the notification condition under 500 characters.');
  return { name, prompt, url, cadence, firstAt, notifyWhen, desktopNotification: data?.desktopNotification === true };
}

export class ScheduledTasks {
  private readonly store = new JsonStore<{ tasks: ScheduledTask[] }>('scheduled-tasks.json', { tasks: [] });
  private ticker?: ReturnType<typeof setInterval>;
  private active?: { id: string; controller: AbortController };
  private pendingResult?: { id: string; patch: Partial<ScheduledTaskRun> };
  private recentRun?: { since: number; endedAt: number };

  constructor(private readonly deps: {
    run(task: ScheduledTask, signal: AbortSignal, linkChat: (id: string) => void, preview: boolean): Promise<boolean | { text: string; notify: boolean }>;
    canRun(): boolean;
    changed(): void;
    notify?(result: 'finished' | 'failed'): void;
    now?: () => number;
  }) {}

  private now() { return this.deps.now?.() ?? Date.now(); }

  list(): ScheduledTask[] {
    const { tasks } = this.store.get();
    return Array.isArray(tasks) ? tasks.filter(task => task && typeof task.id === 'string' &&
      typeof task.name === 'string' && website(task.url) !== null && typeof task.prompt === 'string' &&
      CADENCES.has(task.cadence) && Number.isFinite(task.firstAt) &&
      typeof task.enabled === 'boolean' && (task.nextAt === null || Number.isFinite(task.nextAt)) &&
      Array.isArray(task.runs) && task.runs.every(run => run && Number.isFinite(run.at) &&
        ['running', 'finished', 'failed', 'interrupted', 'missed'].includes(run.state))) : [];
  }

  start() {
    if (this.ticker) return;
    const now = this.now();
    const tasks = this.list().map(task => {
      const runs = task.runs.map(run => run.state === 'running' ? { ...run, state: 'interrupted' as const } : run);
      if (!task.enabled || task.nextAt === null || now - task.nextAt < GRACE) return { ...task, runs };
      const nextAt = nextTime(task, now);
      const missed: ScheduledTaskRun = { at: task.nextAt, state: 'missed' };
      return { ...task, nextAt, enabled: nextAt !== null, runs: [missed, ...runs].slice(0, 10) };
    });
    if (JSON.stringify(tasks) !== JSON.stringify(this.list())) this.commit(tasks);
    this.ticker = setInterval(() => {
      void this.tick().catch(error => console.error('[scheduled tasks] Could not update schedule:', error));
    }, 5_000);
    this.ticker.unref();
  }

  close() {
    clearInterval(this.ticker);
    this.ticker = undefined;
    this.recentRun = undefined;
    this.active?.controller.abort();
  }

  save(input: unknown, id?: unknown) {
    const value = validate(input, this.now());
    const tasks = this.list();
    const nextAt = value.cadence === 'weekdays'
      ? nextTime({ ...value, nextAt: null }, value.firstAt - 1)
      : value.firstAt;
    if (id === undefined) {
      if (tasks.length >= 50) throw Error('Remove a scheduled task before adding another.');
      this.commit([{ ...value, id: randomUUID(), enabled: true, nextAt, runs: [] }, ...tasks]);
      return;
    }
    const prior = this.find(id);
    if (this.active?.id === id || this.pendingResult?.id === id) throw Error('Wait for the current run to finish before editing this task.');
    this.replace({ ...prior, ...value, enabled: true, nextAt });
  }

  setEnabled(id: unknown, enabled: unknown) {
    if (typeof enabled !== 'boolean') throw Error('Invalid schedule status.');
    const task = this.find(id);
    if (!enabled) this.replace({ ...task, enabled: false });
    else if (!task.enabled) {
      const now = this.now();
      const nextAt = task.nextAt !== null && task.nextAt > now ? task.nextAt : nextTime(task, now);
      if (nextAt === null) throw Error('Choose a new start time for this one-time task.');
      this.replace({ ...task, enabled, nextAt });
    }
  }

  remove(id: unknown) {
    const task = this.find(id);
    if (this.active?.id === id || this.pendingResult?.id === id) throw Error('Wait for the current run to finish before removing this task.');
    this.commit(this.list().filter(item => item.id !== task.id));
  }

  stop(id: unknown) {
    const active = this.active;
    if (active && active.id === id) active.controller.abort();
  }

  markRead(id: unknown, through: unknown) {
    if (typeof through !== 'number' || !Number.isFinite(through)) throw Error('Invalid read timestamp.');
    const task = this.find(id);
    if (!task.runs.some(run => run.unread && run.at <= through)) return;
    this.replace({ ...task, runs: task.runs.map(run => run.unread && run.at <= through ? { ...run, unread: false } : run) });
  }

  async tick() {
    if (this.active) return;
    this.flushResult();
    const now = this.now();
    const due = this.list().filter(task => task.enabled && task.nextAt !== null && task.nextAt <= now && task.runs[0]?.state !== 'running')
      .sort((a, b) => a.nextAt! - b.nextAt!);
    // Carry the grace window across consecutive runs so tasks delayed by
    // the scheduler can still run, without reviving occurrences missed earlier.
    const prior = this.recentRun;
    const availableSince = prior && now - prior.endedAt < GRACE ? prior.since : now;
    if (!due.length) {
      this.recentRun = undefined;
      return;
    }
    const missed = new Map<string, ScheduledTask>();
    const available = this.deps.canRun();
    const ready = due.find(task => {
      if (available && availableSince - task.nextAt! < GRACE) return true;
      const nextAt = nextTime(task, now);
      const run: ScheduledTaskRun = { at: task.nextAt!, state: 'missed' };
      missed.set(task.id, { ...task, enabled: nextAt !== null, nextAt, runs: [run, ...task.runs].slice(0, 10) });
      return false;
    });
    if (missed.size) this.commit(this.list().map(task => missed.get(task.id) ?? task));
    if (!ready) return;

    const nextAt = nextTime(ready, now);
    await this.claimAndRun(ready, { at: ready.nextAt!, state: 'running' }, availableSince, {
      nextAt, enabled: nextAt !== null,
    });
  }

  runNow(id: unknown): Promise<void> {
    if (this.active) throw Error('Wait for the current scheduled task to finish.');
    this.flushResult();
    if (!this.deps.canRun()) throw Error('Finish setting up Nabsun before testing a schedule.');
    const task = this.find(id);
    const now = this.now();
    return this.claimAndRun(task, { at: now, state: 'running', manual: true }, now);
  }

  private claimAndRun(task: ScheduledTask, run: ScheduledTaskRun, availableSince: number,
    schedule?: Pick<ScheduledTask, 'enabled' | 'nextAt'>): Promise<void> {
    // Claim the run on disk before opening a tab or contacting the assistant.
    this.replace({ ...task, ...schedule, runs: [run, ...task.runs].slice(0, 10) });
    return this.execute(task, availableSince, run.manual === true);
  }

  private async execute(ready: ScheduledTask, availableSince: number, preview: boolean) {
    const controller = new AbortController();
    this.active = { id: ready.id, controller };
    let outcome: boolean | { text: string; notify: boolean } = false;
    try {
      outcome = await this.deps.run(ready, controller.signal, chatId => this.updateRun(ready.id, { chatId }), preview);
    } catch (error) {
      if (!controller.signal.aborted) console.error('[scheduled tasks] Run failed:', error);
    } finally {
      this.active = undefined;
      this.recentRun = { since: availableSince, endedAt: this.now() };
      const state = controller.signal.aborted ? 'interrupted' : outcome ? 'finished' : 'failed';
      this.pendingResult = { id: ready.id, patch: {
        state,
        unread: state === 'failed' || (state === 'finished' && (preview || typeof outcome === 'boolean' || outcome.notify)),
        ...(state === 'finished' && typeof outcome !== 'boolean' && { result: outcome.text.slice(0, 2_000) }),
      } };
      this.flushResult();
    }
  }

  private updateRun(id: string, patch: Partial<ScheduledTaskRun>) {
    const task = this.find(id);
    const [current, ...older] = task.runs;
    this.replace({ ...task, runs: [{ ...current, ...patch }, ...older] });
  }

  private flushResult() {
    if (!this.pendingResult) return;
    const { id, patch } = this.pendingResult;
    this.updateRun(id, patch);
    this.pendingResult = undefined;
    const task = this.find(id);
    if (task.desktopNotification && !task.runs[0]?.manual && patch.unread &&
        (patch.state === 'finished' || patch.state === 'failed')) {
      this.deps.notify?.(patch.state);
    }
  }

  private find(id: unknown): ScheduledTask {
    const task = this.list().find(item => item.id === id);
    if (!task) throw Error('The scheduled task was removed.');
    return task;
  }

  private replace(task: ScheduledTask) {
    this.commit(this.list().map(item => item.id === task.id ? task : item));
  }

  private commit(tasks: ScheduledTask[]) {
    this.store.commit({ tasks });
    this.deps.changed();
  }
}
