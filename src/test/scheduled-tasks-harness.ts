import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { ScheduledTasks, scheduledResult } from '../main/scheduledTasks';
import type { ScheduledTaskInput } from '../shared/types';

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nabsun-schedules-test-'));
app.setPath('userData', profile);

async function main() {
  await app.whenReady();
  let now = new Date(2026, 11, 18, 9).getTime();
  let calls = 0;
  let updates = 0;
  const input = (name: string, cadence: ScheduledTaskInput['cadence'] = 'once', offset = 1_000): ScheduledTaskInput => ({
    name, cadence, firstAt: now + offset, url: 'https://example.com/', prompt: 'Check the price.',
  });
  const deps = { now: () => now, canRun: () => true, changed: () => { updates++; } };
  let finish: (() => void) | undefined;
  const scheduler = new ScheduledTasks({
    ...deps,
    run: async (task, signal, link) => {
      calls++;
      link('chat-' + task.name);
      return new Promise<boolean>(resolve => {
        finish = () => resolve(true);
        signal.addEventListener('abort', () => resolve(false), { once: true });
      });
    },
  });
  scheduler.save(input('First'));
  scheduler.save(input('Second', 'hourly', 2_000));
  const [second, first] = scheduler.list();
  now += 2_000;
  const running = scheduler.tick();
  await Promise.all(Array.from({ length: 40 }, () => scheduler.tick()));
  scheduler.setEnabled(second.id, false);
  assert.throws(() => scheduler.remove(first.id), /current run/);
  scheduler.stop(first.id);
  await running;
  assert.equal(scheduler.list().find(task => task.id === first.id)?.runs[0].state, 'interrupted');
  assert.equal(calls, 1);
  scheduler.setEnabled(second.id, true);
  assert.equal(scheduler.list()[0].nextAt, now + 60 * 60_000);
  scheduler.remove(first.id);
  scheduler.remove(second.id);
  console.log('PASS 40 overlapping ticks launch once, Stop settles the active run, and a paused hourly job resumes at the next occurrence');

  const tempFile = path.join(profile, 'scheduled-tasks.json.tmp');
  scheduler.save(input('Durable'));
  const durable = scheduler.list()[0];
  now += 1_000;
  fs.mkdirSync(tempFile);
  try {
    await assert.rejects(scheduler.tick());
    assert.equal(calls, 1, 'run must be claimed before execution');
  } finally {
    fs.rmdirSync(tempFile);
  }
  const settling = scheduler.tick();
  fs.mkdirSync(tempFile);
  try {
    finish!();
    await assert.rejects(settling);
    assert.throws(() => scheduler.remove(durable.id), /current run/);
    await assert.rejects(scheduler.tick());
    assert.equal(calls, 2, 'retry must not launch the same task');
  } finally {
    fs.rmdirSync(tempFile);
  }
  await scheduler.tick();
  assert.equal(scheduler.list()[0].runs[0].state, 'finished');
  assert.equal(calls, 2);
  scheduler.remove(durable.id);
  console.log('PASS failed claim prevents execution, failed result retries without replaying the task');

  scheduler.save(input('Interrupted at shutdown', 'daily'));
  now += 1_000;
  const oldRun = scheduler.tick();
  const restarted = new ScheduledTasks({ ...deps, run: async () => { throw Error('Unexpected replay'); } });
  restarted.start();
  restarted.close();
  assert.equal(restarted.list()[0].runs[0].state, 'interrupted');
  assert.ok(restarted.list()[0].nextAt! > now);
  scheduler.close();
  await oldRun;
  scheduler.remove(scheduler.list()[0].id);
  console.log('PASS restart marks an in-flight run interrupted and retains the next daily occurrence');

  const started: string[] = [];
  const queued = new ScheduledTasks({
    ...deps,
    run: async task => {
      started.push(task.name);
      now += 5 * 60_000 + 15_000;
      return true;
    },
  });
  queued.save(input('During the second run', 'once', 6 * 60_000));
  queued.save(input('Second simultaneous task'));
  queued.save(input('First simultaneous task'));
  now += 1_000;
  queued.start();
  await queued.tick();
  await queued.tick();
  await queued.tick();
  queued.close();
  assert.deepEqual(started, ['First simultaneous task', 'Second simultaneous task', 'During the second run']);
  assert.ok(queued.list().every(task => task.runs[0]?.state === 'finished'));
  for (const task of queued.list()) queued.remove(task.id);
  console.log('PASS recently due tasks survive restart and wait through consecutive long runs without being marked missed');

  let rain = false;
  assert.deepEqual(scheduledResult('Forecast unavailable.\nNABSUN_NOTIFY: UNKNOWN', true),
    { text: 'Forecast unavailable.', notify: true });
  assert.equal(scheduledResult('No classification was returned.', true).notify, true);
  const alerts = new ScheduledTasks({ ...deps, run: async () => scheduledResult(
    rain ? 'Rain likely after noon.\nNABSUN_NOTIFY: YES' : 'No rain expected today.\nNABSUN_NOTIFY: NO', true,
  ) });
  alerts.save({ ...input('Weather', 'hourly'), notifyWhen: 'Rain is expected today' });
  now += 1_000;
  await alerts.tick();
  const quiet = alerts.list()[0];
  assert.equal(quiet.runs[0].result, 'No rain expected today.');
  assert.equal(quiet.runs[0].unread, false);
  rain = true;
  now = quiet.nextAt!;
  await alerts.tick();
  const notified = alerts.list()[0];
  assert.equal(notified.runs[0].unread, true);
  alerts.markRead(notified.id, quiet.runs[0].at);
  assert.equal(alerts.list()[0].runs[0].unread, true);
  alerts.markRead(notified.id, notified.runs[0].at);
  assert.equal(new ScheduledTasks({ ...deps, run: async () => false }).list()[0].runs[0].unread, false);
  alerts.remove(notified.id);
  console.log('PASS quiet results stay in history, alerts persist and reading an older result leaves newer alerts unread');

  let releasePreview!: () => void;
  const preview = new ScheduledTasks({
    ...deps,
    run: async (_task, _signal, _linkChat, readOnly) => {
      assert.equal(readOnly, true);
      await new Promise<void>(resolve => { releasePreview = resolve; });
      return { text: 'Preview result', notify: false };
    },
  });
  preview.save(input('Preview', 'hourly'));
  const planned = preview.list()[0];
  const previewPromise = preview.runNow(planned.id);
  assert.equal(preview.list()[0].runs[0].manual, true);
  assert.throws(() => preview.runNow(planned.id), /Wait for the current/);
  releasePreview();
  await previewPromise;
  const checked = preview.list()[0];
  assert.equal(checked.nextAt, planned.nextAt);
  assert.equal(checked.enabled, planned.enabled);
  assert.equal(checked.runs[0].unread, true);
  assert.equal(checked.runs[0].result, 'Preview result');
  preview.remove(planned.id);
  console.log('PASS an immediate read-only preview preserves the schedule and prevents overlapping runs');

  now = +new Date(2026, 11, 18, 8);
  const desktopAlerts: string[] = [];
  const calendar = new ScheduledTasks({
    ...deps,
    run: async task => ({ text: task.name, notify: task.cadence === 'weekly' }),
    notify: state => { desktopAlerts.push(state); },
  });
  calendar.save({ ...input('Weekly', 'weekly'), firstAt: +new Date(2026, 11, 18, 9), desktopNotification: true });
  calendar.save({ ...input('Weekday', 'weekdays'), firstAt: +new Date(2026, 11, 19, 9), desktopNotification: true });
  const [weekday, weekly] = calendar.list();
  assert.equal(weekday.nextAt, +new Date(2026, 11, 21, 9));
  now = weekly.nextAt!;
  await calendar.tick();
  assert.equal(calendar.list().find(task => task.id === weekly.id)?.nextAt, +new Date(2026, 11, 25, 9));
  now = weekday.nextAt!;
  await calendar.tick();
  assert.equal(calendar.list().find(task => task.id === weekday.id)?.nextAt, +new Date(2026, 11, 22, 9));
  await calendar.runNow(weekly.id);
  assert.deepEqual(desktopAlerts, ['finished'], 'quiet results and previews never send desktop alerts');
  calendar.remove(weekday.id);
  calendar.remove(weekly.id);
  console.log('PASS weekly and weekday schedules preserve local time and only alert for opted-in scheduled results');

  const originalTimezone = process.env.TZ;
  process.env.TZ = 'America/Chicago';
  try {
    const hour = 60 * 60_000;
    for (const season of [
      { friday: new Date(2026, 2, 6, 9), monday: new Date(2026, 2, 9, 9), nextFriday: new Date(2026, 2, 13, 9), shift: -1 },
      { friday: new Date(2026, 9, 30, 9), monday: new Date(2026, 10, 2, 9), nextFriday: new Date(2026, 10, 6, 9), shift: 1 },
    ]) {
      now = +season.friday - hour;
      const clock = new ScheduledTasks({ ...deps, run: async () => ({ text: 'Done', notify: false }) });
      clock.save({ ...input('Weekly across DST', 'weekly'), firstAt: +season.friday });
      clock.save({ ...input('Weekdays across DST', 'weekdays'), firstAt: +season.friday });
      now = +season.friday;
      await clock.tick();
      await clock.tick();
      const [weekdays, everyWeek] = clock.list();
      assert.equal(weekdays.nextAt, +season.monday);
      assert.equal(everyWeek.nextAt, +season.nextFriday);
      assert.equal(+season.monday - +season.friday, (72 + season.shift) * hour);
      assert.equal(+season.nextFriday - +season.friday, (168 + season.shift) * hour);
      clock.remove(weekdays.id);
      clock.remove(everyWeek.id);
    }
  } finally {
    if (originalTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimezone;
  }
  console.log('PASS weekly and weekday tasks retain their 9:00 start across both daylight-saving transitions');

  const batch = new ScheduledTasks({ ...deps, run: async () => { throw Error('Unexpected replay'); } });
  for (let index = 0; index < 50; index++) batch.save(input(`Missed ${index}`, 'daily'));
  assert.throws(() => batch.save(input('Too many')), /Remove a scheduled task/);
  now += 20 * 60_000;
  const beforeBatch = updates;
  const begin = performance.now();
  await batch.tick();
  const duration = performance.now() - begin;
  assert.equal(updates - beforeBatch, 1);
  assert.ok(batch.list().every(task => task.runs[0]?.state === 'missed' && task.nextAt! > now));
  const idleStart = performance.now();
  for (let index = 0; index < 100; index++) await batch.tick();
  console.log(`PASS 50 missed schedules write once in ${duration.toFixed(2)} ms; 100 idle checks take ${(performance.now() - idleStart).toFixed(2)} ms`);
}

void main().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
