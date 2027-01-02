import {SitePermissions} from '../main/sitePermissions';
import {LocalFolderStore,FolderAccessController} from '../main/localFiles';
import {FileStore} from '../main/files';
import {DatasetStore} from '../main/data/datasets';
import {DataWorkspace} from '../main/data/workspace';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { app, autoUpdater, BaseWindow, clipboard, dialog, ipcMain, Menu, protocol, session, WebContentsView } from 'electron';
import { detachedTabDragType } from '../shared/tabDrag';
import { AppWindow } from '../main/appWindow';
import { registerInternalProtocol } from '../main/internalPages';
import { SettingsStore, SecretStore } from '../main/store';
import { SavedWorkspaces } from '../main/savedWorkspaces';
import { ScheduledTasks } from '../main/scheduledTasks';
import { HistoryStore } from '../main/history';
import { SessionStore } from '../main/ai/sessions';
import { Agent, shapeRequest } from '../main/ai/agent';
import { defineTool } from '../main/ai/tools/types';
import { ApprovalManager } from '../main/ai/approvals';
import { QuestionManager } from '../main/ai/questions';
import type { Provider, StreamEvent, StreamRequest } from '../main/ai/provider';
import { CliProvider } from '../main/ai/providers/cli';
import { registerIpc } from '../main/ipc';
import { DownloadManager } from '../main/downloads';
import { PasswordStore } from '../main/passwords';
import { McpManager } from '../main/integrations/mcp';
import { PluginManager } from '../main/integrations/plugins';
import { ChromeExtensionManager } from '../main/integrations/extensions';
import { CliAccountManager } from '../main/integrations/cliAccounts';
import { CH } from '../shared/ipc';
import {VoiceManager} from '../main/voice';
import { LocalModelDownload } from '../main/localModelDownload';

process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nabsun-assistant-test-'));
app.setPath('userData', tmp);
protocol.registerSchemesAsPrivileged([{ scheme: 'nabsun', privileges: { standard: true, secure: true } }]);
// Keep the test process alive long enough to observe callbacks after closure.
app.on('window-all-closed', () => {});
const delay = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(test: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 10_000;
  while (!await test()) {
    if (Date.now() > deadline) throw Error('Timed out waiting for assistant');
    await delay(25);
  }
}

class WaitingProvider implements Provider {
  readonly id = 'anthropic' as const;
  readonly label = 'Waiting fixture';
  readonly requests: string[] = [];
  finish: (() => void) | null = null;
  requestScheduledWrite = false;
  async listModels() { return ['fixture']; }
  supportsVision() { return false; }
  async *stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
    this.requests.push(JSON.stringify(req.messages.at(-1)));
    if (this.requestScheduledWrite) {
      this.requestScheduledWrite = false;
      yield { type: 'tool_use', id: 'scheduled-write', name: 'browser_click', input: {} };
      yield { type: 'stop', reason: 'tool_use' };
      return;
    }
    yield { type: 'text', delta: 'Working until Stop.' };
    await new Promise<void>(resolve => {
      this.finish = resolve;
      if (req.signal.aborted) resolve();
      else req.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    // Even a backend that returns normally after cancellation must report Stop.
    yield { type: 'text', delta: req.signal.aborted ? 'SHOULD NOT APPEAR' : 'Completed.' };
  }
}

class FixtureCli extends CliProvider {
  readonly id = 'codex-cli' as const;
  readonly label = 'Fixture CLI';
  protected readonly binName = 'fixture';
  override get launcher() { return { command: process.execPath, args: [path.join(tmp, 'cli.cjs')], runAsNode: true }; }
  protected buildArgs() { return []; }
  protected handleLine(): StreamEvent[] { return []; }
}

async function main() {
  await app.whenReady();
  registerInternalProtocol(session.fromPartition('persist:nabsun'), () => ({}));
  const settings = new SettingsStore();
  settings.save({ onboardingCompleted: true, setupConfirmationVersion: 1, usageAgreementVersion: 1, sidebarOpen: true, provider: 'anthropic', personalContext: false, memoryEnabled: false });
  let time = new Date(2026, 11, 18, 9).getTime();
  let runs = 0;
  const schedulerDeps = {
    now: () => time, canRun: () => true, changed: () => {},
    run: async () => { runs++; return true; },
  };
  const schedules = new ScheduledTasks(schedulerDeps);
  const initial = { name: 'Daily check', url: 'https://example.com/', prompt: 'Check the price', cadence: 'daily', firstAt: time + 60_000 };
  assert.throws(() => schedules.save({ ...initial, url: 'file:///C:/temp/test' }), /website/);
  schedules.save(initial);
  time += 60_000;
  await Promise.all([schedules.tick(), schedules.tick()]);
  assert.equal(runs, 1);
  const [daily] = schedules.list();
  assert.equal(daily.runs[0].state, 'finished');
  assert.equal(daily.nextAt, new Date(2026, 11, 19, 9, 1).getTime());
  schedules.setEnabled(daily.id, false);
  time += 24 * 60 * 60_000;
  await schedules.tick();
  assert.equal(runs, 1);
  schedules.setEnabled(daily.id, true);
  time += 25 * 60 * 60_000;
  const restarted = new ScheduledTasks(schedulerDeps);
  restarted.start();
  restarted.close();
  assert.equal(restarted.list()[0].runs[0].state, 'missed');
  await restarted.tick();
  assert.equal(runs, 1);
  restarted.remove(daily.id);
  console.log('PASS schedules persist, claim occurrences once, support pause/resume, and skip missed runs on restart');
  const previousSettings = settings.get();
  settings.set({ approvalMode: 'full', autoApprove: { safe: true, write: true, dangerous: true } });
  const review = new ApprovalManager(settings);
  const tool = defineTool({ name: 'browser_click', description: 'Fixture click', risk: 'write', properties: {} }, async () => '');
  const reviewRequests: { forceOnce?: boolean; allowSession?: boolean }[] = [];
  review.setEmitter(request => {
    reviewRequests.push({ forceOnce: request.forceOnce, allowSession: request.allowSession });
    review.resolve(request.id, 'deny');
  });
  assert.equal(await review.request(tool, {}, new AbortController().signal, { origin: 'https://example.com' }), true);
  assert.equal(await review.request(tool, {}, new AbortController().signal, {
    origin: 'https://example.com', sessionId: 'fixture-schedule', requireReview: true,
  }), false);
  assert.deepEqual(reviewRequests, [{ forceOnce: true, allowSession: false }]);
  settings.set({ approvalMode: previousSettings.approvalMode, autoApprove: previousSettings.autoApprove });
  console.log('PASS scheduled website writes require review even with full-access mode enabled');
  const history = new HistoryStore();
  const sessions = new SessionStore(tmp);
  const sitePermissions=new SitePermissions(undefined,{mediaAccess:async()=>true});
  const win = new AppWindow(settings, history,sitePermissions);
  // UI regressions must keep painting even when another Mac window occludes the fixture.
  win.shell.webContents.setBackgroundThrottling(false);
  win.assistant.webContents.setBackgroundThrottling(false);
  const provider = new WaitingProvider();
  const providers = new Map([['anthropic' as const, provider]]);
  const approvals = new ApprovalManager(settings);
  const questions = new QuestionManager();
  const files=new FileStore(tmp),datasets=new DatasetStore(tmp,files);
  let scheduledFixtureTool: ReturnType<typeof defineTool> | undefined;
  const agent = new Agent({ files,datasets,providers, settings, sessions, tabs: win.tabs, history, approvals, questions,
    getTools: () => scheduledFixtureTool ? [scheduledFixtureTool] : [],
    userDataPath: tmp, emit: event => win.send(CH.agentEvent, event) });
  const mcp = new McpManager(tmp);
  const dataWorkspace=new DataWorkspace(tmp,files,agent,win.tabs,sessions,settings,providers,batch=>win.send(CH.batchChanged,batch),datasets);
  let voiceCalls = 0, voiceDirectStart = false;
  class FixtureVoice extends VoiceManager {
    override async start(...args:Parameters<VoiceManager['start']>){voiceDirectStart=args[3]==='en'&&await args[5]();return false}
  }
  const fixtureVoice=new FixtureVoice({availability:async()=>({available:true,languages:[{code:'en',name:'English'}],help:'Local test recognizer'}),transcribe:async()=>{voiceCalls++;return 'fixture'}});
  const localFixture=fs.mkdtempSync(path.join(os.tmpdir(),'nabsun-folder-ui-'));
  const localStore=new LocalFolderStore([tmp]);
  let folderChoice:string|null=localFixture;
  const folderAccess=new FolderAccessController(localStore,{choose:async()=>folderChoice,confirm:async()=> 'read',exists:scope=>!!sessions.load(scope),changed:scope=>win.send(CH.localFolderChanged,{sessionId:scope})});
  const existingLocalModel = path.join(tmp, 'existing-model.gguf');
  fs.writeFileSync(existingLocalModel, 'compatibility fixture');
  const localModelDownload = new LocalModelDownload(tmp, session.fromPartition('persist:nabsun'),
    () => ({ path: existingLocalModel, source: 'custom' }));
  const passwords = new PasswordStore();
  registerIpc({
    folderAccess,sitePermissions,
    voice:fixtureVoice,
    dataWorkspace, win, settings, sessions, history, providers, approvals, questions, agent, mcp,
    localModelDownload,
    secrets: new SecretStore(), downloads: new DownloadManager(), passwords,
    plugins: new PluginManager(path.join(tmp, 'plugins')),
    extensions: new ChromeExtensionManager(() => []),
    accounts: new CliAccountManager(() => '', () => {}),
    reloadIntegrations: async () => {},
    bridgeInfo: () => ({ running: false, url: '', token: '', serverScript: '' }),
  });
  ipcMain.removeHandler(CH.updateCheck);
  ipcMain.handle(CH.updateCheck, () => ({ state: 'current', currentVersion: 'test' }));
  settings.onChange(next => win.send(CH.settingsChanged, next));
  try {
    let failStartup: (() => void) | undefined;
    let opening = true;
    ipcMain.removeHandler(CH.settingsGet);
    ipcMain.handle(CH.settingsGet, event => {
      if (!opening || event.sender !== win.assistant.webContents) return settings.get();
      opening = false;
      return new Promise((_resolve, reject) => {
        failStartup = () => reject(new Error('Fixture startup failure'));
      });
    });
    await until(() => Boolean(failStartup));
    const startupUI = win.assistant.webContents;
    await until(() => startupUI.executeJavaScript('document.querySelector(".assistant-startup .sunrise-loader img")?.naturalWidth === 92'));
    assert.equal(await startupUI.executeJavaScript(`
      document.querySelector('#assistant-startup-status').textContent === 'Opening the assistant…' &&
      getComputedStyle(document.querySelector('.assistant-startup')).display !== 'none' &&
      getComputedStyle(document.querySelector('#composer')).display === 'none'
    `), true);
    failStartup?.();
    await until(() => startupUI.executeJavaScript('!document.querySelector("#assistant-startup-retry").hidden'));
    assert.equal(await startupUI.executeJavaScript('document.querySelector(".assistant-startup").classList.contains("is-failed")'), true);
    await startupUI.executeJavaScript(`(() => {
      const files = document.querySelector('#attached-files');
      const replace = files.replaceChildren;
      files.replaceChildren = function (...args) {
        this.replaceChildren = replace;
        throw new Error('Fixture failure after the session ID is assigned');
      };
      document.querySelector('#assistant-startup-retry').click();
    })()`);
    await until(() => startupUI.executeJavaScript('!document.querySelector("#assistant-startup-retry").hidden'));
    await startupUI.executeJavaScript('document.querySelector("#assistant-startup-retry").click()');
    await until(() => startupUI.executeJavaScript('!!document.querySelector(".chat-welcome") && !document.querySelector("#view-chat").classList.contains("assistant-starting")'));
    await until(() => startupUI.executeJavaScript('document.querySelector(".welcome-sun img")?.naturalWidth === 92'));
    console.log('PASS assistant startup retries after a partial chat open without creating a second chat');


    const sessionCount = () => fs.readdirSync(path.join(tmp, 'sessions')).filter(name => name.endsWith('.json')).length;
    await until(() => win.window.contentView.children.includes(win.assistant.view) && sessionCount() === 1);
    assert.equal(win.state.assistantDetached, false, 'assistant starts attached by default');
    assert.equal(win.assistant.isVisible(), false);
    assert.equal(win.contentBounds.width, win.window.getContentSize()[0] - win.state.sidebarWidth - 3);
    if (process.platform === 'win32') {
      win.window.show();
      await win.shell.webContents.executeJavaScript('document.querySelector("#win-max").click()');
      await until(() => win.window.isMaximized());
      await until(() => win.shell.webContents.executeJavaScript('document.querySelector("#win-max").getAttribute("aria-label") === "Restore down"'));
      assert.equal(await win.shell.webContents.executeJavaScript('getComputedStyle(document.querySelector("#win-max .restore-icon")).display'), 'block');
      await win.shell.webContents.executeJavaScript('document.querySelector("#win-max").click()');
      await until(() => !win.window.isMaximized());
      await until(() => win.shell.webContents.executeJavaScript('document.querySelector("#win-max").getAttribute("aria-label") === "Maximize"'));
      await win.shell.webContents.executeJavaScript('document.querySelector("#win-min").click()');
      await until(() => win.window.isMinimized());
      win.window.restore();
      let closeRequested = false;
      win.window.once('close', event => { event.preventDefault(); closeRequested = true; });
      await win.shell.webContents.executeJavaScript('document.querySelector("#win-close").click()');
      await until(() => closeRequested);
      const macLayout = await win.shell.webContents.executeJavaScript(`(() => {
        document.documentElement.dataset.platform = 'darwin';
        const result = { controls: getComputedStyle(document.querySelector('#window-controls')).display, inset: parseFloat(getComputedStyle(document.querySelector('#tabstrip')).paddingLeft) };
        document.documentElement.dataset.platform = 'win32';
        return result;
      })()`);
      assert.equal(macLayout.controls, 'none');
      assert.ok(macLayout.inset >= 90);
      console.log('PASS Windows caption controls minimize, maximize/restore, and request close; macOS layout reserves native traffic lights');
    }
    settings.save({usageAgreementRequired:true, usageAgreementVersion:0, onboardingCompleted:false});
    win.openWorkspace('onboarding');
    await until(()=>win.shell.webContents.executeJavaScript('!!document.querySelector("#usage-agreement-check")'));
    assert.equal(await win.shell.webContents.executeJavaScript('document.querySelector("#usage-agreement-continue").disabled'), true);
    await win.shell.webContents.executeJavaScript('document.querySelector("#usage-agreement-browse").click()');
    await until(()=>settings.get().onboardingCompleted && !win.state.sidebarOpen);
    await until(()=>win.shell.webContents.executeJavaScript('document.querySelector("#workspace").hidden'));
    assert.equal(settings.get().usageAgreementVersion, 0, 'browsing does not accept AI use');
    await win.shell.webContents.executeJavaScript('document.querySelector("#sidebar-toggle").click()');
    await until(()=>win.shell.webContents.executeJavaScript('!document.querySelector("#workspace").hidden && !!document.querySelector("#usage-agreement-check")'));
    await win.shell.webContents.executeJavaScript('document.querySelector("#usage-agreement-check").click();document.querySelector("#usage-agreement-continue").click()');
    await until(()=>settings.get().usageAgreementVersion===1);
    await until(()=>win.shell.webContents.executeJavaScript('!!document.querySelector("[data-model-action=skip]") && !document.querySelector("#workspace-close").hidden'));
    await win.shell.webContents.executeJavaScript('document.querySelector("#workspace-close").click()');
    await until(()=>win.shell.webContents.executeJavaScript('document.querySelector("#workspace").hidden'));
    win.toggleSidebar(true);
    console.log('PASS Just browse defers AI acknowledgement, hides Assistant, and asks on later Assistant use');
    const browserTab = win.tabs.create('about:blank');
    await until(() => !browserTab.wc.isLoading());
    const ribbonBounds = {...browserTab.view.getBounds()};
    const ribbonShell=win.shell.webContents;
    await ribbonShell.executeJavaScript('window.nabsun.settings.set({browserRibbonVisible:true})');
    await until(()=>ribbonShell.executeJavaScript('!document.querySelector("#browser-ribbon").hidden'));
    assert.equal(browserTab.view.getBounds().y,ribbonBounds.y+44);
    assert.equal(new SettingsStore().get().browserRibbonVisible,true);
    await ribbonShell.executeJavaScript('window.nabsun.window.ribbonAction("zoom-in")');
    assert(browserTab.wc.getZoomFactor()>1);
    await until(()=>ribbonShell.executeJavaScript('document.querySelector("[data-ribbon=zoom-reset]").textContent!=="100%"'));
    await ribbonShell.executeJavaScript('window.nabsun.window.ribbonAction("zoom-reset")');
    assert.equal(browserTab.wc.getZoomFactor(),1);
    const saveDialog=dialog.showSaveDialog,writeClipboard=clipboard.writeText,printPage=browserTab.wc.print;
    const screenshotPath=path.join(tmp,'ribbon.png');
    try {
      await browserTab.wc.executeJavaScript('document.body.innerHTML="<h1>Ribbon screenshot fixture</h1>"');
      await until(async()=>{try{return !(await browserTab.wc.capturePage()).isEmpty()}catch{return false}});
      dialog.showSaveDialog=(async()=>({canceled:false,filePath:screenshotPath})) as typeof dialog.showSaveDialog;
      await ribbonShell.executeJavaScript('window.nabsun.window.ribbonAction("screenshot")');
      assert.equal(fs.readFileSync(screenshotPath).subarray(1,4).toString(),'PNG');
      dialog.showSaveDialog=(async()=>({canceled:true,filePath:''})) as typeof dialog.showSaveDialog;
      assert.equal(await ribbonShell.executeJavaScript('window.nabsun.window.ribbonAction("screenshot").then(r=>r.canceled)'),true);
      let copied='';clipboard.writeText=async text=>{copied=text};
      await ribbonShell.executeJavaScript('window.nabsun.window.ribbonAction("copy-link")');assert.equal(copied,'about:blank');
      browserTab.failedUrl='https://failed.example/original';
      await ribbonShell.executeJavaScript('window.nabsun.window.ribbonAction("copy-link")');assert.equal(copied,'https://failed.example/original');
      browserTab.failedUrl=null;
      browserTab.wc.print=((options:Electron.WebContentsPrintOptions,callback:(success:boolean,reason:string)=>void)=>{assert.equal(options.silent,false);callback(false,'cancelled')}) as typeof printPage;
      assert.equal(await ribbonShell.executeJavaScript('window.nabsun.window.ribbonAction("print").then(r=>r.canceled)'),true);
      win.openWorkspace('settings');
      await assert.rejects(ribbonShell.executeJavaScript('window.nabsun.window.ribbonAction("screenshot")'),/visible browser page/);
      win.closeWorkspace();
    } finally {dialog.showSaveDialog=saveDialog;clipboard.writeText=writeClipboard;browserTab.wc.print=printPage;}
    await until(()=>ribbonShell.executeJavaScript('!document.querySelector("[data-ribbon=find]").disabled'));
    await ribbonShell.executeJavaScript('document.querySelector("[data-ribbon=find]").click()');
    await until(()=>browserTab.view.getBounds().y===ribbonBounds.y+84);
    await ribbonShell.executeJavaScript('document.querySelector("#find-close").click()');
    assert.equal(await ribbonShell.executeJavaScript('document.querySelector("#browser-ribbon").getBoundingClientRect().height'),44);
    await ribbonShell.executeJavaScript('document.querySelector("#ribbon-hide").click()');
    await until(()=>browserTab.view.getBounds().y===ribbonBounds.y);
    assert.equal(new SettingsStore().get().browserRibbonVisible,false);
    await new Promise(resolve=>setTimeout(resolve,150));
    assert.equal(browserTab.view.getBounds().y,ribbonBounds.y,'stale state updates must not reopen Find or reserve a gap');
    assert.equal(win.state.findOpen,false);
    console.log('PASS ribbon persistence, native layout, zoom, PNG capture/cancel, clipboard, print dialog and workspace protection');
    const passwordBounds = { ...browserTab.view.getBounds() };
    const originalSave = passwords.save;
    let savedPasswords = 0;
    try {
      for (const outcome of ['save', 'dismiss', 'error']) {
        passwords.save = () => {
          if (outcome === 'error') throw new Error('Fixture secure storage failure');
          savedPasswords++;
          return undefined as never;
        };
        const login = { origin: 'https://password.test', username: 'fixture', password: 'fixture-only' };
        win.setPendingLogin(login);
        win.send(CH.pwPrompt, { origin: login.origin, username: login.username, isUpdate: false });
        await until(() => win.shell.webContents.executeJavaScript('!document.querySelector("#password-bar").hidden'));
        assert.equal(browserTab.view.getBounds().y, passwordBounds.y + 46);
        await win.shell.webContents.executeJavaScript(`document.querySelector('${outcome === 'dismiss' ? '#pw-never' : '#pw-save'}').click()`);
        await until(() => win.pendingLogin === null);
        if (outcome === 'error') {
          await until(() => win.shell.webContents.executeJavaScript('document.querySelector("#pw-message").textContent.includes("Fixture secure storage failure")'));
          assert.equal(browserTab.view.getBounds().y, passwordBounds.y + 46, 'save errors remain visible until dismissed');
          await win.shell.webContents.executeJavaScript('document.querySelector("#pw-never").click()');
        }
        await until(() => browserTab.view.getBounds().y === passwordBounds.y);
        assert.deepEqual(browserTab.view.getBounds(), passwordBounds, `${outcome} restores the whole page without a resize`);
        await until(() => win.shell.webContents.executeJavaScript('document.querySelector("#password-bar").hidden'));
      }
      assert.equal(savedPasswords, 1);
    } finally { passwords.save = originalSave; }
    console.log('PASS Save, Not now, and error Dismiss restore the page bounds without a grey gap');
    const workspaceServer = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end(req.url === '/first' ? '<title>First hotel</title>' : '<title>Second hotel</title>');
    });
    await new Promise<void>(resolve => workspaceServer.listen(0, '127.0.0.1', resolve));
    try {
      const address = workspaceServer.address();
      assert.ok(address && typeof address !== 'string');
      const firstUrl = `http://127.0.0.1:${address.port}/first`;
      const secondUrl = `http://127.0.0.1:${address.port}/second`;
      const first = win.tabs.create(firstUrl, { background: true });
      const second = win.tabs.create(secondUrl, { background: true });
      await until(() => first.state.title === 'First hotel' && second.state.title === 'Second hotel');
      win.tabs.activate(second.id);
      const shell = win.shell.webContents;
      const floating = win.tabs.detach(second.id);
      assert.ok(floating);
      const strip = floating.contentView.children[0] as WebContentsView;
      await until(() => strip.webContents.getURL().startsWith('file:') && !strip.webContents.isLoading());
      const payload = await strip.webContents.executeJavaScript(`(() => {
        const dataTransfer = new DataTransfer();
        document.querySelector('#tab').dispatchEvent(new DragEvent('dragstart', { dataTransfer }));
        return dataTransfer.getData(${JSON.stringify(detachedTabDragType)});
      })()`);
      assert.equal(payload, second.id);
      await shell.executeJavaScript(`(() => {
        const dataTransfer = new DataTransfer();
        dataTransfer.setData(${JSON.stringify(detachedTabDragType)}, ${JSON.stringify(payload)});
        document.querySelector('#tabstrip').dispatchEvent(new DragEvent('drop', {
          dataTransfer, bubbles: true, cancelable: true,
        }));
      })()`);
      await until(() => !win.tabs.isDetached(second.id) && win.tabs.activeTabId === second.id);
      console.log('PASS dropping the detached tab onto the main strip reattaches its live page');
      const assistantUI = win.assistant.webContents;
      await win.shell.webContents.executeJavaScript('document.querySelector("#saved-workspaces-btn").click()');
      await until(() => assistantUI.executeJavaScript('document.querySelector("#view-saved-workspaces").classList.contains("active")'));
      await assistantUI.executeJavaScript('document.querySelector("#save-workspace summary").click()');
      await until(() => assistantUI.executeJavaScript('document.querySelectorAll("#workspace-tab-picker input").length === 2'));
      await assistantUI.executeJavaScript(`
        document.querySelector('#workspace-name').value = 'Plan my trip';
        document.querySelector('#save-workspace-form').requestSubmit();
      `);
      await until(() => assistantUI.executeJavaScript('document.querySelector(".saved-workspace-card h3")?.textContent === "Plan my trip"'));
      const disk = new SavedWorkspaces();
      const [saved] = disk.list();
      assert.deepEqual(saved.pages.map(page => page.url), [firstUrl, secondUrl]);
      assert.equal(saved.activeIndex, 1);
      assert.throws(() => disk.save('Invalid', [browserTab.id], win.tabs), /no longer available/);
      win.tabs.close(first.id);
      win.tabs.close(second.id);
      win.tabs.activate(browserTab.id);
      const before = win.tabs.states.map(tab => tab.id);
      const promptsBefore = provider.requests.length;
      await assistantUI.executeJavaScript('document.querySelector(".saved-workspace-card .primary").click()');
      await until(() => win.tabs.states.length === before.length + 2 &&
        win.tabs.states.slice(-2).every(tab => !tab.loading && /^https?:/.test(tab.url)));
      const after = win.tabs.states;
      assert.deepEqual(after.slice(0, before.length).map(tab => tab.id), before);
      const reopened = after.slice(-2);
      assert.deepEqual(reopened.map(tab => tab.url), [firstUrl, secondUrl]);
      assert.equal(win.tabs.activeTabId, reopened[1].id);
      await assistantUI.executeJavaScript(`
        document.querySelector('#prompt').value = 'Existing draft';
        [...document.querySelectorAll('.saved-workspace-card button')].find(btn => btn.textContent === 'Compare options').click();
      `);
      await until(() => assistantUI.executeJavaScript('document.querySelector("#saved-workspaces-status").textContent.includes("already a message")'));
      assert.equal(await assistantUI.executeJavaScript('document.querySelector("#prompt").value'), 'Existing draft');
      await assistantUI.executeJavaScript(`
        document.querySelector('#prompt').value = '';
        [...document.querySelectorAll('.saved-workspace-card button')].find(btn => btn.textContent === 'Compare options').click();
      `);
      await until(() => assistantUI.executeJavaScript('document.querySelector("#view-chat").classList.contains("active")'));
      const draft = await assistantUI.executeJavaScript('document.querySelector("#prompt").value');
      assert.match(draft, /Compare the options/);
      assert.ok(reopened.every(tab => draft.includes(tab.id)));
      await assistantUI.executeJavaScript('document.querySelector("#prompt").value = ""');
      await win.shell.webContents.executeJavaScript('document.querySelector("#saved-workspaces-btn").click()');
      await until(() => assistantUI.executeJavaScript('document.querySelector("#view-saved-workspaces").classList.contains("active")'));
      await assistantUI.executeJavaScript(`
        [...document.querySelectorAll('.saved-workspace-card button')].find(btn => btn.textContent === 'Help fill out a form').click();
      `);
      await until(() => assistantUI.executeJavaScript('document.querySelector("#view-chat").classList.contains("active")'));
      const formDraft = await assistantUI.executeJavaScript('document.querySelector("#prompt").value');
      assert.match(formDraft, /Ask me before entering personal information or submitting anything/);
      assert.ok(reopened.every(tab => formDraft.includes(tab.id)));
      assert.equal(provider.requests.length, promptsBefore, 'preparing a draft sends no assistant request');
      await assistantUI.executeJavaScript('document.querySelector("#prompt").value = ""');
      await win.shell.webContents.executeJavaScript('document.querySelector("#saved-workspaces-btn").click()');
      await until(() => assistantUI.executeJavaScript('document.querySelector("#view-saved-workspaces").classList.contains("active")'));
      await assistantUI.executeJavaScript(`
        const workspace = document.querySelector('.saved-workspace-card');
        workspace.querySelector('details').open = true;
        workspace.querySelector('.remove-saved-tab').click();
      `);
      await until(() => assistantUI.executeJavaScript('document.querySelector(".saved-workspace-card summary")?.textContent === "1 tab"'));
      const [edited] = new SavedWorkspaces().list();
      assert.deepEqual(edited.pages.map(page => page.url), [secondUrl]);
      assert.equal(edited.activeIndex, 0);
      assert.ok(reopened.every(tab => win.tabs.states.some(live => live.id === tab.id)));
      assert.equal(await assistantUI.executeJavaScript('document.querySelector(".saved-workspace-card details").open'), true);
      assert.throws(() => new SavedWorkspaces().removePage(saved.id, 0, JSON.stringify(saved.pages)), /saved tabs changed/);
      assert.throws(() => new SavedWorkspaces().removePage(saved.id, 0, JSON.stringify(edited.pages)), /at least one/);
      console.log('PASS removing a saved tab updates the workspace without closing any live tabs');
      for (const tab of reopened) win.tabs.close(tab.id);
      win.tabs.activate(browserTab.id);
      await assistantUI.executeJavaScript(`window.nabsun.savedWorkspaces.rename(${JSON.stringify(saved.id)}, 'Trip')`);
      assert.equal(new SavedWorkspaces().list()[0].name, 'Trip');
      await assistantUI.executeJavaScript(`window.nabsun.savedWorkspaces.remove(${JSON.stringify(saved.id)})`);
      assert.deepEqual(new SavedWorkspaces().list(), []);
      console.log('PASS saved workspaces persist selected tabs, reopen beside current tabs and draft assistant requests without sending');
    } finally {
      workspaceServer.close();
    }
    const siteHandledWheel = await browserTab.wc.executeJavaScript(`(() => {
      let received = false;
      window.addEventListener('wheel', event => {
        received = event.ctrlKey && !event.defaultPrevented;
        event.preventDefault();
      }, { passive:false, once:true });
      const event = new WheelEvent('wheel', { ctrlKey: true, deltaY: -120, bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      return received && event.defaultPrevented;
    })()`);
    assert.equal(siteHandledWheel, true);
    assert.equal(browserTab.wc.getZoomFactor(), 1);
    assert.equal(browserTab.wc.getZoomMode(), 'isolated');
    console.log('PASS sites can consume Ctrl + wheel and Chromium manages per-tab zoom');
    const originalSize = win.window.getContentSize();
    for (const width of [900, 1280]) {
      win.window.setContentSize(width, 800);
      await delay(80);
      const toolbar = await win.shell.webContents.executeJavaScript(`(() => {
        const bar = document.querySelector('#toolbar').getBoundingClientRect();
        const buttons = [...document.querySelectorAll('#toolbar .icon-btn:not([hidden])')].map(button => {
          const rect = button.getBoundingClientRect();
          return { width:rect.width, height:rect.height, center:rect.y + rect.height / 2,
            right:rect.right, icon:!!button.querySelector('svg'), label:button.getAttribute('aria-label') };
        });
        return { buttons, center:bar.y + bar.height / 2, width:innerWidth,
          pageY:document.querySelector('#content-placeholder').getBoundingClientRect().top,
          redundant:!!document.querySelector('#ask-page') };
      })()`);
      assert.equal(toolbar.redundant, false);
      for (const button of toolbar.buttons) {
        assert.ok(button.width >= 36 && button.height >= 36 && button.icon && button.label);
        assert.ok(Math.abs(button.center - toolbar.center) < 1);
        assert.ok(button.right <= toolbar.width);
      }
      assert.equal(toolbar.pageY, win.contentBounds.y, 'native page begins below the toolbar and bookmark bar');
    }
    win.window.setContentSize(originalSize[0], originalSize[1]);
    await win.shell.webContents.executeJavaScript('document.querySelector("#sidebar-toggle").click()');
    await until(() => !win.state.sidebarOpen);
    await until(() => win.shell.webContents.executeJavaScript('document.querySelector("#sidebar-toggle").getAttribute("aria-pressed") === "false"'));
    await win.shell.webContents.executeJavaScript('document.querySelector("#sidebar-toggle").click()');
    await until(() => win.state.sidebarOpen);
    await until(() => win.shell.webContents.executeJavaScript('document.querySelector("#sidebar-toggle").getAttribute("aria-pressed") === "true"'));
    assert.equal(await win.shell.webContents.executeJavaScript('!!document.querySelector("#nav-reload svg") && !!document.querySelector("#bookmark svg")'), true, 'state renders preserve vector icons');
    const chromeArtifacts = path.resolve(__dirname, '../../../.review-artifacts');
    fs.mkdirSync(chromeArtifacts, { recursive:true });
    fs.writeFileSync(path.join(chromeArtifacts, 'browser-toolbar.png'), (await win.shell.webContents.capturePage({x:0,y:0,width:win.window.getContentSize()[0],height:130})).toPNG());
    console.log('PASS desktop toolbar alignment at 900/1280px, native page bounds, vector icons, and assistant toggle');
    const downloadFixture = { id:'toolbar-download', filename:'report.pdf', url:'https://example.com/report.pdf', savePath:path.join(tmp,'report.pdf'), state:'progressing', receivedBytes:25, totalBytes:100, startedAt:Date.now(), paused:false };
    win.send(CH.downloadsChanged, [downloadFixture]);
    await until(() => win.shell.webContents.executeJavaScript('document.querySelector("#downloads-btn").dataset.state === "active"'));
    assert.equal(await win.shell.webContents.executeJavaScript(`(() => { const button=document.querySelector('#downloads-btn'); return button.getAttribute('aria-label').includes('25%') && button.style.getPropertyValue('--download-progress') === '25%'; })()`), true);
    fs.writeFileSync(path.join(chromeArtifacts, 'download-toolbar-active.png'), (await win.shell.webContents.capturePage({x:0,y:0,width:win.window.getContentSize()[0],height:130})).toPNG());
    win.send(CH.downloadsChanged, [{...downloadFixture,state:'completed',receivedBytes:100,completedAt:Date.now()}]);
    await until(() => win.shell.webContents.executeJavaScript('document.querySelector("#downloads-btn").dataset.state === "new"'));
    assert.equal(await win.shell.webContents.executeJavaScript(`(() => { const button=document.querySelector('#downloads-btn'); return button.getAttribute('aria-label').includes('New download') && !document.querySelector('#dl-badge').hidden && getComputedStyle(document.querySelector('.download-icon-new')).display !== 'none'; })()`), true);
    fs.writeFileSync(path.join(chromeArtifacts, 'download-toolbar-new.png'), (await win.shell.webContents.capturePage({x:0,y:0,width:win.window.getContentSize()[0],height:130})).toPNG());
    await win.shell.webContents.executeJavaScript('document.querySelector("#downloads-btn").click()');
    await until(() => win.shell.webContents.executeJavaScript('document.querySelector("#downloads-btn").dataset.state === "idle"'));
    console.log('PASS download toolbar shows live progress, announces a new result, and clears it when Downloads opens');
    await win.assistant.webContents.executeJavaScript('document.querySelector("#workflows-btn").click()');
    await until(()=>win.shell.webContents.executeJavaScript('document.querySelector("#view-workflows").classList.contains("active") && !!document.querySelector("#data-paste")'));
    assert.equal(await win.shell.webContents.executeJavaScript('document.querySelector("#data-steps").closest("details").open'),
      false, 'row limits are collapsed on first open');
    const literal='<img src=x onerror="window.__dataXss=true">';
    await win.shell.webContents.executeJavaScript(`document.querySelector('#data-table-text').value=${JSON.stringify('Name\n'+literal)};document.querySelector('#data-paste').dispatchEvent(new Event('submit',{cancelable:true}))`);
    await until(()=>win.shell.webContents.executeJavaScript('document.querySelector("#data-preview").textContent.includes("onerror")'));
    assert.equal(await win.shell.webContents.executeJavaScript('!!window.__dataXss || !!document.querySelector("#data-preview img")'),false,'table cells are rendered as text');
    for(const width of [900,1280])for(const theme of ['light','dark']){
      win.window.setContentSize(width,800);
      await win.shell.webContents.executeJavaScript(`document.documentElement.dataset.theme='${theme}'`);
      await delay(40);
      assert.equal(await win.shell.webContents.executeJavaScript('document.querySelector("#workflows-body").scrollWidth <= document.querySelector("#workflows-body").clientWidth'),true);
    }
    const dataArtifacts=path.resolve(__dirname,'../../../.review-artifacts');fs.mkdirSync(dataArtifacts,{recursive:true});
    fs.writeFileSync(path.join(dataArtifacts,'data-workspace.png'),(await win.shell.webContents.capturePage()).toPNG());
    await win.shell.webContents.executeJavaScript('document.querySelector("#workspace-close").click()');
    await until(()=>browserTab.view.getVisible());win.window.setContentSize(originalSize[0],originalSize[1]);
    console.log('PASS full data workspace, chat-scoped pasted table, inert HTML-looking cells, responsive themes, and return to browser');
    await win.shell.webContents.executeJavaScript(`window.nabsun.tabs.navigate(${JSON.stringify(browserTab.id)},'nabsun://activity')`);
    await until(async()=>await win.shell.webContents.executeJavaScript('document.querySelector("#view-activity").classList.contains("active") && document.querySelector("#activity-body").textContent.includes("Journal integrity verified")'));
    assert.equal(browserTab.view.getVisible(),false);
    assert.equal(await win.shell.webContents.executeJavaScript('document.querySelector("#activity-body").scrollWidth<=document.querySelector("#activity-body").clientWidth'),true);
    await win.shell.webContents.executeJavaScript('document.querySelector("#workspace-close").click()');await until(()=>browserTab.view.getVisible());
    console.log('PASS user-entered activity address opens a verified full workspace and returns to the existing browser tab');


    const requestsBeforeSchedules = provider.requests.length;
    let slowRequest = false;
    const scheduleServer = http.createServer((request, response) => {
      if (request.url === '/slow') {
        slowRequest = true;
        return;
      }
      response.setHeader('Content-Type', 'text/html');
      response.end('<title>Scheduled task fixture</title><p>Price: $42</p>');
    });
    await new Promise<void>(resolve => scheduleServer.listen(0, '127.0.0.1', resolve));
    try {
      const address = scheduleServer.address();
      assert.ok(address && typeof address !== 'string');
      const origin = `http://127.0.0.1:${address.port}`;
      const site = win.tabs.create(origin);
      await until(() => site.wc.getURL().startsWith(origin) && !site.wc.isLoading());
      const originalPopup = Menu.prototype.popup;
      const exceptions = settings.get().trackingProtectionExceptions;
      const siteMenus: Menu[] = [];
      Menu.prototype.popup = function (this: Menu) { siteMenus.push(this); };
      try {
        settings.set({ trackingProtectionExceptions: [...exceptions, origin] });
        await until(() => win.shell.webContents.executeJavaScript('!document.querySelector("#site-controls").hidden'));
        await win.shell.webContents.executeJavaScript('document.querySelector("#site-controls").click()');
        await until(() => siteMenus.length === 1);
        assert.ok(siteMenus[0].items.some(item => item.label === 'Tracking protection paused'));
        const resume = siteMenus[0].items.find(item => item.label === 'Resume protection and reload');
        assert.ok(resume);
        resume.click();
        assert.ok(!settings.get().trackingProtectionExceptions.includes(origin));
        const cameraMenu=siteMenus[0].items.find(item=>item.label.startsWith('Camera:'));
        assert(cameraMenu?.submenu);
        const locationMenu=siteMenus[0].items.find(item=>item.label.startsWith('Location:'));
        assert(locationMenu?.submenu);
        assert(locationMenu.submenu.items.some(item=>item.label==='Open system privacy settings'));

        cameraMenu.submenu.items.find(item=>item.label==='Allow on this site')!.click();
        assert.equal(sitePermissions.decision(origin,'camera'),'allow');
        await until(()=>!site.wc.isLoading());
        const messageBox=dialog.showMessageBox;
        try {
          dialog.showMessageBox=(async()=>({response:0,checkboxChecked:false})) as typeof dialog.showMessageBox;
          await win.shell.webContents.executeJavaScript(`window.nabsun.sitePermissions.set(${JSON.stringify(origin)},'microphone','allow')`);
          assert.equal(sitePermissions.decision(origin,'microphone'),'ask','native cancellation must not grant access');
          dialog.showMessageBox=(async()=>({response:1,checkboxChecked:false})) as typeof dialog.showMessageBox;
          await win.shell.webContents.executeJavaScript(`window.nabsun.sitePermissions.set(${JSON.stringify(origin)},'microphone','allow')`);
          assert.equal(sitePermissions.decision(origin,'microphone'),'allow');
          await win.shell.webContents.executeJavaScript(`window.nabsun.sitePermissions.set(${JSON.stringify(origin)},'location','allow')`);
          assert.equal(sitePermissions.decision(origin,'location'),'allow');
          await win.shell.webContents.executeJavaScript(`window.nabsun.sitePermissions.set(${JSON.stringify(origin)},'location','block')`);
          assert.equal(sitePermissions.decision(origin,'location'),'block');

          await win.shell.webContents.executeJavaScript(`window.nabsun.sitePermissions.revoke(${JSON.stringify(origin)})`);
          assert.equal(sitePermissions.decision(origin,'camera'),'ask');
          assert.equal(sitePermissions.decision(origin,'location'),'ask');
        }finally{dialog.showMessageBox=messageBox;}
        console.log('PASS native site permission menus, Settings confirmation/cancellation, and revocation');
        console.log('PASS address-bar site controls show the current site and can restore tracking protection');
      } finally {
        Menu.prototype.popup = originalPopup;
        settings.set({ trackingProtectionExceptions: exceptions });
        win.tabs.close(site.id);
        win.tabs.activate(browserTab.id);
      }
      const ui = win.assistant.webContents;
      await ui.executeJavaScript('document.querySelector("#scheduled-task-bell").click()');
      await until(() => ui.executeJavaScript('document.querySelector("#view-scheduled-tasks").classList.contains("active")'));
      await ui.executeJavaScript(`(() => {
        document.querySelector('#scheduled-task-editor summary').click();
        const form = document.querySelector('#scheduled-task-form');
        form.elements.namedItem('name').value = 'Check a price';
        form.elements.namedItem('url').value = 'http://127.0.0.1:${address.port}/';
        form.elements.namedItem('prompt').value = 'Check the price on this scheduled page.';
        const at = new Date(Date.now() + 2000);
        form.elements.namedItem('firstAt').value = new Date(+at - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 23);
        // The native picker uses minutes. Call the same handler without waiting a full minute.
        form.dispatchEvent(new Event('submit', { cancelable: true }));
      })()`);
      const before = win.tabs.activeTabId;
      provider.finish = null;
      await until(() => provider.finish !== null);
      assert.equal(win.tabs.activeTabId, before);
      const request = provider.requests.at(-1) ?? '';
      assert.ok(request.includes('Check the price on this scheduled page.'));
      assert.ok(request.includes('Price: $42'));
      provider.finish!();
      await until(() => ui.executeJavaScript('document.querySelector("#scheduled-tasks-list").textContent.includes("Finished")'));
      const [task] = new ScheduledTasks(schedulerDeps).list();
      assert.equal(task.enabled, false);
      assert.ok(task.runs[0].chatId && sessions.load(task.runs[0].chatId));
      await until(() => ui.executeJavaScript('document.querySelector("#scheduled-task-badge").textContent === "1" && !document.querySelector("#scheduled-task-badge").hidden'));
      await ui.executeJavaScript('[...document.querySelectorAll("#scheduled-tasks-list button")].find(button => button.textContent === "Mark as read").click()');
      await until(() => ui.executeJavaScript('document.querySelector("#scheduled-task-badge").hidden'));
      assert.equal(win.tabs.activeTabId, before);
      console.log('PASS a schedule created in the UI checks its own website in the background and saves the result to chat');

      let changes = 0;
      let approval: { id: string; forceOnce?: boolean } | undefined;
      scheduledFixtureTool = defineTool({
        name: 'browser_click', description: 'Fixture website change', risk: 'write', properties: {},
      }, async () => { changes++; return 'Changed'; });
      provider.requestScheduledWrite = true;
      provider.finish = null;
      approvals.setEmitter(request => { approval = request; });
      const previous = settings.get();
      settings.set({ approvalMode: 'full', autoApprove: { safe: true, write: true, dangerous: true } });
      await ui.executeJavaScript(`window.nabsun.scheduledTasks.save(${JSON.stringify({
        name: 'Scheduled change', url: `http://127.0.0.1:${address.port}/`, prompt: 'Make a change on the scheduled page.',
        cadence: 'once', firstAt: Date.now() + 2000,
      })})`);
      await until(() => approval !== undefined || changes > 0);
      assert.equal(changes, 0);
      assert.equal(approval?.forceOnce, true);
      approvals.resolve(approval!.id, 'deny');
      await until(() => provider.finish !== null);
      provider.finish!();
      await until(() => ui.executeJavaScript('document.querySelector("#scheduled-tasks-list").textContent.includes("Could not finish")'));
      const [declined] = new ScheduledTasks(schedulerDeps).list();
      assert.equal(declined.runs[0].state, 'failed');
      assert.equal(changes, 0);
      approval = undefined;
      provider.requestScheduledWrite = true;
      provider.finish = null;
      await ui.executeJavaScript(`window.nabsun.scheduledTasks.runNow(${JSON.stringify(declined.id)})`);
      await until(() => provider.finish !== null);
      assert.equal(approval, undefined, 'a read-only preview never requests approval for a write');
      provider.finish!();
      await until(() => {
        const run = new ScheduledTasks(schedulerDeps).list().find(task => task.id === declined.id)?.runs[0];
        return run?.manual === true && run.state === 'failed';
      });
      assert.equal(changes, 0, 'a read-only preview cannot take website actions');
      console.log('PASS read-only scheduled previews reject website writes even in Full access mode');
      settings.set({ approvalMode: previous.approvalMode, autoApprove: previous.autoApprove });
      approvals.setEmitter(request => win.send(CH.agentApprovalRequest, request));
      scheduledFixtureTool = undefined;
      console.log('PASS denying a scheduled website change leaves the page alone and the run is marked incomplete');

      const requestsBeforeStop = provider.requests.length;
      await ui.executeJavaScript(`window.nabsun.scheduledTasks.save(${JSON.stringify({
        name: 'Slow page', url: `http://127.0.0.1:${address.port}/slow`, prompt: 'Read the scheduled page.',
        cadence: 'once', firstAt: Date.now() + 2000,
      })})`);
      await until(() => slowRequest);
      const [slow] = new ScheduledTasks(schedulerDeps).list();
      const stopStarted = performance.now();
      await ui.executeJavaScript(`window.nabsun.scheduledTasks.stop(${JSON.stringify(slow.id)})`);
      await until(() => ui.executeJavaScript('document.querySelector("#scheduled-tasks-list").textContent.includes("Stopped or interrupted")'));
      const stopElapsed = performance.now() - stopStarted;
      assert.ok(stopElapsed < 2000, `stopping navigation took ${stopElapsed.toFixed(0)} ms`);
      assert.equal(provider.requests.length, requestsBeforeStop);
      assert.equal(win.tabs.activeTabId, before);
      const [stopped] = new ScheduledTasks(schedulerDeps).list();
      console.log(`PASS stopping an in-flight scheduled navigation releases it in ${stopElapsed.toFixed(0)} ms without contacting the assistant`);

      const withPreview = new ScheduledTasks(schedulerDeps).list().find(task => task.id === declined.id)!;
      for (const entry of [task, withPreview, stopped]) {
        await ui.executeJavaScript(`window.nabsun.scheduledTasks.remove(${JSON.stringify(entry.id)})`);
        for (const run of entry.runs) if (run.chatId) sessions.remove(run.chatId);
      }
      provider.requests.splice(requestsBeforeSchedules);
      provider.finish = null;
      await ui.executeJavaScript('document.querySelector("#view-scheduled-tasks .back-to-chat").click()');
    } finally {
      scheduleServer.closeAllConnections();
      scheduleServer.close();
    }

    let localCheckRequested = false;
    let releaseLocalCheck!: () => void;
    const heldLocalCheck = new Promise<void>(resolve => { releaseLocalCheck = resolve; });
    ipcMain.removeHandler(CH.localModelStatus);
    ipcMain.handle(CH.localModelStatus, async () => {
      localCheckRequested = true;
      await heldLocalCheck;
      return localModelDownload.status();
    });
    try {
      const shellUI = win.shell.webContents;
      win.openWorkspace('settings');
      await until(() => localCheckRequested);
      await until(() => shellUI.executeJavaScript('!!document.querySelector("#assistant-provider")'));
      await shellUI.executeJavaScript(`
        document.querySelector('[aria-controls="settings-model"]').click();
        const key = document.querySelector('#settings-model input[type=password]');
        key.focus();
        key.value = 'unsaved fixture key';
        key.setSelectionRange(4, 4);
        key.dispatchEvent(new Event('input', { bubbles: true }));
      `);
      releaseLocalCheck();
      await delay(100);
      assert.equal(await shellUI.executeJavaScript(`(() => {
        const key = document.querySelector('#settings-model input[type=password]');
        return key.value === 'unsaved fixture key' && key === document.activeElement && key.selectionStart === 4;
      })()`), true);
      await shellUI.executeJavaScript('document.querySelector("#workspace-close").click()');
      await until(() => browserTab.view.getVisible());
      console.log('PASS assistant options load with a stalled local status check and keep the unsaved key and caret when it resolves');
    } finally {
      releaseLocalCheck();
      ipcMain.removeHandler(CH.localModelStatus);
      ipcMain.handle(CH.localModelStatus, () => localModelDownload.status());
    }

    for (const contextTokens of [8192, 32000]) {
      const fixture = { contextTokens, tools: [], vision: false };
      assert.match(shapeRequest({ ...fixture, replyLanguage: 'ru' }).system, /^Reply in Russian unless the user asks for another language/);
      assert.match(shapeRequest({ ...fixture, replyLanguage: 'ja' }).system, /^Reply in Japanese unless the user asks for another language/);
      assert.match(shapeRequest({ ...fixture, replyLanguage: 'match' }).system, /^Match the language of the user/);
    }
    const languageUI = win.shell.webContents;
    // Reopening Settings paints asynchronously. The previous hidden controls
    // still exist until then; editing them races with the new render.
    await languageUI.executeJavaScript('window.previousSettingsModel = document.querySelector("#settings-model")');
    win.openWorkspace('settings');
    await until(() => languageUI.executeJavaScript('!!document.querySelector("[aria-controls=settings-language]") && document.querySelector("#settings-model") !== window.previousSettingsModel'));
    await languageUI.executeJavaScript('delete window.previousSettingsModel');
    await languageUI.executeJavaScript(`(() => {
      document.querySelector('[aria-controls="settings-model"]').click();
      const draft = document.querySelector('#settings-model input[type=password]');
      draft.focus();
      draft.value = 'unsaved localization fixture';
      draft.setSelectionRange(5, 5);
      draft.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[aria-controls="settings-language"]').click();
    })()`);
    for (const [locale, direction, title] of [['ar', 'rtl', 'المساعد'], ['es', 'ltr', 'Asistente'], ['hi', 'ltr', 'सहायक'], ['ja', 'ltr', 'アシスタント'], ['ko', 'ltr', '어시스턴트'], ['zh-CN', 'ltr', '助手'], ['ru', 'ltr', 'Помощник'], ['en', 'ltr', 'Assistant']]) {
      await languageUI.executeJavaScript(`(() => {
        const select = document.querySelector('#settings-language select');
        select.value = ${JSON.stringify(locale)};
        select.dispatchEvent(new Event('change'));
      })()`);
      await until(() => settings.get().interfaceLanguage === locale);
      await until(() => languageUI.executeJavaScript(`document.documentElement.lang === ${JSON.stringify(locale)} &&
        document.querySelector('#workspace').dir === ${JSON.stringify(direction)} &&
        document.querySelector('#sidebar-title').textContent === ${JSON.stringify(title)} &&
        document.querySelector('.language-preview strong').textContent === ${JSON.stringify(title)} &&
        document.querySelector('#settings-language select').value === ${JSON.stringify(locale)} &&
        !document.querySelector('#settings-language select').disabled`));
      await until(() => win.assistant.webContents.executeJavaScript(`document.querySelector('#sidebar').dir === ${JSON.stringify(direction)} &&
        document.querySelector('#sidebar-title').textContent === ${JSON.stringify(title)}`));
      if (locale === 'ru') {
        assert.equal(await languageUI.executeJavaScript(`document.querySelector('#nav-back').title === 'Назад' &&
          document.querySelector('#find-input').placeholder === 'Найти на странице' &&
          document.querySelector('#settings-browsing').textContent.includes('Сделать Nabsun браузером по умолчанию') &&
          document.querySelector('#settings-appearance').textContent.includes('Цветовой режим') &&
          document.querySelector('#settings-updates').textContent.includes('Проверить обновления')`), true);
      }
      if (locale === 'es') {
        const assistantUI = win.assistant.webContents;
        const prompt = await assistantUI.executeJavaScript(`(async () => {
          await window.nabsun.savedPrompts.save('Name', 'Prompt');
          return (await window.nabsun.savedPrompts.list())[0];
        })()`);
        await assistantUI.executeJavaScript('document.querySelector("#saved-prompts-btn").click()');
        await until(() => assistantUI.executeJavaScript(`(() => {
          const edit = document.querySelector('#saved-prompt-list .saved-prompt-edit');
          return edit?.querySelector('summary').textContent === 'Editar' &&
            edit.querySelector('label:has(input)').textContent === 'Nombre' &&
            edit.querySelector('label:has(textarea)').textContent === 'Instrucción' &&
            edit.querySelector('button').textContent === 'Guardar instrucción' &&
            edit.querySelector('input').value === 'Name' && edit.querySelector('textarea').value === 'Prompt' &&
            edit.closest('article').querySelector('h3').textContent === 'Name' &&
            edit.closest('article').querySelector('p').textContent === 'Prompt';
        })()`));
        await assistantUI.executeJavaScript(`window.nabsun.savedPrompts.remove(${JSON.stringify(prompt.id)})`);
        await assistantUI.executeJavaScript('document.querySelector("#view-saved-prompts .back-to-chat").click()');
      }
      assert.equal(await languageUI.executeJavaScript(`(() => {
        const item = document.querySelector('[aria-controls=settings-language]');
        const icon = item.querySelector('svg[aria-hidden=true]');
        const label = item.querySelector('span');
        if (!icon || !label) return false;
        const mark = icon.getBoundingClientRect(), text = label.getBoundingClientRect();
        return getComputedStyle(item).direction === 'rtl' ? mark.left >= text.right : mark.right <= text.left;
      })()`), true, 'the Settings icon precedes its accessible label in the selected direction');
      assert.equal(new SettingsStore().get().interfaceLanguage, locale);
    }
    for (const preference of ['interface', 'ja', 'ru', 'match']) {
      await languageUI.executeJavaScript(`(() => {
        const replies = document.querySelector('#assistant-reply-language');
        replies.value = ${JSON.stringify(preference)};
        replies.dispatchEvent(new Event('change'));
      })()`);
      await until(() => settings.get().assistantReplyLanguage === preference);
      await until(() => languageUI.executeJavaScript('!document.querySelector("#assistant-reply-language").disabled'));
      const saved = new SettingsStore().get();
      assert.equal(saved.assistantReplyLanguage, preference);
      assert.equal(saved.interfaceLanguage, 'en');
    }
    console.log('PASS live language preview and independent Assistant reply preference');
    assert.deepEqual(await languageUI.executeJavaScript(`(() => {
      document.querySelector('[aria-controls="settings-model"]').click();
      const draft = document.querySelector('#settings-model input[type=password]');
      return { value: draft.value, caret: draft.selectionStart };
    })()`), { value: 'unsaved localization fixture', caret: 5 }, 'switching language preserves an unsaved Settings field and caret');
    console.log('PASS language switches preserve an unsaved Settings field and caret');
    await languageUI.executeJavaScript('document.querySelector("#workspace-close").click()');
    await until(() => browserTab.view.getVisible());
    console.log('PASS Settings saves interface languages and updates Assistant without reopening the app');
    const previousChat = fs.readdirSync(path.join(tmp, 'sessions'))
      .filter(file => file.endsWith('.json'))
      .map(file => sessions.load(path.basename(file, '.json')))
      .find(entry => entry?.messages.length === 0);
    assert.ok(previousChat, 'the onboarding fixture still has its empty chat');
    const actionChat = sessions.create();
    sessions.append(actionChat.id, {
      id: 'review-actions', role: 'assistant', createdAt: Date.now(), stopReason: 'user_stop',
      blocks: [
        { type: 'tool_call', id: 'typed', name: 'browser_type', input: {}, status: 'ok' },
        { type: 'tool_call', id: 'trashed', name: 'local_trash', input: {}, status: 'ok' },
        { type: 'tool_call', id: 'bookmarked', name: 'bookmark_add', input: {}, status: 'ok', risk: 'write' },
        { type: 'tool_call', id: 'custom', name: 'custom_fixture_write', input: {}, status: 'ok', risk: 'write' },
        { type: 'tool_call', id: 'mcp', name: 'mcp_team_docs_update_page', source: 'mcp:team-docs', input: {}, status: 'ok', risk: 'write' },
        { type: 'tool_call', id: 'plugin', name: 'plugin_my_plugin_export_notes', source: 'plugin:my-plugin', input: {}, status: 'ok', risk: 'dangerous' },
        { type: 'tool_call', id: 'pending', name: 'browser_click', input: {}, status: 'running' },
      ],
    });
    win.showAssistantCommand({ command: 'continue-workspace-chat', arg: actionChat.id });
    await until(() => win.assistant.webContents.executeJavaScript(
      'document.querySelector(".task-result")?.textContent.includes("Entered text on a page") === true',
    ));
    assert.equal(await win.assistant.webContents.executeJavaScript(`(() => {
      const summary = document.querySelector('.task-result').textContent;
      return summary.includes('Review the page or file') && summary.includes('Moved a file to Trash') &&
        summary.includes('Saved a bookmark') && !summary.includes('bookmark_add') &&
        summary.includes('Used update page from team-docs') && summary.includes('Used export notes from my-plugin') &&
        summary.includes('custom_fixture_write') && !summary.includes('Clicked a page control');
    })()`), true);
    assert.equal(await win.assistant.webContents.executeJavaScript(`(() => {
      const panel = document.querySelector('.task-result');
      return panel.tagName === 'DETAILS' && !panel.open && !!panel.querySelector('summary');
    })()`), true, 'action history is collapsed by default');
    await win.assistant.webContents.executeJavaScript(`document.querySelector('.task-result > summary').click()`);
    assert.equal(await win.assistant.webContents.executeJavaScript('document.querySelector(".task-result").open'), true, 'click expands action history');
    win.assistant.focus();
    win.assistant.webContents.focus();
    await win.assistant.webContents.executeJavaScript(`document.querySelector('.task-result > summary').focus()`);
    await until(() => win.assistant.webContents.executeJavaScript(`document.hasFocus() && document.activeElement.matches('.task-result > summary')`));
    win.assistant.webContents.sendInputEvent({type:'keyDown',keyCode:'Space'});
    win.assistant.webContents.sendInputEvent({type:'keyUp',keyCode:'Space'});
    await until(() => win.assistant.webContents.executeJavaScript('!document.querySelector(".task-result").open'));
    console.log('PASS action history defaults collapsed, expands on click, collapses by keyboard, and retains completed/unfinished details');
    win.showAssistantCommand({ command: 'continue-workspace-chat', arg: previousChat.id });
    await until(() => win.assistant.webContents.executeJavaScript('document.querySelectorAll("[data-starter]").length === 4'));
    sessions.remove(actionChat.id);

    assert.equal(await win.shell.webContents.executeJavaScript('document.querySelector("#developer-tools-btn") === null'), true, 'everyday toolbar does not expose developer controls');
    const availablePageWidth = () => Math.round(win.contentBounds.width / browserTab.wc.getZoomFactor());
    const fullWidth = async () => Math.abs(await browserTab.wc.executeJavaScript('innerWidth') - availablePageWidth()) <= 1;
    const backgroundThrottling = browserTab.wc.getBackgroundThrottling();
    const hasInspector = () => {
      const contents = browserTab.wc.devToolsWebContents;
      return !!contents && !contents.isDestroyed() && contents.getURL().startsWith('devtools://');
    };
    await win.shell.webContents.executeJavaScript('window.nabsun.window.pageDevTools("toggle")');
    await until(hasInspector);
    assert.equal(win.shell.webContents.isDevToolsOpened(), false, 'developer shortcut targets the page, not browser UI');
    await until(async () => await browserTab.wc.executeJavaScript('innerWidth') < availablePageWidth());
    const inspector = browserTab.wc.devToolsWebContents!;
    const dock = win.window.contentView.children.find(view =>
      'webContents' in view && view.webContents === inspector);
    assert.ok(dock, 'the DevTools frontend is docked beside the page');
    const otherTab = win.tabs.create('about:blank');
    await until(() => !dock.getVisible());
    assert.equal(otherTab.view.getBounds().width, win.contentBounds.width);
    win.tabs.close(otherTab.id);
    win.tabs.activate(browserTab.id);
    await until(() => dock.getVisible());
    win.tabs.pageDevTools('detach');
    try {
      await until(fullWidth);
    } catch {
      throw Error(`Detached inspector left the viewport at ${await browserTab.wc.executeJavaScript('innerWidth')}/${availablePageWidth()} (view ${browserTab.view.getBounds().width}px)`);
    }
    assert.equal(browserTab.wc.devToolsWebContents, inspector, 'detaching preserves the active inspector session');
    assert.ok(!win.window.contentView.children.includes(dock));
    const detached = BaseWindow.getAllWindows().find(window => window.contentView.children.includes(dock));
    assert.ok(detached, 'the same inspector is visible in its own window');
    detached.close();
    await until(() => inspector.isDestroyed() && detached.isDestroyed());
    await until(fullWidth);
    assert.equal(browserTab.wc.getBackgroundThrottling(), backgroundThrottling);
    // Closing detached DevTools may leave focus on the assistant or chrome.
    win.window.focus();
    browserTab.wc.focus();
    browserTab.wc.sendInputEvent({ type: 'keyDown', keyCode: 'F12' });
    browserTab.wc.sendInputEvent({ type: 'keyUp', keyCode: 'F12' });
    await until(hasInspector);
    await until(async () => !(await fullWidth()));
    win.tabs.pageDevTools('toggle');
    await until(() => !hasInspector());
    await until(fullWidth);
    win.window.focus();
    browserTab.wc.focus();
    browserTab.wc.sendInputEvent({ type: 'keyDown', keyCode: 'I', modifiers: process.platform === 'darwin' ? ['meta', 'alt'] : ['control', 'shift'] });
    browserTab.wc.sendInputEvent({ type: 'keyUp', keyCode: 'I', modifiers: process.platform === 'darwin' ? ['meta', 'alt'] : ['control', 'shift'] });
    await until(hasInspector);
    win.tabs.pageDevTools('toggle');
    await until(() => !hasInspector());
    win.tabs.inspectPageElement(browserTab, 10, 10);
    await until(hasInspector);
    await until(async () => !(await fullWidth()));
    win.tabs.pageDevTools('toggle');
    await until(() => !hasInspector());
    await until(fullWidth);
    const inspectorUrl = 'data:text/html,<title>Inspector fixture</title>';
    const inspectorTab = win.tabs.create(inspectorUrl);
    await until(() => inspectorTab.wc.getTitle() === 'Inspector fixture' && !inspectorTab.wc.isLoading());
    win.tabs.pageDevTools('detach');
    await until(() => !!inspectorTab.wc.devToolsWebContents?.getURL().startsWith('devtools://'));
    const closingInspector = inspectorTab.wc.devToolsWebContents!;
    win.tabs.close(inspectorTab.id);
    await until(() => closingInspector.isDestroyed());
    win.tabs.activate(browserTab.id);
    console.log('PASS page DevTools preserves the inspector when detached, restores the viewport, keeps shortcuts and Inspect Element, and closes with its tab');
    await win.assistant.webContents.executeJavaScript('document.querySelector("#settings-btn").click()');
    await until(() => win.shell.webContents.executeJavaScript('!!document.querySelector("#settings-overview")'));
    await until(() => /^nabsun:\/\/settings\/?$/.test(win.tabs.active?.url ?? ''));
    const settingsTab = win.tabs.active!;
    assert.notEqual(settingsTab.id, browserTab.id);
    const signInTab = win.tabs.create('about:blank', { background: true });
    assert.equal(win.tabs.activeTabId, settingsTab.id, 'the background sign-in tab keeps Settings selected');
    await win.shell.webContents.executeJavaScript(`window.nabsun.tabs.activate(${JSON.stringify(signInTab.id)})`);
    await until(() => signInTab.view.getVisible());
    await win.shell.webContents.executeJavaScript(`window.nabsun.tabs.activate(${JSON.stringify(settingsTab.id)})`);
    await until(() => win.shell.webContents.executeJavaScript('document.querySelector("#view-settings").classList.contains("active")'));
    assert.equal(win.tabs.activeTabId, settingsTab.id);
    win.tabs.close(signInTab.id);
    console.log('PASS Settings has its own tab and returns after switching to another tab');
    assert.equal(browserTab.view.getVisible(), false, 'native page is hidden behind settings');
    assert.equal(win.assistant.view.getVisible(), false, 'attached assistant does not cover settings');
    const settingsUI = () => win.shell.webContents;
    const layout = await settingsUI().executeJavaScript(`(() => {
      const root = document.querySelector('#workspace');
      const rail = document.querySelector('.settings-rail');
      const cards = document.querySelectorAll('.settings-card');
      return { width: root.getBoundingClientRect().width, window: innerWidth, categories: rail.querySelectorAll('button').length, cards: cards.length };
    })()`);
    assert.equal(layout.width, layout.window, 'settings uses the full browser content width');
    assert.equal(await settingsUI().executeJavaScript(`(() => {
      const resizer = document.querySelector('#sidebar-resizer');
      resizer.classList.add('dragging');
      const hidden = getComputedStyle(resizer).display === 'none';
      resizer.classList.remove('dragging');
      return hidden;
    })()`), true, 'the highlighted assistant divider stays hidden over full-width Settings');
    assert.equal(layout.categories, 12);
    assert.equal(layout.cards, 2, 'getting started keeps only the two essential choices');
    win.send(CH.overlayCommand, { command: 'open-clear-data' });
    await until(() => settingsUI().executeJavaScript('!document.querySelector("#settings-browsing")?.hidden'));
    assert.equal(win.assistant.view.getVisible(), false, 'clear-data command stays in the browser workspace');
    await settingsUI().executeJavaScript(`(() => {
      const input = document.querySelector('.settings-rail input');
      input.value = 'privacy'; input.dispatchEvent(new Event('input'));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    })()`);
    assert.equal(await settingsUI().executeJavaScript('document.querySelector("#settings-assistant").hidden'), false);
    const visionBefore = settings.get().vision;
    const screenshotSwitch = '#settings-assistant [aria-label="Let the assistant see screenshots"]';
    await settingsUI().executeJavaScript(`document.querySelector(${JSON.stringify(screenshotSwitch)}).focus()`);
    settingsUI().sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
    settingsUI().sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
    await until(() => settings.get().vision !== visionBefore);
    assert.equal(await settingsUI().executeJavaScript(`getComputedStyle(document.querySelector(${JSON.stringify(screenshotSwitch)})).appearance`), 'none');
    settings.set({ vision: visionBefore });
    console.log('PASS styled settings switches remain keyboard operable and persist changes');
    await settingsUI().executeJavaScript(`(() => {
      const search = document.querySelector('.settings-rail input');
      search.value = '';
      search.dispatchEvent(new Event('input'));
      document.querySelector('[aria-controls="settings-appearance"]').click();
      const size = document.querySelector('#default-page-zoom');
      size.value = '125';
      size.dispatchEvent(new Event('change'));
    })()`);
    await until(() => new SettingsStore().get().defaultPageZoom === 125);
    await until(() => settingsUI().executeJavaScript('!document.querySelector("#default-page-zoom").disabled'));
    await settingsUI().executeJavaScript(`(() => {
      const size = document.querySelector('#default-page-zoom');
      size.value = '100';
      size.dispatchEvent(new Event('change'));
      document.querySelector('[aria-controls="settings-browsing"]').click();
    })()`);
    await until(() => settings.get().defaultPageZoom === 100);
    console.log('PASS Appearance saves the default page zoom');
    const importedProfile = path.join(tmp, 'profile-import-ui');
    fs.mkdirSync(importedProfile);
    const importedUrl = 'https://profile-import.example/';
    fs.writeFileSync(path.join(importedProfile, 'Bookmarks'), JSON.stringify({ roots: {
      bookmark_bar: { type: 'folder', name: 'Favorites', children: [{ type: 'url', name: 'Imported profile', url: importedUrl }] },
    } }));
    ipcMain.removeHandler(CH.browserImportProfiles);
    const profiles = [{ id: 'test', browser: 'Chrome', name: 'Personal' }];
    ipcMain.handle(CH.browserImportProfiles, () => profiles);
    const pickProfile = dialog.showOpenDialog;
    const importLogins = passwords.importLogins;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [importedProfile] });
    try {
      const clickImport = (id: string) => settingsUI().executeJavaScript(`document.getElementById('${id}').click()`);
      const openImport = async () => {
        await clickImport('open-browser-import');
        await until(() => settingsUI().executeJavaScript(`document.querySelector('#browser-import[open] fieldset')?.hidden === false`));
      };
      await settingsUI().executeJavaScript(`document.querySelector('[aria-controls="settings-overview"]').click()`);
      await openImport();
      assert.ok(await settingsUI().executeJavaScript(`document.querySelector('#import-sources input').checked &&
        !document.querySelector('#import-start').disabled && !document.querySelector('#import-more').open`));
      const artifacts = path.resolve(__dirname, '../../../.review-artifacts');
      fs.mkdirSync(artifacts, { recursive: true });
      fs.writeFileSync(path.join(artifacts, 'import-guide.png'), (await settingsUI().capturePage()).toPNG());
      await clickImport('import-close');
      profiles.push({ id: 'other', browser: 'Edge', name: 'Work' });
      await openImport();
      assert.ok(await settingsUI().executeJavaScript(`document.querySelector('#import-start').disabled`));
      await settingsUI().executeJavaScript(`document.querySelectorAll('#import-sources input')[1].click()`);
      assert.ok(await settingsUI().executeJavaScript(`!document.querySelector('#import-start').disabled`));
      await clickImport('import-close');
      profiles.length = 0;
      await openImport();
      assert.ok(await settingsUI().executeJavaScript(`document.querySelector('#import-options').hidden && document.querySelector('#import-more').open`));
      await clickImport('import-folder');
      await settingsUI().executeJavaScript(`document.querySelector('#import-choices input[value=history]').click()`);
      await clickImport('import-start');
      await until(() => history.isBookmarked(importedUrl));
      await until(() => settingsUI().executeJavaScript(`document.querySelector('#import-counts').textContent.includes('Bookmarks imported: 1')`));
      history.removeBookmark(history.bookmarks().find(bookmark => bookmark.url === importedUrl)!.id);
      console.log('PASS Settings imports from the chosen browser profile through the native folder picker');
      const html = path.join(tmp, 'favorites.html');
      fs.writeFileSync(html, '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p><DT><A HREF="https://favorite.example/">Favorite</A></DL>');
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [html] });
      await clickImport('import-back');
      await clickImport('import-html');
      await clickImport('import-bookmarks-html');
      await until(() => history.isBookmarked('https://favorite.example/'));
      history.removeBookmark(history.bookmarks().find(bookmark => bookmark.url === 'https://favorite.example/')!.id);
      const csv = path.join(tmp, 'test-passwords.csv');
      fs.writeFileSync(csv, 'url,username,password\nhttps://example.org,user,fixture\ninvalid,user,ignored');
      passwords.importLogins = entries => ({ added: entries.length, duplicates: 0, conflicts: 0 });
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [csv] });
      await until(() => settingsUI().executeJavaScript(`!document.querySelector('#import-results').hidden`));
      await clickImport('import-next');
      await clickImport('import-passwords-csv');
      const summary = () => settingsUI().executeJavaScript(`document.querySelector('#import-results').innerText`) as Promise<string>;
      await until(async () => (await summary()).includes('Passwords added: 1'));
      const combined = await summary();
      assert.match(combined, /Bookmarks imported: 1/);
      assert.match(combined, /Invalid rows skipped: 1/);
      assert.doesNotMatch(combined, /Saved workspaces|delete/i);
      await clickImport('import-back');
      await clickImport('import-passwords');
      passwords.importLogins = () => ({ added: 0, duplicates: 0, conflicts: 1 });
      await clickImport('import-passwords-csv');
      await until(async () => (await summary()).includes('Passwords added: 0'));
      const skipped = await summary();
      assert.match(skipped, /Different passwords for the same login skipped: 1/);
      assert.doesNotMatch(skipped, /Bookmarks imported|delete/i);
      console.log('PASS Import summaries preserve browser results and protect skipped passwords');
      dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
      await clickImport('import-back');
      await clickImport('import-passwords');
      await clickImport('import-passwords-csv');
      await until(() => settingsUI().executeJavaScript(`!document.querySelector('#import-passwords-csv').matches(':disabled') &&
        !document.querySelector('#import-guide').hidden && !document.querySelector('#import-status').textContent`));
      await clickImport('import-close');
      console.log('PASS Settings imports HTML favorites, reports CSV results and handles cancellation');
    } finally {
      passwords.importLogins = importLogins;
      dialog.showOpenDialog = pickProfile;
    }
    await settingsUI().executeJavaScript(`(() => {
      const input = document.querySelector('.settings-rail input');
      input.value = ''; input.dispatchEvent(new Event('input'));
      document.querySelector('[aria-controls="settings-overview"]').click();
    })()`);
    const artifacts = path.resolve(__dirname, '../../../.review-artifacts');
    fs.mkdirSync(artifacts, { recursive: true });
    await delay(150);
    const visibleSettings = await settingsUI().executeJavaScript(`(() => {
      const rail = document.querySelector('.settings-rail').getBoundingClientRect();
      const card = document.querySelector('.settings-card').getBoundingClientRect();
      return { rail: rail.height, card: card.height, active: document.querySelector('#view-settings').className };
    })()`);
    assert.ok(visibleSettings.rail > 100 && visibleSettings.card > 50, JSON.stringify(visibleSettings));
    fs.writeFileSync(path.join(artifacts, 'settings-workspace.png'), (await settingsUI().capturePage()).toPNG());
    await until(() => settingsUI().executeJavaScript('!!document.querySelector("#settings-integrations") && !!document.querySelector("#settings-advanced")'));
    for (const [width, height] of [[900, 600], [1680, 950]]) {
      win.window.setContentSize(width, height);
      await delay(50);
      for (const theme of ['light', 'dark']) {
        await settingsUI().executeJavaScript(`document.documentElement.dataset.theme = '${theme}'`);
        for (const category of ['overview', 'model', 'appearance', 'assistant', 'browsing', 'integrations', 'updates', 'advanced']) {
          const fits = await settingsUI().executeJavaScript(`(() => {
            document.querySelector('[aria-controls="settings-${category}"]').click();
            const panel = document.querySelector('#settings-${category}');
            const content = document.querySelector('.settings-content');
            return !panel.hidden && panel.getBoundingClientRect().height > 0 && content.scrollWidth <= content.clientWidth;
          })()`);
          assert.ok(fits, `${category} fits ${width}x${height} ${theme}`);
        }
      }
    }
    await settingsUI().executeJavaScript(`document.documentElement.dataset.theme = 'light'; document.querySelector('[aria-controls="settings-overview"]').click()`);
    console.log('PASS all settings categories fit small/large windows in light/dark mode');
    await settingsUI().executeJavaScript('document.querySelector(".setup-banner").click()');
    await until(() => settingsUI().executeJavaScript('document.querySelector("#view-onboarding").classList.contains("active")'));
    assert.equal(await settingsUI().executeJavaScript('!!document.querySelector(".welcome-illustration[role=img]")'), true);
    win.window.setContentSize(900, 600);
    await delay(100);
    assert.equal(await settingsUI().executeJavaScript(`(() => {
      const skip = document.querySelector('[data-model-action=skip]').getBoundingClientRect();
      return skip.top >= 0 && skip.bottom <= innerHeight;
    })()`), true, 'first-use choices are visible without scrolling on a small browser window');
    win.window.setContentSize(1680, 950);
    await delay(150);
    fs.writeFileSync(path.join(artifacts, 'settings-welcome.png'), (await settingsUI().capturePage()).toPNG());
    for (const step of [1, 2]) {
      await settingsUI().executeJavaScript(`document.querySelector('[data-guide-step="${step}"]').click()`);
      await delay(80);
      fs.writeFileSync(path.join(artifacts, `getting-started-${step}.png`), (await settingsUI().capturePage()).toPNG());
    }
    await settingsUI().executeJavaScript('document.querySelector("#guide-tab-0").click()');

    await settingsUI().executeJavaScript('document.querySelector("[data-model-action=local]").click()');
    await until(() => browserTab.view.getVisible());
    await until(() => win.assistant.webContents.executeJavaScript('document.querySelector("#prompt").value === "What can you help me do in this browser?"'));
    assert.equal(provider.requests.length, 0, 'setup prefills a prompt without sending it');
    assert.equal(settings.get().provider, 'local', 'setup selects the built-in provider');
    settings.set({ provider: 'anthropic' });
    await win.assistant.webContents.executeJavaScript('document.querySelector("#prompt").value = ""');
    assert.equal(win.assistant.view.getVisible(), true, 'return restores attached assistant');
    assert.equal(win.tabs.activeTabId, browserTab.id, 'settings preserves the active tab');
    console.log('PASS full settings workspace, category search, visual setup, and return preserve browser state');
    win.openWorkspace('settings');
    await until(() => settingsUI().executeJavaScript('!!document.querySelector("#settings-overview")'));
    assert.equal(await settingsUI().executeJavaScript(`(() => {
      const status = document.querySelector('#settings-overview [role="status"]');
      return status.textContent.includes('Setup needed') && !/anthropic|claude/i.test(status.textContent);
    })()`), true, 'readiness explains missing setup without exposing a provider name');
    win.send(CH.overlayCommand, { command: 'reveal-settings', arg: 'about' });
    await until(() => settingsUI().executeJavaScript('document.querySelector(\'#settings-about\')?.hidden === false'));
    await until(() => settingsUI().executeJavaScript('document.querySelector("#settings-about .about-icon")?.naturalWidth === 92'));
    assert.equal(await settingsUI().executeJavaScript(`(() => {
      const panel = document.querySelector('#settings-about');
      const nav = document.querySelector('[aria-controls="settings-about"]');
      return nav.getAttribute('aria-current') === 'page' &&
        panel.querySelector('.about-version').textContent.startsWith('Version ') &&
        panel.querySelector('.about-icon')?.naturalWidth > 0 &&
        panel.textContent.includes('Help & debugging');
    })()`), true, 'About Nabsun opens in Settings with a version and a diagnostics entry');
    const tabCountBeforeDiagnostics = win.tabs.all.length;
    await settingsUI().executeJavaScript('document.querySelector("#settings-about summary").click()');
    await until(() => settingsUI().executeJavaScript('document.querySelector("#settings-about .about-diagnostics dt")?.textContent === "Chromium"'));
    assert.equal(win.tabs.all.length, tabCountBeforeDiagnostics, 'technical details stay inside Settings');
    await settingsUI().executeJavaScript(`[...document.querySelectorAll('#settings-about button')].find(button => button.textContent === 'View assistant activity').click()`);
    await until(() => settingsUI().executeJavaScript(`!document.querySelector('#settings-activity').hidden && document.querySelector('.settings-activity').textContent.includes('Journal integrity verified.')`));
    await settingsUI().executeJavaScript(`document.querySelector('#settings-activity button').click()`);
    await settingsUI().executeJavaScript(`[...document.querySelectorAll('#settings-about button')].find(button => button.textContent === 'Send feedback').click()`);
    assert.equal(await settingsUI().executeJavaScript(`(() => {
      const feedback = document.querySelector('#settings-feedback');
      const diagnostics = feedback.querySelector('[aria-label="Include app version and operating system"]');
      const lastCategory = [...document.querySelectorAll('.settings-rail button')].at(-1);
      return !feedback.hidden && feedback.querySelector('input[type=email]')?.maxLength === 254 &&
        diagnostics.checked && lastCategory.textContent === 'About Nabsun';
    })()`), true);
    const fetchBeforeFeedback = globalThis.fetch;
    const submittedFeedback: unknown[] = [];
    globalThis.fetch = async (url, init) => {
      if (String(url) !== 'https://nabsun.com/api/feedback') return fetchBeforeFeedback(url, init);
      submittedFeedback.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: submittedFeedback.length > 1 });
    };
    try {
      await settingsUI().executeJavaScript(`(() => {
        const form = document.querySelector('#settings-feedback form');
        const message = form.querySelector('textarea');
        message.value = 'Fixture feedback';
        message.dispatchEvent(new Event('input'));
        form.requestSubmit();
      })()`);
      await until(() => settingsUI().executeJavaScript(`document.querySelector('#settings-feedback [role=status]').textContent.includes('confirm delivery')`));
      assert.equal(await settingsUI().executeJavaScript(`document.querySelector('#settings-feedback textarea').value`), 'Fixture feedback');
      assert.deepEqual(submittedFeedback[0], {
        category: 'bug', message: 'Fixture feedback', email: '',
        diagnostics: { version: app.getVersion(), platform: process.platform },
      });
      await settingsUI().executeJavaScript(`(() => {
        const form = document.querySelector('#settings-feedback form');
        form.querySelector('input[type=checkbox]').click();
        form.requestSubmit();
      })()`);
      await until(() => settingsUI().executeJavaScript(`document.querySelector('#settings-feedback [role=status]').textContent.includes('was sent')`));
      assert.deepEqual(submittedFeedback[1], { category: 'bug', message: 'Fixture feedback', email: '' });
      assert.equal(await settingsUI().executeJavaScript(`document.querySelector('#settings-feedback textarea').value`), '');
    } finally {
      globalThis.fetch = fetchBeforeFeedback;
    }
    await settingsUI().executeJavaScript(`document.querySelector('#settings-feedback button').click()`);
    assert.equal(await settingsUI().executeJavaScript(`document.querySelector('#settings-about').hidden`), false);
    assert.equal(win.tabs.all.length, tabCountBeforeDiagnostics, 'activity and feedback stay inside Settings');
    await settingsUI().executeJavaScript(`(() => {
      const body = document.querySelector('#settings-body');
      body.dispatchEvent(new CustomEvent('settings:reveal', { detail: 'assistant' }));
      const access = [...body.querySelectorAll('summary')].find(summary => summary.textContent === 'Shared folders and chat permissions');
      access.click();
    })()`);
    await until(() => settingsUI().executeJavaScript(`[...document.querySelectorAll('#settings-assistant select option')].some(option => option.textContent === 'Choose a chat')`));
    await until(() => settingsUI().executeJavaScript(`[...document.querySelectorAll('#settings-integrations summary')].some(summary => summary.textContent === 'Add an MCP server') &&
      [...document.querySelectorAll('#settings-integrations summary')].some(summary => summary.textContent === 'Advanced JSON configuration')`));
    win.send(CH.overlayCommand, { command: 'open-clear-data' });
    await until(() => settingsUI().executeJavaScript('!!document.querySelector("#clear-data-block")'));
    assert.equal(await settingsUI().executeJavaScript(`(() => {
      const choices = document.querySelector('#clear-data-block');
      const button = choices.parentElement.querySelector('button');
      const bookmark = [...choices.querySelectorAll('label')].find(label => label.textContent === 'Bookmarks').querySelector('input');
      button.click();
      if (button.textContent !== 'Click again to confirm') return false;
      bookmark.click();
      if (button.textContent !== 'Clear now') return false;
      button.click();
      const rearmed = button.textContent === 'Click again to confirm';
      bookmark.click();
      return rearmed && button.textContent === 'Clear now';
    })()`), true, 'changing categories requires fresh confirmation before clearing data');
    const desk = win.tabs.create('nabsun://desk?view=notes', { background: true });
    await until(() => desk.wc.getURL().includes('view=notes') && !desk.wc.isLoading());
    await desk.wc.executeJavaScript(`(() => {
      localStorage.setItem('nabsun.scratchpad', 'Keep this note');
      localStorage.setItem('nabsun.todo', JSON.stringify([{ id:'fixture', text:'Keep this task', done:false }]));
    })()`);
    const cookieUrl = 'https://example.test/';
    await desk.wc.session.cookies.set({ url: cookieUrl, name: 'clear-fixture', value: 'yes' });
    await settingsUI().executeJavaScript('window.nabsun.data.clear({cookies:true})');
    assert.equal((await desk.wc.session.cookies.get({ url: cookieUrl, name: 'clear-fixture' })).length, 0);
    await desk.wc.loadURL('nabsun://desk?view=notes');
    assert.equal(await desk.wc.executeJavaScript(`document.querySelector('#notes').value === 'Keep this note' &&
      JSON.parse(localStorage.getItem('nabsun.todo'))[0].text === 'Keep this task'`), true);
    win.tabs.close(desk.id);
    console.log('PASS clearing website data keeps offline notes and tasks');
    win.closeWorkspace();
    await until(() => settingsUI().executeJavaScript('document.querySelector("#workspace").hidden'));
    await win.assistant.webContents.executeJavaScript('document.querySelector("#assistants-btn").click()');
    await until(() => settingsUI().executeJavaScript(`(() => {
      const panel=document.querySelector('#settings-model');
      return !document.querySelector('#workspace').hidden && panel && !panel.hidden && document.activeElement?.id==='assistant-choice-settings';
    })()`));
    await until(() => settingsUI().executeJavaScript('document.querySelector(".assistant-connections")?.textContent.includes("Account connections")'));
    assert.equal(await settingsUI().executeJavaScript('document.querySelector("#view-assistants") === null'), true, 'assistant management has no duplicate sidebar page');
    fs.writeFileSync(path.join(artifacts, 'settings-assistant-choice.png'), (await settingsUI().capturePage()).toPNG());
    win.closeWorkspace(); win.toggleSidebar(true);
    await until(() => win.assistant.view.getVisible());
    console.log('PASS Choose assistant opens the focused full Settings category with account connections');
    await win.assistant.webContents.executeJavaScript('document.querySelector("#prompt").value="Existing draft";document.querySelector("#voice-toggle").click()');
    await delay(80);
    assert.equal(await win.assistant.webContents.executeJavaScript('!document.querySelector("#voice-toggle").hidden && !document.querySelector("#voice-toggle").disabled'), true);
    assert.equal(voiceDirectStart, true, 'mic click starts English dictation without an app confirmation');
    assert.equal(voiceCalls, 0, 'starting dictation does not transcribe or submit a draft');
    assert.equal(await win.assistant.webContents.executeJavaScript('document.querySelector("#prompt").value'), 'Existing draft');
    await win.assistant.webContents.executeJavaScript('document.querySelector("#voice-close").click();document.querySelector("#prompt").value=""');
    console.log('PASS Whisper dictation starts directly in English and preserves the draft');
    win.openWorkspace('settings');
    win.toggleSidebar(true);
    await until(() => settingsUI().executeJavaScript('document.querySelector("#workspace").hidden'));
    assert.equal(win.assistant.view.getVisible(), true, 'approval requests can reveal the assistant');
    await win.assistant.webContents.executeJavaScript('document.querySelector("#assistant-detach").click()');
    await until(() => win.assistant.isVisible());
    assert.equal(sessionCount(), 1, 'only the assistant creates a chat');
    assert.equal(win.contentBounds.width, win.window.getContentSize()[0], 'browser retains its full width');
    assert.equal(await win.assistant.webContents.executeJavaScript('getComputedStyle(document.querySelector("#topchrome")).display'), 'none');
    console.log('PASS separate assistant window and full-width browser');

    const welcomeUI=win.assistant.webContents;
    const welcomeTheme=await welcomeUI.executeJavaScript('document.documentElement.getAttribute("data-theme")');
    for(const theme of ['light','dark']) {
      await welcomeUI.executeJavaScript(`document.documentElement.dataset.theme=${JSON.stringify(theme)}`);
      for(const [width,zoom] of [[560,1],[380,1],[560,2]]) {
        win.assistant.setSize(width,820);welcomeUI.setZoomFactor(zoom);await delay(150);
        const layout=await welcomeUI.executeJavaScript(`(() => {
          const cards=[...document.querySelectorAll('[data-starter]')];
          const input=document.querySelector('#prompt').getBoundingClientRect();
          const send=document.querySelector('#send').getBoundingClientRect();
          const bounds=document.querySelector('#transcript').getBoundingClientRect();
          return {count:cards.length,overflow:document.documentElement.scrollWidth>innerWidth,
            cardsFit:cards.every(card=>{const r=card.getBoundingClientRect();return r.left>=bounds.left&&r.right<=bounds.right}),
            composerFits:input.left>=0&&input.right<=innerWidth&&send.right<=innerWidth&&send.bottom<=innerHeight};
        })()`);
        assert.equal(layout.count,4);assert.equal(layout.overflow,false,JSON.stringify({theme,width,zoom,layout}));
        assert.ok(layout.cardsFit&&layout.composerFits,JSON.stringify({theme,width,zoom,layout}));
        if(zoom===1)fs.writeFileSync(path.join(artifacts,`chat-welcome-${theme}-${width}.png`),(await welcomeUI.capturePage()).toPNG());
      }
    }
    welcomeUI.setZoomFactor(1);win.assistant.setSize(560,820);
    await welcomeUI.executeJavaScript(`document.documentElement.${welcomeTheme?'setAttribute("data-theme",'+JSON.stringify(welcomeTheme)+')':'removeAttribute("data-theme")'}`);
    for(const id of ['research','action','files','summary']) {
      await welcomeUI.executeJavaScript(`document.querySelector('[data-starter="${id}"]').click()`);
      const draft=await welcomeUI.executeJavaScript('document.querySelector("#prompt").value');
      assert.ok(draft.length>30);assert.equal(provider.requests.length,0,'task cards only fill a draft');
      assert.equal(await welcomeUI.executeJavaScript('document.activeElement===document.querySelector("#prompt")'),true);
      assert.equal(await welcomeUI.executeJavaScript('document.querySelectorAll("[data-starter][aria-pressed=true]").length'),1);
    }
    const imeConfirmation = await welcomeUI.executeJavaScript(`(() => {
      const prompt = document.querySelector('#prompt');
      prompt.value = '日本語の入力';
      const events = [
        new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }),
        new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true }),
      ];
      for (const event of events) prompt.dispatchEvent(event);
      return prompt.value === '日本語の入力' && events.every(event => !event.defaultPrevented);
    })()`);
    assert.equal(imeConfirmation, true, 'IME Enter confirms text without sending the draft');
    assert.equal(provider.requests.length, 0);
    console.log('PASS composing Enter preserves the chat draft without sending');
    console.log('PASS action-focused welcome and composer fit light/dark, narrow windows and 200% zoom; all four cards prefill without executing');
    await win.assistant.webContents.executeJavaScript('document.querySelector("[data-starter=summary]").click()');
    assert.equal(await win.assistant.webContents.executeJavaScript('document.querySelector("#prompt").value'), 'Summarize this page in three short bullet points.');
    assert.equal(provider.requests.length, 0, 'starter questions never send a request automatically');
    await win.assistant.webContents.executeJavaScript('document.querySelector("#prompt").value = ""');
    await win.assistant.webContents.executeJavaScript('document.querySelector("#assistant-menu summary").click()');
    assert.equal(await win.assistant.webContents.executeJavaScript('document.querySelector("#assistant-menu").open'), true);
    const compactHeader = await win.assistant.webContents.executeJavaScript(`(() => {
      const head = document.querySelector('#sidebar-head').getBoundingClientRect();
      const options = document.querySelector('.assistant-options').getBoundingClientRect();
      return { height: head.height, hasZoomButtons: !!document.querySelector('#assistant-zoom'), fits: options.left >= 0 && options.right <= innerWidth };
    })()`);
    assert.ok(compactHeader.height < 55, JSON.stringify(compactHeader));
    assert.ok(!compactHeader.hasZoomButtons && compactHeader.fits);
    for (const zoom of [0.75, 2]) {
      win.assistant.webContents.setZoomFactor(zoom);
      const fits = await win.assistant.webContents.executeJavaScript(`(() => {
        const menu = document.querySelector('.assistant-options').getBoundingClientRect();
        const head = document.querySelector('.assistant-titlebar');
        return menu.left >= 0 && menu.right <= innerWidth && head.scrollWidth <= head.clientWidth;
      })()`);
      assert.ok(fits, `assistant header and menu fit at ${zoom * 100}% zoom`);
    }
    win.assistant.webContents.setZoomFactor(1);
    await win.assistant.webContents.executeJavaScript('document.querySelector("#assistant-menu summary").focus()');
    win.assistant.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    win.assistant.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await until(() => win.assistant.webContents.executeJavaScript('!document.querySelector("#assistant-menu").open'));
    await delay(150);
    fs.writeFileSync(path.join(artifacts, 'assistant-clean-header.png'), (await win.assistant.webContents.capturePage()).toPNG());
    console.log('PASS compact assistant header keeps tools in a keyboard-dismissible overflow menu');
    await win.assistant.webContents.executeJavaScript('document.querySelector(".starter-tour").click()');
    await until(() => win.shell.webContents.executeJavaScript('document.querySelector("#view-onboarding").classList.contains("active")'));
    await win.shell.webContents.executeJavaScript('document.querySelector("[data-model-action=skip]").click()');
    await until(() => win.shell.webContents.executeJavaScript('document.querySelector("#workspace").hidden'));
    await until(() => !win.state.sidebarOpen);
    assert.equal(settings.get().provider, 'anthropic', 'skipping setup preserves the selected provider');
    assert.equal(win.assistant.isVisible(), false);
    console.log('PASS first-use examples require Send and Just browse hides the assistant');
    win.toggleSidebar(true);
    await until(() => win.assistant.isVisible());
    await win.assistant.webContents.executeJavaScript('document.querySelector(".starter-tour").click()');
    await until(() => win.shell.webContents.executeJavaScript('document.querySelector("#view-onboarding").classList.contains("active")'));
    const draft = await win.shell.webContents.executeJavaScript(`(() => {
      document.querySelector('#guide-tab-1').click();
      document.querySelector('[data-guide-example="2"]').click();
      const prompt = document.querySelector('#guide-prompt').textContent;
      document.querySelector('[data-action=example]').click();
      return prompt;
    })()`);
    await until(() => win.assistant.webContents.executeJavaScript(`document.querySelector('#prompt').value === ${JSON.stringify(draft)}`));
    assert.equal(settings.get().provider, 'anthropic');
    assert.equal(provider.requests.length, 0, 'guide examples never send a task automatically');
    assert.equal(await win.shell.webContents.executeJavaScript('document.querySelector("#workspace").hidden'), true);
    console.log('PASS task guide opens the chosen draft with the current assistant without running it');


    const zoomModifiers: Electron.KeyboardInputEvent['modifiers'] = process.platform === 'darwin' ? ['meta'] : ['control'];
    const assistantZoomKey = (keyCode: string) => {
      win.assistant.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers: zoomModifiers });
      win.assistant.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers: zoomModifiers });
    };
    await win.assistant.webContents.executeJavaScript('document.querySelector("#prompt").value = "Preserved draft"; document.querySelector("#prompt").focus()');
    assistantZoomKey('=');
    await until(() => settings.get().assistantZoom === 1.1);
    const assistantContentsId = win.assistant.webContents.id;
    await win.assistant.webContents.executeJavaScript('document.querySelector("#assistant-detach").click()');
    await until(() => !settings.get().assistantDetached);
    assert.equal(win.assistant.isVisible(), false);
    assert.equal(win.window.contentView.children.includes(win.assistant.view), true);
    assert.equal(win.contentBounds.width, win.window.getContentSize()[0] - win.state.sidebarWidth - 3);
    assert.equal(await win.assistant.webContents.executeJavaScript('document.querySelector("#prompt").value'), 'Preserved draft');
    win.resizeSidebar(480);
    assert.equal(win.assistant.view.getBounds().width, win.state.sidebarWidth);
    win.toggleSidebar(false);
    assert.equal(win.assistant.view.getVisible(), false);
    assert.equal(win.contentBounds.width, win.window.getContentSize()[0]);
    win.toggleSidebar(true);
    assert.equal(win.assistant.view.getVisible(), true);
    await win.assistant.webContents.executeJavaScript('document.querySelector("#assistant-detach").click()');
    await until(() => settings.get().assistantDetached);
    assert.equal(win.assistant.webContents.id, assistantContentsId, 'mode switches keep the same renderer');
    assert.equal(win.assistant.contentView.children.includes(win.assistant.view), true);
    assert.equal(win.contentBounds.width, win.window.getContentSize()[0]);
    console.log('PASS attach/detach preserves renderer, draft and zoom; attached resize and hide restore browser space');
    assert.equal(win.shell.webContents.getZoomFactor(), 1, 'assistant zoom leaves browser chrome unchanged');
    win.assistant.close();
    assert.equal(win.assistant.isDestroyed(), false);
    assert.equal(win.assistant.isVisible(), false);
    win.toggleSidebar(true);
    assert.equal(await win.assistant.webContents.executeJavaScript('document.querySelector("#prompt").value'), 'Preserved draft');
    settings.flush();
    assert.equal(new SettingsStore().get().assistantZoom, 1.1);
    assert.equal(new SettingsStore().get().assistantDetached, true);
    for (let i = 0; i < 20; i++) win.zoomAssistant(0.1);
    assert.equal(win.assistant.webContents.getZoomFactor(), 2);
    win.assistant.setSize(380, 820);
    await delay(100);
    assert.equal(await win.assistant.webContents.executeJavaScript('document.documentElement.scrollWidth <= innerWidth'), true, 'largest zoom fits a narrow assistant');
    for (let i = 0; i < 20; i++) win.zoomAssistant(-0.1);
    assert.equal(win.assistant.webContents.getZoomFactor(), 0.75);
    win.zoomAssistant(null);
    assert.equal(win.assistant.webContents.getZoomFactor(), 1);
    assistantZoomKey('=');
    await until(() => settings.get().assistantZoom === 1.1);
    assistantZoomKey('0');
    await until(() => settings.get().assistantZoom === 1);
    win.assistant.setSize(560, 820);
    // The browsing harness exercises trusted wheel input. Verify that the
    // assistant forwards the resulting native zoom event to its own view.
    win.assistant.webContents.emit('zoom-changed', {}, 'in');
    await until(() => settings.get().assistantZoom === 1.1);
    assistantZoomKey('0');
    await until(() => settings.get().assistantZoom === 1);
    console.log('PASS assistant zoom uses keyboard and modified scrolling, preserves drafts and stays independent of webpage zoom');


    const folderScope=fs.readdirSync(path.join(tmp,'sessions')).find(name=>name.endsWith('.json'))!.slice(0,-5);
    await until(()=>win.assistant.webContents.executeJavaScript('!!document.querySelector("#choose-local-folder") && !document.querySelector("#choose-local-folder").disabled'));
    await win.assistant.webContents.executeJavaScript('document.querySelector("#choose-local-folder").click()');
    await until(()=>localStore.list(folderScope).length===1);
    await until(()=>win.assistant.webContents.executeJavaScript('document.querySelector("#local-folder-access").textContent.includes("Read only")'));
    assert.equal(localStore.list(folderScope)[0].mode,'read');
    assert.equal(await win.assistant.webContents.executeJavaScript(`(() => {
      const panel = document.querySelector('#chat-attachments');
      return !panel.hidden && !panel.open && panel.querySelector('summary').textContent === 'Attachments (1)';
    })()`), true, 'folders stay collapsed by default');
    await win.assistant.webContents.executeJavaScript('document.querySelector("#chat-attachments summary").click()');
    await until(() => win.assistant.webContents.executeJavaScript('document.querySelector("#attachment-tab-folders").checked'));
    assert.equal(await win.assistant.webContents.executeJavaScript(`(() => {
      const list = document.querySelector('#local-folder-access');
      const scroll = document.querySelector('.attachment-scroll');
      const copies = Array.from({length: 8}, () => list.firstElementChild.cloneNode(true));
      list.append(...copies);
      const scrolls = scroll.scrollHeight > scroll.clientHeight;
      copies.forEach(row => row.remove());
      document.querySelector('#attachment-files-label').click();
      return scrolls && getComputedStyle(list.parentElement).display === 'none';
    })()`), true, 'attachment tabs switch panels and long lists scroll internally');
    await win.assistant.webContents.executeJavaScript('document.querySelector("#chat-attachments").open = false');
    await delay(100);
    fs.writeFileSync(path.join(artifacts,'assistant-local-folder.png'),(await win.assistant.webContents.capturePage()).toPNG());
    for(const theme of ['light','dark']) {
      await win.assistant.webContents.executeJavaScript(`document.documentElement.dataset.theme=${JSON.stringify(theme)}`);
      win.assistant.setSize(380,820);win.assistant.webContents.setZoomFactor(2);await delay(80);
      const folderLayout=await win.assistant.webContents.executeJavaScript(`(() => {
        document.querySelector('#stop').hidden=false;
        document.querySelector('#send .send-label').textContent='Send next';
        document.querySelector('#stop').focus();
        document.querySelector('#stop').scrollIntoView({block:'nearest'});
        const stop=document.querySelector('#stop').getBoundingClientRect();
        return {overflow:document.documentElement.scrollWidth>innerWidth,stopVisible:stop.top>=-1&&stop.bottom<=innerHeight+1&&stop.right<=innerWidth+1,stop:stop.toJSON()};
      })()`);
      assert.equal(folderLayout.overflow,false,JSON.stringify({theme,folderLayout}));
      assert.equal(folderLayout.stopVisible,true,JSON.stringify({theme,folderLayout}));
    }
    win.assistant.webContents.setZoomFactor(1);win.assistant.setSize(560,820);
    await win.assistant.webContents.executeJavaScript('document.documentElement.dataset.theme="light";document.querySelector("#stop").hidden=true;document.querySelector("#send .send-label").textContent="Send"');
    folderChoice=null;
    await until(()=>win.assistant.webContents.executeJavaScript('!document.querySelector("#choose-local-folder").disabled'));
    await win.assistant.webContents.executeJavaScript('document.querySelector("#choose-local-folder").click()');
    await until(()=>win.assistant.webContents.executeJavaScript('document.querySelector("#local-folder-status").textContent.includes("No new folder")'));
    assert.equal(localStore.list(folderScope).length,1,'cancelled chooser preserves earlier access');
    await win.assistant.webContents.executeJavaScript('document.querySelector("#local-folder-access button").click()');
    await until(()=>localStore.list(folderScope).length===0);
    await until(()=>win.assistant.webContents.executeJavaScript('document.querySelector("#local-folder-access").hidden'));
    console.log('PASS folder button opens chat-bound access, shows read-only mode and location, cancellation adds nothing, and Disconnect revokes it');

    const googleTab = win.tabs.active!;
    const rejected = 'https://accounts.google.com/v3/signin/rejected?continue=https%3A%2F%2Fmail.google.com%2Fmail%2F&state=fixture';
    const originalState = win.state;
    const showSignInDialog = dialog.showMessageBox;
    const writeSignInLink = clipboard.writeText;
    let copiedLink = '';
    try {
      Object.defineProperty(googleTab, 'url', { configurable: true, get: () => rejected });
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
      clipboard.writeText = async value => { copiedLink = value; };
      win.send(CH.windowState, {
        ...originalState,
        tabs: originalState.tabs.map(tab => tab.id === googleTab.id ? { ...tab, url: rejected, error: null } : tab),
      });
      await until(() => win.shell.webContents.executeJavaScript('!document.querySelector("#google-sign-in-help").hidden'));
      await win.shell.webContents.executeJavaScript('document.querySelector("#google-sign-in-help").click()');
      await until(() => copiedLink === 'https://mail.google.com/');
    } finally {
      Reflect.deleteProperty(googleTab, 'url');
      dialog.showMessageBox = showSignInDialog;
      clipboard.writeText = writeSignInLink;
      win.pushState();
    }
    await until(() => win.shell.webContents.executeJavaScript('document.querySelector("#google-sign-in-help").hidden'));
    console.log('PASS Google rejection shows browser-owned help and copies a fresh Gmail link without session parameters');

    const permissionSession=fs.readdirSync(path.join(tmp,'sessions')).find(name=>name.endsWith('.json'))!.slice(0,-5);
    const loaderMessage = 'local-loader-fixture';
    win.send(CH.agentEvent, { type: 'turn_start', sessionId: permissionSession, messageId: loaderMessage });
    win.send(CH.agentEvent, { type: 'local_phase', messageId: loaderMessage, phase: 'starting' });
    await until(() => startupUI.executeJavaScript(`
      document.querySelector('.activity.is-startup [aria-hidden] img')?.naturalWidth === 92 &&
      document.querySelector('.activity.is-startup [class="activity-label"]').textContent === 'Getting the assistant ready…' &&
      !document.querySelector('#stop').hidden
    `));
    win.send(CH.agentEvent, { type: 'local_phase', messageId: loaderMessage, phase: 'preparing' });
    await until(() => startupUI.executeJavaScript('document.querySelector(".activity.is-startup").textContent.includes("Preparing your reply")'));
    win.send(CH.agentEvent, { type: 'local_prompt_progress', messageId: loaderMessage, percent: 42 });
    await until(() => startupUI.executeJavaScript('document.querySelector(".activity.is-startup").textContent.includes("42%")'));
    win.send(CH.agentEvent, { type: 'local_phase', messageId: loaderMessage, phase: 'slow' });
    await until(() => startupUI.executeJavaScript(`
      document.querySelector('.activity.is-startup').textContent.includes('taking longer than usual') &&
      !document.querySelector('#stop').hidden
    `));
    win.send(CH.agentEvent, { type: 'text_delta', messageId: loaderMessage, delta: 'The reply has started.' });
    await until(() => startupUI.executeJavaScript('document.querySelector(".activity:not(.is-startup) .activity-label")?.textContent.includes("Working")'));
    win.send(CH.agentEvent, { type: 'tool_start', messageId: loaderMessage, toolCallId: 'order-fixture', name: 'browser_snapshot', input: {} });
    win.send(CH.agentEvent, { type: 'text_delta', messageId: loaderMessage, delta: 'Text after the tool.' });
    win.send(CH.agentEvent, { type: 'turn_end', sessionId: permissionSession, messageId: loaderMessage, stopReason: 'end_turn' });
    await until(() => startupUI.executeJavaScript(`
      document.querySelector('#stop').hidden &&
      document.querySelector('#transcript').textContent.includes('The reply has started.') &&
      Array.from(document.querySelectorAll('.tool[data-action="browser_snapshot"]')).at(-1)
        ?.nextElementSibling?.textContent.trim() === 'Text after the tool.'
    `));
    console.log('PASS local startup shows the sunrise and real stages, keeps Stop available, and continues showing working activity');
    for (const [raw, expected] of [
      ['Ollama request failed (404). Is the server running at http://127.0.0.1:11434? {"error":"model llama3.1 not found"}', 'isn’t installed on your Ollama server'],
      ['Codex (CLI) exited with code 1.\nError: Not logged in. Run codex login or set CODEX_API_KEY.', 'Sign in to your ChatGPT account again'],
    ]) {
      win.send(CH.agentEvent, { type: 'error', sessionId: permissionSession, message: raw });
      await until(() => win.assistant.webContents.executeJavaScript(
        `document.querySelector('#transcript').textContent.includes(${JSON.stringify(expected)})`,
      ));
    }
    assert.equal(await win.assistant.webContents.executeJavaScript(
      `[...document.querySelectorAll('#transcript button')].filter(button => button.textContent === 'Open Assistant choice').length`,
    ), 2);
    console.log('PASS provider errors explain what to do and link to Assistant choice');
    const stalledReply = 'Local AI stopped responding. Try a shorter request or switch assistants in Assistant choice.';
    win.send(CH.agentEvent, { type: 'error', sessionId: permissionSession, message: stalledReply });
    await until(() => startupUI.executeJavaScript(`
      [...document.querySelectorAll('#transcript .error-box')].some(notice =>
        notice.textContent.includes('Local AI stopped responding') && notice.querySelector('button')?.textContent === 'Open Assistant choice')
    `));
    const evaluate=defineTool({name:'browser_evaluate',description:'permission fixture',risk:'dangerous',properties:{}},async()=> 'ok');
    approvals.setEmitter(req=>win.send(CH.agentApprovalRequest,req));
    const requestPermission=()=>approvals.request(evaluate,{script:'document.title'},new AbortController().signal,{sessionId:permissionSession,origin:'https://fixture.example'});
    const foregroundApp = new BaseWindow({ width: 420, height: 270, show: false });
    let permission!: ReturnType<typeof requestPermission>;
    try {
      foregroundApp.show();
      foregroundApp.focus();
      await until(() => foregroundApp.isFocused());
      permission = requestPermission();
      await until(()=>win.assistant.webContents.executeJavaScript('!!document.querySelector(".session-approval-choice input")'));
      assert.equal(foregroundApp.isFocused(), true, 'opening an approval card does not take focus from another app window');
      console.log('PASS a background approval remains available without stealing focus');
    } finally {
      foregroundApp.destroy();
      win.assistant.focus();
    }
    assert.equal(await win.assistant.webContents.executeJavaScript('document.querySelector(".session-approval-choice input").checked'),false,'session auto-allow is opt-in');
    await win.assistant.webContents.executeJavaScript('document.querySelector(".approval .primary").click()');
    assert.equal(await permission,true);
    assert.equal(approvals.grantsForSession(permissionSession).length,0,'Allow alone grants only this call');
    await until(()=>win.assistant.webContents.executeJavaScript('!!document.querySelector(".approval-result")'));
    assert.equal(await win.assistant.webContents.executeJavaScript('getComputedStyle(document.querySelector(".approval-result")).display'), 'none');
    settings.save({showApprovalMessages:true,verbose:false});
    await until(()=>win.assistant.webContents.executeJavaScript('getComputedStyle(document.querySelector(".approval-result")).display !== "none"'));
    settings.save({showApprovalMessages:false,verbose:true});
    await until(()=>win.assistant.webContents.executeJavaScript('getComputedStyle(document.querySelector(".approval-result")).display === "none"'));
    settings.save({verbose:false});
    permission=requestPermission();
    await until(()=>win.assistant.webContents.executeJavaScript('!!document.querySelector(".session-approval-choice input")'));
    await win.assistant.webContents.executeJavaScript('document.querySelector(".session-approval-choice input").click();document.querySelector(".approval .primary").click()');
    assert.equal(await permission,true);
    await until(()=>win.assistant.webContents.executeJavaScript('!!document.querySelector("#session-tool-grants input:checked")'));
    await delay(150);
    fs.writeFileSync(path.join(artifacts,'assistant-session-permissions.png'),(await win.assistant.webContents.capturePage()).toPNG());
    assert.equal(await requestPermission(),true,'next call needs no approval card');
    assert.equal(await win.assistant.webContents.executeJavaScript('document.querySelectorAll(".approval").length'),0);
    await win.assistant.webContents.executeJavaScript('document.querySelector("#session-tool-grants input").click()');
    await until(()=>approvals.grantsForSession(permissionSession).length===0);
    permission=requestPermission();
    await until(()=>win.assistant.webContents.executeJavaScript('!!document.querySelector(".session-approval-choice input")'));
    await win.assistant.webContents.executeJavaScript('document.querySelector(".session-approval-choice input").click();[...document.querySelectorAll(".approval button")].find(button=>button.textContent==="Deny").click()');
    assert.equal(await permission,false);
    assert.equal(approvals.grantsForSession(permissionSession).length,0,'Deny never creates a session grant');
    assert.equal(await win.assistant.webContents.executeJavaScript('[...document.querySelectorAll("#transcript .muted")].some(n=>n.textContent==="Declined browser_evaluate" && getComputedStyle(n).display!=="none")'), true);
    await win.assistant.webContents.executeJavaScript('window.nabsun.settings.set({approvalMode:"full"})');
    assert.equal(settings.get().autoApprove.dangerous, true);
    assert.equal(await requestPermission(), true, 'confirmed Full access reaches the shared host gate');
    await win.assistant.webContents.executeJavaScript('window.nabsun.settings.set({approvalMode:"ask"})');
    assert.equal(settings.get().autoApprove.dangerous, false);
    assert.equal(approvals.grantsForSession(permissionSession).length, 0);
    assert.equal(await win.assistant.webContents.executeJavaScript('document.querySelector("#approval-mode-button").textContent'), 'Ask me before acting');
    await win.assistant.webContents.executeJavaScript('document.querySelector("#approval-mode-button").click()');
    await until(()=>win.shell.webContents.executeJavaScript(`(() => {
      const panel=document.querySelector('#settings-assistant');
      const selected=document.querySelector('#approval-mode-settings [aria-pressed="true"]');
      return !document.querySelector('#workspace').hidden && panel && !panel.hidden && selected;
    })()`));
    const approvalRoute = await win.shell.webContents.executeJavaScript(`(() => {
      const selected=document.querySelector('#approval-mode-settings [aria-pressed="true"]');
      return {mode:selected.dataset.approvalMode, focused:document.activeElement===selected};
    })()`);
    assert.deepEqual(approvalRoute, {mode:'ask',focused:true});
    win.closeWorkspace(); win.toggleSidebar(true);
    console.log('PASS session permissions work and the approval chip opens the focused Assistant & permissions setting');

    const submitPrompt = (text: string) => win.assistant.webContents.executeJavaScript(`document.querySelector('#prompt').value = ${JSON.stringify(text)}; document.querySelector('#attach-page').checked = false; document.querySelector('#send').click()`);
    // Hidden views may stop running animation frames. Force that condition
    // even on platforms where a hidden WebContentsView still gets frames.
    await win.assistant.webContents.executeJavaScript(`window.fixtureRequestFrame = window.requestAnimationFrame;
      void (window.requestAnimationFrame = () => 0);`);
    await submitPrompt('First queued test');
    await until(() => provider.requests.length === 1);
    await submitPrompt('Cancel this future prompt');
    await submitPrompt('Run this future prompt');
    await submitPrompt('Run this last');
    await until(() => win.assistant.webContents.executeJavaScript('document.querySelectorAll(".queued-prompt").length === 3'));
    assert.equal(provider.requests.length, 1, 'future prompts wait for the current turn');
    assert.equal(await win.assistant.webContents.executeJavaScript('document.querySelector("#transcript").textContent.includes("Cancel this future prompt")'), false);
    const queuedSessionId = sessions.list()[0].id;
    assert.equal(JSON.stringify(sessions.load(queuedSessionId)).includes('Cancel this future prompt'), false, 'pending prompts are not in model history');
    await win.assistant.webContents.executeJavaScript('document.querySelector(".queued-prompt button").click()');
    await until(() => win.assistant.webContents.executeJavaScript('document.querySelectorAll(".queued-prompt").length === 2'));
    win.assistant.close();
    win.toggleSidebar(true);
    assert.equal(await win.assistant.webContents.executeJavaScript('document.querySelectorAll(".queued-prompt").length'), 2);
    win.setAssistantDetached(false);
    assert.equal(await win.assistant.webContents.executeJavaScript('document.querySelectorAll(".queued-prompt").length'), 2);
    win.setAssistantDetached(true);
    win.toggleSidebar(false);
    provider.finish!();
    await until(() => provider.requests.length === 2);
    win.toggleSidebar(true);
    await until(() => win.assistant.webContents.executeJavaScript('document.body.innerText.includes("Working until Stop.Completed.")'));
    await win.assistant.webContents.executeJavaScript('window.requestAnimationFrame = window.fixtureRequestFrame; delete window.fixtureRequestFrame;');
    console.log('PASS a reply completed while the assistant is hidden is visible on reopening');
    assert.equal(provider.requests[1].includes('Run this future prompt'), true);
    const activeCannotBeCancelled = await win.assistant.webContents.executeJavaScript(`(async () => {
      const state = await window.nabsun.agent.queue(${JSON.stringify(queuedSessionId)});
      return window.nabsun.agent.cancelQueued(state.sessionId, state.active.id);
    })()`);
    assert.equal(activeCannotBeCancelled, false, 'a picked-up prompt requires Stop');
    provider.finish!();
    await until(() => provider.requests.length === 3);
    assert.equal(provider.requests[2].includes('Run this last'), true);
    assert.equal(provider.requests.some(request => request.includes('Cancel this future prompt')), false);
    await submitPrompt('Discard this on Stop');
    await until(() => win.assistant.webContents.executeJavaScript('document.querySelectorAll(".queued-prompt").length === 1'));
    await win.assistant.webContents.executeJavaScript('document.querySelector("#stop").click()');
    await until(() => !agent.isRunning(queuedSessionId));
    await until(() => win.assistant.webContents.executeJavaScript('document.querySelectorAll(".queued-prompt").length === 0 && document.querySelector("#stop").hidden'));
    assert.equal(provider.requests.length, 3, 'Stop does not launch a pending prompt');
    assert.equal(JSON.stringify(sessions.load(queuedSessionId)).includes('Discard this on Stop'), false);
    console.log('PASS follow-ups run in order; cancellation removes pending prompts before model history; Stop clears the queue');
    await until(()=>win.assistant.webContents.executeJavaScript('document.querySelector("#transcript").textContent.includes("pressed Stop")'));
    assert.equal(sessions.load(queuedSessionId)!.messages.at(-1)!.stopReason,'user_stop');
    await agent.send(queuedSessionId,'Deadline explanation fixture.',{attachPage:false,budget:{steps:2,tokens:128000,timeMs:1000}});
    await until(()=>win.assistant.webContents.executeJavaScript('document.querySelector("#transcript").textContent.includes("time limit (1 second)")'));
    assert.equal(sessions.load(queuedSessionId)!.messages.at(-1)!.stopReason,'time_limit');
    sessions.append(queuedSessionId, {
      id:'long-restored-history', role:'assistant', createdAt:Date.now(),
      blocks:[{type:'text',text:Array.from({length:60},(_,i)=>`Restored history line ${i + 1}: enough content to require scrolling.`).join('\n\n')}],
    });
    await win.assistant.webContents.executeJavaScript('document.querySelector("#history-btn").click()');
    await until(()=>win.assistant.webContents.executeJavaScript(`!!document.querySelector('[data-session-id="${queuedSessionId}"] .session-open')`));
    await win.assistant.webContents.executeJavaScript(`(() => {
      const options = document.querySelector('[data-session-id="${queuedSessionId}"] .session-actions');
      options.open = true;
      options.querySelector('.session-rename-input').value = 'Renamed history fixture';
      options.querySelector('form').requestSubmit();
    })()`);
    await until(() => sessions.load(queuedSessionId)?.title === 'Renamed history fixture');
    await win.assistant.webContents.executeJavaScript(`(() => {
      const search = document.querySelector('#session-search');
      search.value = 'Renamed history fixture';
      search.dispatchEvent(new Event('input'));
    })()`);
    await until(() => win.assistant.webContents.executeJavaScript('document.querySelectorAll(".session-item").length === 1'));
    assert.equal(await win.assistant.webContents.executeJavaScript(`(() => {
      const search = document.querySelector('#session-search');
      search.value = 'HISTORY LINE 42:';
      search.dispatchEvent(new Event('input'));
      const list = document.querySelector('#session-list');
      return !!list.querySelector('[role="status"]') && !list.querySelector('button');
    })()`), true, 'old search results cannot be acted on while a new query is running');
    await until(() => win.assistant.webContents.executeJavaScript(`
      document.querySelectorAll('.session-item').length === 1 &&
      document.querySelector('[data-session-id="${queuedSessionId}"] .session-match')?.textContent.includes('Restored history line 42:')`));
    console.log('PASS chat search finds text in a saved message and shows the matching excerpt');
    await win.assistant.webContents.executeJavaScript(`(() => {
      const search = document.querySelector('#session-search');
      search.value = '';
      search.dispatchEvent(new Event('input'));
    })()`);
    await until(() => win.assistant.webContents.executeJavaScript(`!!document.querySelector('[data-session-id="${queuedSessionId}"] .session-open')`));
    await win.assistant.webContents.executeJavaScript(`document.querySelector('[data-session-id="${queuedSessionId}"] .session-open').click()`);
    await until(()=>win.assistant.webContents.executeJavaScript('document.querySelector("#transcript .notice")?.textContent.includes("pressed Stop")'));
    assert.equal(await win.assistant.webContents.executeJavaScript('document.querySelector("#transcript").textContent.includes("time limit (1 second)")'),true,'deadline explanation survives reopening the conversation');
    await until(()=>win.assistant.webContents.executeJavaScript(`(() => { const transcript=document.querySelector('#transcript'); return transcript.scrollHeight > transcript.clientHeight && transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 2; })()`));
    console.log('PASS live Stop/time-limit notices persist and a restored long chat opens at its newest message');


    await win.assistant.webContents.executeJavaScript('document.querySelector("#prompt").value = "Switching chat test"');
    await win.assistant.webContents.executeJavaScript('document.querySelector("#attach-page").checked = false; document.querySelector("#send").click()');
    await until(() => win.assistant.webContents.executeJavaScript('document.querySelector("#transcript").textContent.includes("Working until Stop.")'));
    const runningId = sessions.list()[0].id;
    await win.assistant.webContents.executeJavaScript('document.querySelector("#new-chat").click()');
    await until(() => sessionCount() === 2);
    await win.assistant.webContents.executeJavaScript('document.querySelector("#stop").click()');
    await until(() => !agent.isRunning(runningId));
    assert.equal(JSON.stringify(sessions.load(runningId)).includes('SHOULD NOT APPEAR'), false);
    assert.equal(await win.assistant.webContents.executeJavaScript('document.querySelector("#stop").hidden'), true);
    console.log('PASS Stop cancels the running chat after switching sessions and drops late output');

    const disposableSessions = ['Bulk delete fixture one', 'Bulk delete fixture two'].map((text, index) => {
      const disposable = sessions.create();
      sessions.append(disposable.id, {id:`bulk-delete-${index}`,role:'user',createdAt:Date.now(),blocks:[{type:'text',text}]});
      return disposable.id;
    });
    await win.assistant.webContents.executeJavaScript('document.querySelector("#history-btn").click()');
    await until(()=>win.assistant.webContents.executeJavaScript('document.querySelectorAll(".session-select").length >= 3'));
    const selectAllState = await win.assistant.webContents.executeJavaScript(`(() => {
      const selectAll=document.querySelector('.session-select-all input');
      selectAll.click();
      const result={checked:selectAll.checked,selected:document.querySelectorAll('.session-select:checked').length,total:document.querySelectorAll('.session-select').length};
      selectAll.click();
      return result;
    })()`);
    assert.deepEqual(selectAllState, {checked:true,selected:3,total:3}, 'Select all includes every visible chat');
    await win.assistant.webContents.executeJavaScript(`(() => {
      for (const id of ${JSON.stringify(disposableSessions)}) document.querySelector('[data-session-id="'+id+'"] .session-select').click();
      document.querySelector('.session-delete-selected').click();
    })()`);
    assert.equal(await win.assistant.webContents.executeJavaScript('document.querySelector(".session-delete-selected").textContent'), 'Delete 2 chats?');
    assert.equal(disposableSessions.every(id=>sessions.load(id)!==null),true,'first bulk-delete click is a confirmation step');
    await win.assistant.webContents.executeJavaScript('document.querySelector(".session-delete-selected").click()');
    await until(()=>disposableSessions.every(id=>sessions.load(id)===null));
    await until(()=>win.assistant.webContents.executeJavaScript('document.querySelectorAll(".session-item").length === 1'));
    assert.notEqual(sessions.load(queuedSessionId),null,'unselected chat remains after bulk deletion');
    await win.assistant.webContents.executeJavaScript('document.querySelector("#view-history .back-to-chat").click()');
    console.log('PASS chat history supports per-chat selection, Select all, confirmation, and bulk deletion');

    provider.finish=null;
    await submitPrompt('Delete this running chat');
    await until(()=>provider.finish!==null);
    const deletedId=sessions.list()[0].id;
    assert.equal(agent.isRunning(deletedId),true);
    await win.assistant.webContents.executeJavaScript(`window.nabsun.sessions.remove(${JSON.stringify(deletedId)})`);
    await until(()=>!agent.isRunning(deletedId));
    assert.equal(sessions.load(deletedId),null);
    assert.throws(()=>sessions.upsert(deletedId,{id:'late-result',role:'assistant',createdAt:Date.now(),blocks:[{type:'text',text:'late text'}]}),/deleted/);
    assert.throws(()=>sessions.appendBestEffort(deletedId,{id:'late-user',role:'user',createdAt:Date.now(),blocks:[{type:'text',text:'queued text'}]}),/deleted/);
    assert.equal(sessions.load(deletedId),null,'late history writes cannot resurrect a deleted chat');
    assert.equal(fs.existsSync(path.join(tmp,'sessions',deletedId+'.json')),false);
    console.log('PASS deleting an active chat cancels its work and late writes cannot recreate its history');

    win.toggleSidebar(false);
    win.send(CH.overlayCommand, { command: 'open-downloads' });
    await until(() => win.assistant.webContents.executeJavaScript('document.querySelector("#view-downloads").classList.contains("active")'));
    assert.equal(win.assistant.isVisible(), true);
    console.log('PASS browser commands reopen and target the assistant');

    // A CLI wrapper whose child inherits its pipes reproduced the stuck Stop.
    fs.writeFileSync(path.join(tmp, 'cli.cjs'), `const {spawn}=require('node:child_process');const fs=require('node:fs');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit',env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},windowsHide:true});fs.writeFileSync(${JSON.stringify(path.join(tmp, 'pids.json'))},JSON.stringify([process.pid,child.pid]));setInterval(()=>{},1000);`);
    const controller = new AbortController();
    const fixture = new FixtureCli(() => ({ url: 'http://127.0.0.1:1', token: 'fixture', serverScript: '' }), () => '');
    const stream = fixture.stream({ model: '', system: '', messages: [{ role: 'user', content: [{ type: 'text', text: 'fixture' }] }], tools: [], maxTokens: 10, thinking: false, signal: controller.signal });
    const consuming = (async () => { try { for await (const _ of stream) {} return false; } catch { return controller.signal.aborted; } })();
    await until(() => fs.existsSync(path.join(tmp, 'pids.json')));
    const pids: number[] = JSON.parse(fs.readFileSync(path.join(tmp, 'pids.json'), 'utf8'));
    controller.abort();
    assert.equal(await Promise.race([consuming, delay(2000).then(() => false)]), true, 'cancellation does not wait for inherited pipes to close');
    await until(() => pids.every(pid => { try { process.kill(pid, 0); return false; } catch { return true; } }));
    console.log('PASS CLI cancellation returns promptly and terminates wrapper and child');
    const closedState = win.state;
    const closedBounds = win.contentBounds;
    let lateUpdates = 0;
    const countLateUpdate = () => lateUpdates++;
    win.tabs.on('update', countLateUpdate);
    // Native macOS updates close windows before app's before-quit event.
    autoUpdater.emit('before-quit-for-update');
    win.assistant.close();
    await until(() => win.assistant.isDestroyed());
    const shellContents = win.shell.webContents;
    // Reproduce a Chromium update queued immediately before the window closes.
    win.tabs.emitUpdate();
    win.window.destroy();
    await until(() => shellContents.isDestroyed());
    assert.equal(autoUpdater.listenerCount('before-quit-for-update'), 0, 'window teardown removes the update listener');
    assert.doesNotThrow(() => {
      win.pushState();
      win.layout();
      win.send(CH.windowState, closedState);
      win.send(CH.agentApprovalRequest, {});
      win.openWorkspace('settings');
      win.readyShell();
      win.readyAssistant();
      win.toggleSidebar(true);
      win.setAssistantDetached(false);
      win.zoomAssistant(0.1);
      win.showOverlay('omnibox', {});
      win.hideOverlay();
      win.applySettings(settings.get());
      win.tabs.emitUpdate();
      win.tabs.pageDevTools('toggle');
    }, 'late UI callbacks after destruction must be harmless');
    assert.deepEqual(win.state, closedState, 'closed windows expose their last safe state');
    assert.deepEqual(win.contentBounds, closedBounds, 'late coordinate reads do not touch a destroyed window');
    await delay(80);
    assert.equal(lateUpdates, 0, 'teardown cancels coalesced updates and prevents rescheduling');
    win.tabs.off('update', countLateUpdate);
    const mainFirst = new AppWindow(settings, history);
    try {
      const views = [mainFirst.shell.webContents, mainFirst.assistant.webContents];
      await until(() => views.every(contents => contents.getURL() && !contents.isLoading()));
      mainFirst.prepareToQuit();
      mainFirst.window.destroy();
      assert.equal(mainFirst.assistant.isDestroyed(), true, 'closing the browser first destroys the assistant');
    } finally {
      if (!mainFirst.window.isDestroyed()) mainFirst.window.destroy();
    }
    console.log('PASS either window can close first during quit and browser teardown cancels late updates');
  } finally {
    agent.stop();
    if (!win.window.isDestroyed()) win.window.destroy();
    settings.flush();
    history.flush();
    await mcp.shutdown();
  }
}
void main().then(() => app.exit(0), err => { console.error(err); app.exit(1); });
