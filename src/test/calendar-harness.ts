import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, protocol, session, WebContentsView } from 'electron';
import { CalendarStore, calendarDate } from '../main/calendar';
import { registerCalendarIpc, migrateCalendar, isCalendarPage } from '../main/calendarIpc';
import { calendarTools } from '../main/ai/tools/calendar';
import { shapeRequest, Agent } from '../main/ai/agent';
import { ApprovalManager } from '../main/ai/approvals';
import { QuestionManager } from '../main/ai/questions';
import { SessionStore } from '../main/ai/sessions';
import { SettingsStore } from '../main/store';
import { HistoryStore } from '../main/history';
import { AppWindow } from '../main/appWindow';
import { registerInternalProtocol } from '../main/internalPages';
import type { Provider, StreamEvent, StreamRequest } from '../main/ai/provider';
import type { ToolContext } from '../main/ai/tools/types';

process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';
protocol.registerSchemesAsPrivileged([{ scheme: 'nabsun', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nabsun-calendar-'));
app.setPath('userData', tmp);
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 15_000;
  while (!await predicate()) { if (Date.now() > deadline) throw Error('Calendar test timed out'); await delay(25); }
}
class CalendarProvider implements Provider {
  readonly id = 'anthropic'; readonly label = 'Calendar fixture'; readonly contextTokens = 8192;
  private called = false;
  async listModels() { return ['fixture']; }
  supportsVision() { return false; }
  async *stream(request: StreamRequest): AsyncGenerator<StreamEvent> {
    assert(request.tools.some(tool => tool.name === 'calendar_save'), 'small local models must receive calendar tools');
    if (!this.called) {
      this.called = true;
      yield { type: 'tool_use', id: 'calendar-call', name: 'calendar_save', input: { title: 'Register for Get Fit Texas', date: '2027-01-11', time: '09:00', kind: 'reminder' } };
      yield { type: 'stop', reason: 'tool_use' };
    } else { yield { type: 'text', delta: 'Calendar tool finished.' }; yield { type: 'stop', reason: 'end_turn' }; }
  }
}
async function main() {
  await app.whenReady();
  let now = calendarDate('2027-01-11', '08:45') - 1;
  let calendar = new CalendarStore(() => now);
  assert.throws(() => calendar.importLegacy('{invalid'));
  assert.equal(calendar.migrated, false, 'failed migration keeps legacy data eligible for retry');
  calendar.importLegacy(JSON.stringify([null, {id:'old-bad',title:'Bad',date:'bad',time:'',kind:'reminder'},
    {id:'old-good',title:'Migrated good',date:'2027-01-10',time:'',kind:'reminder'}]));
  assert.equal(calendar.snapshot().entries.length,1);
  assert.equal(calendar.snapshot().entries[0].id,'old-good');
  assert.equal(calendar.snapshot().warnings?.length,1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(tmp,'calendar.json'),'utf8')).rejectedEntries.length,2);
  calendar.remove('old-good');
  assert.equal(calendar.snapshot().entries.length, 0);
  assert.equal(calendar.snapshot().recoveryNotice, true, 'recovery notice can be cleared even with an empty calendar');
  const recoveryRename = fs.renameSync;
  fs.renameSync = () => { throw Error('Recovery acknowledgement disk failure'); };
  try { assert.throws(() => calendar.dismissRecoveryNotice(), /disk failure/); }
  finally { fs.renameSync = recoveryRename; }
  assert.equal(calendar.snapshot().recoveryNotice, true, 'failed acknowledgement must leave the notice visible');
  calendar.dismissRecoveryNotice();
  calendar = new CalendarStore(() => now);
  assert.equal(calendar.snapshot().recoveryNotice, false, 'dismissed recovery notice stays dismissed after restart');
  const recoveryFile = path.join(tmp,'calendar.json');
  const recoveryData = JSON.parse(fs.readFileSync(recoveryFile,'utf8'));
  assert.equal(recoveryData.rejectedEntries.length, 2, 'dismissing a notice does not discard preserved data');
  recoveryData.entries.push({id:'new-broken', title:'Another malformed entry'});
  fs.writeFileSync(recoveryFile, JSON.stringify(recoveryData));
  calendar = new CalendarStore(() => now);
  assert.equal(calendar.snapshot().recoveryNotice, true, 'newly malformed data produces a fresh notice');
  calendar.dismissRecoveryNotice();
  assert.equal(JSON.parse(fs.readFileSync(recoveryFile,'utf8')).rejectedEntries.length, 3);

  const dateOnly = calendar.save({ title: 'Date only', date: '2027-01-11', time: '', kind: 'reminder' });
  const timed = calendar.save({ title: '<img src=x onerror=alert(1)>', date: '2027-01-11', time: '09:00', kind: 'appointment' });
  assert.equal(calendar.snapshot().due.length, 0);
  now += 1; calendar.tick();
  assert.deepEqual(calendar.snapshot().due.map(entry => entry.id), [timed.id], 'timed meetings alert exactly 15 minutes early');
  now = calendarDate('2027-01-11', '09:00'); calendar.tick();
  let repeatedAlerts = 0;
  calendar.on('changed', () => repeatedAlerts++);
  calendar.tick(); calendar.tick();
  assert.equal(repeatedAlerts, 0, 'repeated scheduler ticks do not duplicate visible alerts');
  assert.equal(calendar.snapshot().due.length, 2, 'date-only entries still alert at 09:00 alongside undismissed timed entries');
  calendar.snooze(timed.id); calendar.dismiss(dateOnly.id);
  calendar.close(); calendar = new CalendarStore(() => now);
  assert.equal(calendar.snapshot().due.length, 0, 'responses survive restart');
  now += 9 * 60_000; assert.equal(calendar.snapshot().due.length, 0);
  now += 60_000; assert.deepEqual(calendar.snapshot().due.map(entry => entry.id), [timed.id]);
  calendar.dismiss(timed.id); calendar.save({ ...timed, title: 'Renamed' });
  assert.equal(calendar.snapshot().due.length, 0, 'renaming does not rearm a dismissed entry');
  calendar.save({ ...timed, date: '2027-01-12' });
  now = calendarDate('2027-01-13', '10:00');
  assert.equal(calendar.snapshot().due.length, 1, 'missed reminders appear on next launch');
  calendar.remove(timed.id);
  const savedNow = now;
  const midnight = calendar.save({title:'After midnight', date:'2027-01-14',time:'00:05',kind:'appointment'});
  now = calendarDate('2027-01-13','23:50') - 1;
  assert(!calendar.snapshot().due.some(entry=>entry.id===midnight.id));
  now++;
  assert(calendar.snapshot().due.some(entry=>entry.id===midnight.id), 'advance alerts can fall on the previous day');
  calendar.remove(midnight.id); now = savedNow;
  calendar.importLegacy(JSON.stringify([timed]));
  assert(!calendar.snapshot().entries.some(entry => entry.id === timed.id), 'migration cannot resurrect deleted entries');
  for (const date of ['2027-02-29', '2027-13-01', '2027-01-32']) assert.throws(() => calendar.save({ ...dateOnly, date }));
  assert.throws(() => calendar.save({ ...dateOnly, time: '25:00' }));
  assert.throws(() => calendar.save({ ...dateOnly, title: ' ' }));
  const oldZone = process.env.TZ;
  try {
    process.env.TZ = 'America/Phoenix';
    const shifted = calendar.save({title:'Timezone change', date:'2027-03-14', time:'02:30',kind:'reminder'});
    const healthy = calendar.save({title:'Other due reminder',date:'2027-01-12',time:'',kind:'reminder'});
    process.env.TZ = 'America/Chicago';
    assert(calendar.snapshot().due.some(entry=>entry.id===healthy.id), 'invalid local time must not stop healthy reminders');
    assert(calendar.snapshot().entries.find(entry=>entry.id===shifted.id)?.timingIssue);
    assert(calendar.snapshot().warnings?.some(warning=>warning.includes('Timezone change')&&warning.includes('2027-03-14')));
    assert.doesNotThrow(()=>calendar.tick());
    assert(!calendar.snapshot().due.some(entry=>entry.id===shifted.id));
    const beforeDismiss = now;
    now = calendarDate('2027-04-01','12:00');
    calendar.dismiss(shifted.id);
    assert(!calendar.snapshot().entries.find(entry=>entry.id===shifted.id)?.timingIssue, 'dismissed past entries no longer request alert repair');
    assert(!calendar.snapshot().warnings?.some(warning=>warning.includes('Timezone change')));
    calendar.snooze(shifted.id);
    assert(calendar.snapshot().entries.find(entry=>entry.id===shifted.id)?.timingIssue, 'rearming an invalid entry restores actionable guidance');
    now = beforeDismiss;

    calendar.save({...shifted,time:'03:30'});
    assert(!calendar.snapshot().entries.find(entry=>entry.id===shifted.id)?.timingIssue);
    calendar.remove(shifted.id);calendar.remove(healthy.id);
    assert.throws(() => calendarDate('2027-03-14', '02:30'), /does not exist/);
    assert.equal(calendarDate('2027-03-14', '') - calendarDate('2027-03-13', ''), 23 * 60 * 60_000);
  } finally { if (oldZone === undefined) delete process.env.TZ; else process.env.TZ = oldZone; }
  const before = calendar.snapshot();
  const rename = fs.renameSync;
  fs.renameSync = () => { throw Error('Fixture disk failure'); };
  try { assert.throws(() => calendar.dismiss(dateOnly.id), /Fixture disk failure/); }
  finally { fs.renameSync = rename; }
  assert.deepEqual(calendar.snapshot(), before, 'failed writes do not acknowledge or lose reminders');
  const tools = calendarTools(calendar);
  assert.equal(shapeRequest({ contextTokens: 8192, tools, vision: false }).tools.length, 3);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(tools[1].handler({ title: 'Stopped', date: '2027-01-11', time: '', kind: 'reminder' }, { signal: abort.signal } as ToolContext), /Stopped/);
  assert(!calendar.snapshot().entries.some(entry => entry.title === 'Stopped'));
  for (let i=0;i<50;i++) calendar.save({title:'Old '+i,date:'2020-01-01',time:'',kind:'appointment'});
  calendar.save({title:'Future plan',date:'2028-01-01',time:'',kind:'appointment'});
  const listed=JSON.parse(await tools[0].handler({}, {} as ToolContext) as string);
  assert(listed.entries.some((entry:{title:string})=>entry.title==='Future plan'));
  assert(!listed.entries.some((entry:{title:string})=>entry.title.startsWith('Old ')));
  const historyPage=JSON.parse(await tools[0].handler({include_past:true,limit:2}, {} as ToolContext) as string);
  assert.equal(historyPage.entries.length,2);assert.equal(historyPage.nextOffset,2);
  const nextPage=JSON.parse(await tools[0].handler({include_past:true,limit:2,offset:historyPage.nextOffset}, {} as ToolContext) as string);
  assert.notEqual(nextPage.entries[0].id,historyPage.entries[0].id);
  console.log('PASS timezone changes, per-entry migration recovery and bounded upcoming/history calendar queries');
  const mainFrame = { url: 'nabsun://desk/?view=calendar' };
  const sender = { isDestroyed: () => false, mainFrame };
  const trustedEvent = { sender, senderFrame: mainFrame };
  assert.equal(isCalendarPage(trustedEvent as never, [sender as never]), true);
  assert.equal(isCalendarPage(trustedEvent as never, []), false, 'unowned pages cannot access Calendar');
  assert.equal(isCalendarPage({ ...trustedEvent, senderFrame: { url: mainFrame.url } } as never, [sender as never]), false, 'subframes cannot access Calendar');
  for (const url of ['https://desk/', 'nabsun://home/', 'https://evil.test/nabsun://desk/']) {
    mainFrame.url = url;
    assert.equal(isCalendarPage(trustedEvent as never, [sender as never]), false, 'websites cannot access Calendar');
  }
  console.log('PASS dates, simultaneous alerts, snooze timing, persistent dismiss, overdue catch-up, rescheduling, migration idempotence, failed writes, lean tools and Stop');

  // Exercise the real old Chromium origin, shared page IPC, agent and native notification view.
  fs.unlinkSync(path.join(tmp, 'calendar.json'));
  calendar = new CalendarStore(() => now);
  const browserSession = session.fromPartition('persist:nabsun');
  registerInternalProtocol(browserSession, () => ({ THEME: 'light' }));
  const legacy = new WebContentsView({ webPreferences: { session: browserSession, sandbox: true } });
  await legacy.webContents.loadURL('nabsun://desk?view=calendar');
  await legacy.webContents.executeJavaScript(`localStorage.setItem('nabsun.calendar', JSON.stringify([{ id:'legacy', title:'Existing appointment', date:'2027-01-11', time:'08:00', kind:'appointment' },null]))`);
  legacy.webContents.close();
  const settings = new SettingsStore();
  settings.set({ provider: 'anthropic', models: { ...settings.get().models, anthropic: 'fixture' }, approvalMode: 'ask', autoApprove: { safe: true, write: false, dangerous: false } });
  const history = new HistoryStore();
  const win = new AppWindow(settings, history);
  const closeIpc = registerCalendarIpc(calendar, () => win.tabs.all.flatMap(tab => tab.liveWc ? [tab.liveWc] : []), win.reminders.webContents, height => win.setReminderHeight(height));
  calendar.on('changed', snapshot => win.setCalendarReminders(snapshot));
  calendar.ready = migrateCalendar(calendar, browserSession);
  await calendar.ready;
  assert.equal(calendar.snapshot().entries[0].id, 'legacy');
  assert.equal(new CalendarStore(() => now).snapshot().entries[0].id, 'legacy', 'migration is durably committed');

  await until(() => !win.reminders.webContents.isLoading());
  win.setCalendarReminders(calendar.snapshot());
  const page = win.tabs.create('nabsun://desk?view=calendar');
  await until(() => !page.wc.isLoading() && page.wc.getURL().includes('calendar'));
  await until(() => page.wc.executeJavaScript('!document.querySelector("#calendar-submit").disabled'));
  const snapshot = await page.wc.executeJavaScript('window.nabsunCalendar.list()');
  assert.equal(snapshot.entries[0].title, 'Existing appointment');
  await until(() => page.wc.executeJavaScript('!document.querySelector("#calendar-dismiss-recovery").hidden'));
  await page.wc.executeJavaScript('document.querySelector("#calendar-dismiss-recovery").click()');
  await until(() => page.wc.executeJavaScript('document.querySelector("#calendar-dismiss-recovery").hidden'));
  assert.equal(new CalendarStore(() => now).snapshot().recoveryNotice, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(tmp,'calendar.json'),'utf8')).rejectedEntries.length,1);
  assert.equal(await page.wc.executeJavaScript('document.body.textContent.includes("1 malformed calendar entries")'),false);
  console.log('PASS dismissible recovery notices persist without deleting archived entries or hiding new damage');

  await page.wc.executeJavaScript(`window.nabsunCalendar.save({title:'<img src=x onerror=alert(1)>',date:'2027-01-11',time:'08:00',kind:'reminder'})`);
  await until(() => win.reminders.webContents.executeJavaScript('document.querySelectorAll("article").length === 2'));
  assert.equal(await win.reminders.webContents.executeJavaScript('document.querySelectorAll("img").length'), 0, 'titles are text, never markup');
  await until(async () => Math.abs(win.reminders.getBounds().height - await win.reminders.webContents.executeJavaScript('document.querySelector("main").scrollHeight + 18')) <= 1);
  if (process.env.NABSUN_CALENDAR_SCREENSHOT) {
    fs.writeFileSync(process.env.NABSUN_CALENDAR_SCREENSHOT, (await win.reminders.webContents.capturePage()).toPNG());
  }
  assert(win.window.contentView.children.includes(win.reminders));
  const bounds = win.reminders.getBounds();
  assert(bounds.width <= 380 && bounds.x > 0 && bounds.y >= 88, 'notification occupies only the top-right card');
  await win.reminders.webContents.executeJavaScript('document.querySelector("button[data-action=snooze]").click()');
  await until(() => calendar.snapshot().due.length === 1);
  await win.reminders.webContents.executeJavaScript('document.querySelector("button[data-action=dismiss]").click()');
  await until(() => calendar.snapshot().due.length === 0);
  assert(!win.window.contentView.children.includes(win.reminders), 'no invisible view blocks the page after dismissal');
  now += 10 * 60_000; calendar.tick();
  await until(() => win.reminders.webContents.executeJavaScript('document.querySelectorAll("article").length === 1'));
  assert(win.window.contentView.children.includes(win.reminders), 'snoozed alert returns without a calendar tab reload');
  for (const width of [900, 1280]) {
    win.window.setContentSize(width, 720); win.layout();
    const resized = win.reminders.getBounds();
    assert(resized.x >= 0 && resized.x + resized.width <= width && resized.y + resized.height <= 720);
  }
  const plain = win.tabs.create('data:text/html,<title>External document</title>');
  await until(() => !plain.wc.isLoading());
  assert.equal(await plain.wc.executeJavaScript('typeof window.nabsunCalendar'), 'undefined');
  win.tabs.close(plain.id);

  const second = win.tabs.create('nabsun://desk?view=calendar');
  await until(() => !second.wc.isLoading());
  await until(() => second.wc.executeJavaScript('!document.querySelector("#calendar-submit").disabled'));
  await page.wc.executeJavaScript(`(() => {
    const now = new Date();
    const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n, i) => String(n).padStart(i ? 2 : 4, '0')).join('-');
    return window.nabsunCalendar.save({ title:'Shared across Calendar tabs', date, time:'', kind:'reminder' });
  })()`);
  for (const tab of [page, second]) await until(() => tab.wc.executeJavaScript('document.querySelector("#calendar-entries").textContent.includes("Shared across Calendar tabs")'));
  const shared = calendar.snapshot().entries.find(entry => entry.title === 'Shared across Calendar tabs')!;
  await second.wc.executeJavaScript(`window.nabsunCalendar.remove(${JSON.stringify(shared.id)})`);
  await until(() => page.wc.executeJavaScript('!document.querySelector("#calendar-entries").textContent.includes("Shared across Calendar tabs")'));
  win.tabs.close(second.id);
  win.tabs.close(page.id);
  console.log('PASS legacy migration, shared Calendar IPC, safe reminder titles, top-right bounds, Snooze/Dismiss and click-through cleanup');

  const approvals = new ApprovalManager(settings), sessions = new SessionStore(tmp), questions = new QuestionManager();
  let approvalCount = 0;
  for (const allow of [false, true]) {
    const provider = new CalendarProvider();
    approvals.setEmitter(request => { approvalCount++; win.tabs.create('about:blank'); approvals.resolve(request.id, allow ? 'allow' : 'deny'); });
    const agent = new Agent({ providers: new Map([['anthropic', provider]]), settings, history, sessions, approvals, questions,
      tabs: win.tabs, userDataPath: tmp, getTools: () => calendarTools(calendar), emit: () => {} });
    const chat = sessions.create();
    await agent.send(chat.id, 'Remind me to register for Get Fit Texas on January 11, 2027 at 9 a.m.');
    assert.equal(calendar.snapshot().entries.some(entry => entry.title === 'Register for Get Fit Texas'), allow);
    if (allow) await until(() => win.reminders.webContents.executeJavaScript('document.querySelector("#items").textContent.includes("Register for Get Fit Texas")'));
    agent.stop();
  }
  assert.equal(approvalCount, 2, 'assistant calendar writes use the normal approval gate');
  console.log('PASS real assistant tool dispatch creates a reminder only after approval, including with the calendar tab closed');
  closeIpc(); calendar.close(); win.window.destroy();
}
void main().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
