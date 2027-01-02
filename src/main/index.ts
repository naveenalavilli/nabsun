import { CalendarStore } from './calendar';
import { registerCalendarIpc, migrateCalendar } from './calendarIpc';
import { calendarTools } from './ai/tools/calendar';
import {DatasetStore} from './data/datasets';
import { needsSetupPrompt } from '../shared/assistantSettings';
import { SETUP_LANDING_URL, showSetupLanding } from './setupLanding';
import {DataWorkspace} from './data/workspace';
import {datasetTools} from './ai/tools/datasets';
import {FileStore,bindOwnedDownloads} from './files';
import {LocalFolderStore,FolderAccessController} from './localFiles';
import {localFileTools} from './ai/tools/localFiles';
import {fileTools} from './ai/tools/files';
import { installCrashReporting, toggleCrashReporting } from './crashReports';
import path from 'node:path';
import fs from 'node:fs';
import { Menu, app, autoUpdater, dialog, ipcMain, powerMonitor, protocol, session, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { CH } from '../shared/ipc';
import type { ProviderId } from '../shared/types';
import { Agent } from './ai/agent';
import { ApprovalManager } from './ai/approvals';
import { QuestionManager } from './ai/questions';
import type { Provider } from './ai/provider';
import { AnthropicProvider } from './ai/providers/anthropic';
import { ClaudeCodeProvider, CodexProvider } from './ai/providers/cli';
import { CopilotProvider } from './ai/providers/copilot';
import { LocalProvider, bundledPaths } from './ai/providers/local';
import { OllamaProvider } from './ai/providers/ollama';
import { OpenAIProvider } from './ai/providers/openai';
import { SessionStore } from './ai/sessions';
import { browserTools } from './ai/tools/browser';
import type { Tool } from './ai/tools/types';
import { dataTools, memoryTools, tabTools, webTools } from './ai/tools/workspace';
import { AppWindow } from './appWindow';
import { attachContextMenu } from './contextMenu';
import { DownloadManager } from './downloads';
import { CliAccountManager } from './integrations/cliAccounts';
import { ChromeExtensionManager } from './integrations/extensions';
import { BrowserBridgeServer } from './bridge/server';
import { localizedMenu } from './menuLanguage';
import { interfaceText } from '../shared/interfaceMessages';
import { SavedWorkspaces } from './savedWorkspaces';
import { HistoryStore, searchTemplateFor } from './history';
import { registerInternalProtocol } from './internalPages';
import { McpManager } from './integrations/mcp';
import { PluginManager } from './integrations/plugins';
import { handleCommand, registerIpc, type IpcDeps } from './ipc';
import { PasswordStore } from './passwords';
import { FORMER_SCHEME, migrateProfile, rewriteInternalUrl } from './rebrand';
import { applyPermissionPolicy, applyTrackerBlocking } from './security';
import {SitePermissions} from './sitePermissions';
import {NetworkAuth} from './networkAuth';
import {applyBrowserNetwork,defaultNetwork} from './browserNetwork';
import { DEFAULT_SETTINGS, SecretStore, SettingsStore } from './store';
import { SoulStore, soulPath } from './soul';
import { LocalModelDownload } from './localModelDownload';
import { windowsAppId } from './windowBranding';

// A terminal or launcher can close its output pipes while the browser is open.
// Losing console output should not interrupt the browser with an error dialog.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error;
  });
}

/**
 * Electron's development security warnings are wrong for a browser.
 *
 * They inspect every renderer and complain about missing or weak CSP, insecure
 * resources, and so on. In an ordinary Electron app each renderer is the app's
 * own page, so that is useful advice. Here most renderers are *websites the
 * user chose to visit*, and their CSP is not ours to fix — so the console fills
 * with one warning per site and buries anything real.
 *
 * The warnings are replaced by checks rather than merely silenced: the shell
 * and overlay carry CSP meta tags, `nabsun://` pages are served a hash-based
 * policy with no 'unsafe-inline' (see internalPages.ts), and the browsing
 * harness asserts both. That is a stronger guarantee than a console notice
 * nobody can act on.
 */
process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';

// Internal pages need a real scheme so they get an origin, storage, and fetch.
//
// The former `smart:` scheme is registered alongside it, because bookmarks,
// history and session restore hold URLs saved under the old name. It resolves
// to the same pages; nothing new is written with it.
protocol.registerSchemesAsPrivileged([
  { scheme: 'nabsun', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: FORMER_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

app.setName('Nabsun');
if (process.platform === 'win32') app.setAppUserModelId(windowsAppId());

let appWindow: AppWindow | null = null;
let quitting = false;
app.on('before-quit', () => { quitting = true; });
autoUpdater.on('before-quit-for-update', () => { quitting = true; });
const pendingExternalLinks = new Set<string>();
let openExternalLinks: (() => void) | undefined;
function receiveExternalLinks(args: string[]) {
  for (const arg of args) {
    if (arg.length > 8192 || !/^https?:\/\//i.test(arg)) continue;
    const url = URL.parse(arg);
    if (url && !url.username && !url.password && pendingExternalLinks.size < 32) pendingExternalLinks.add(url.href);
  }
  openExternalLinks?.();
}
receiveExternalLinks(process.argv.slice(app.isPackaged ? 1 : 2));
app.on('open-url', (event, url) => {
  event.preventDefault();
  receiveExternalLinks([url]);
});
app.on('second-instance', (_event, argv) => {
  receiveExternalLinks(argv.slice(app.isPackaged ? 1 : 2));
  if (appWindow && !appWindow.window.isDestroyed()) {
    appWindow.window.show();
    appWindow.window.focus();
  }
});

/*
 * Before Electron initialises the profile, not merely before the stores open.
 *
 * Electron creates `userData` as an empty directory while it starts up, so
 * running this from `boot()` - after `whenReady` - meant the destination always
 * existed by the time the helper looked, and the migration was skipped for
 * every user on every launch. Module scope is evaluated before `whenReady`,
 * which is the only point where the destination is still genuinely absent.
 */
migrateProfile(app.getPath('appData'), app.getPath('userData'));

async function boot() {
  installCrashReporting();
  const userDataPath = app.getPath('userData');

  const settings = new SettingsStore();
  const sitePermissions=new SitePermissions();
  // A homepage saved as `smart://home` still resolves, but the address bar
  // would go on showing the old product name. Canonicalise it once.
  const savedHome = settings.get().homepage;
  const canonicalHome = rewriteInternalUrl(savedHome);
  if (canonicalHome !== savedHome) settings.set({ homepage: canonicalHome });

  const secrets = new SecretStore();
  const history = new HistoryStore();
  const savedWorkspaces = new SavedWorkspaces();
  const sessions = new SessionStore(userDataPath);
  const approvals = new ApprovalManager(settings);
  const questions = new QuestionManager();
  const mcp = new McpManager(userDataPath,()=>settings.get().integrationControls?.mcp!==false);
  const plugins = new PluginManager(path.join(userDataPath, 'plugins'),()=>settings.get().integrationControls?.plugins!==false);
  // Write the starter soul.md once, so the path Settings shows is real and
  // the file is there to edit. Never overwrites an existing one.
  new SoulStore(userDataPath).ensure();
  const downloads = new DownloadManager(() => settings.get());
  const passwords = new PasswordStore();
  const extensions = new ChromeExtensionManager(() => settings.get().chromeExtensions.map(entry=>settings.get().integrationControls?.extensions===false?{...entry,enabled:false}:entry));
  const emitAccount: ConstructorParameters<typeof CliAccountManager>[1] = event => {
    if (event.done && event.ok) {
      settings.set({ provider: event.provider });
      win.applySettings(settings.get());
    }
    win.send(CH.acctEvent, event);
  };
  const copilot = new CopilotProvider(path.join(userDataPath, 'copilot'), emitAccount);
  const accounts = new CliAccountManager(
    (id) => (id === 'claude-cli' || id === 'codex-cli' ? settings.get().cliPaths[id] : ''),
    emitAccount,
    undefined,
    undefined,
    (id, executable) => settings.set({ cliPaths: { ...settings.get().cliPaths, [id]: executable } }),
  );

  // Declared before the agent so providers can capture it; started once the
  // tool list and approval gate exist.
  let bridgeCall: (
    name: string,
    args: Record<string, unknown>,
    clientId: string,
  ) => Promise<string> = async () => {
    throw new Error('The browser is still starting up.');
  };
  const bridge:BrowserBridgeServer = new BrowserBridgeServer({
    listTools: () => agent.toolSpecs(),
    // The client id is carried through, not dropped: it is what keeps each
    // connected agent's tab its own between calls.
    callTool: (name, args, clientId) => bridgeCall(name, args, clientId),
  });

  await configureSession(settings,sitePermissions);

  // Bundled alongside the main process. In a packaged build it ships unpacked,
  // because a child process cannot be spawned from inside an asar archive.
  const mcpServerScript = app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'dist', 'bin', 'nabsun-mcp.js')
    : path.join(__dirname, '..', 'bin', 'nabsun-mcp.js');

  const bridgeInfo = () =>
    bridge.running ? { url: bridge.url, token: bridge.token, serverScript: mcpServerScript } : null;

  /**
   * A stored key is only handed to the endpoint it was saved for.
   *
   * Without this, changing a base URL redirects an existing credential to the
   * new host — and a base URL is exactly the sort of thing an imported config
   * would try to set.
   */
  const keyForEndpoint = (store: SecretStore, provider: ProviderId, endpoint: string) => {
    const fallback = (DEFAULT_SETTINGS.baseUrls as Record<string, string>)[provider] ?? '';
    if (!store.boundTo(provider, endpoint, fallback)) {
      console.warn(
        `[security] refusing to send the ${provider} key to ${endpoint || '(default)'}: ` +
          'it was not saved for this endpoint. Re-enter it in Settings to bind it.',
      );
      return null;
    }
    return store.get(provider);
  };

  /**
   * The included engine and legacy bundled-model location, overridable per setting.
   *
   * Packaged, these live in `resources/vendor` (unpacked from the asar — a
   * child process cannot be spawned from inside an archive). Optional weights
   * live under user data; source and earlier builds can still have them here.
   */
  const bundled = bundledPaths(
    app.isPackaged ? process.resourcesPath : null,
    path.join(__dirname, '..', '..'),
  );
  const regularFile = (file: string) => {
    try { return fs.statSync(file).isFile(); } catch { return false; }
  };
  const localModelDownload = new LocalModelDownload(
    userDataPath,
    session.fromPartition('persist:nabsun'),
    () => {
      const custom = settings.get().localModel.modelPath.trim();
      if (custom) return { path: custom, source: 'custom' };
      const included = bundled.modelPath;
      if (regularFile(included)) return { path: included, source: 'bundled' };
      return null;
    },
  );

  const localPaths = () => {
    const configured = settings.get().localModel;
    return {
      serverPath: configured.serverPath.trim() || bundled.serverPath,
      modelPath: configured.modelPath.trim() || localModelDownload.providerModelPath(),
      visionProjectorPath: configured.modelPath.trim() ? configured.visionProjectorPath?.trim() || undefined : undefined,
    };
  };

  const local = new LocalProvider(localPaths, () => {
    const { contextSize, threads } = settings.get().localModel;
    return { contextSize, threads };
  });
  local.updateSelection(settings.get().provider === 'local');

  const providers = new Map<ProviderId, Provider>([
    ['local', local],
    [
      'anthropic',
      new AnthropicProvider(
        () => keyForEndpoint(secrets, 'anthropic', settings.get().baseUrls.anthropic),
        () => settings.get().baseUrls.anthropic,
      ),
    ],
    [
      'openai',
      new OpenAIProvider(
        () => keyForEndpoint(secrets, 'openai', settings.get().baseUrls.openai),
        () => settings.get().baseUrls.openai,
      ),
    ],
    ['ollama', new OllamaProvider(() => settings.get().baseUrls.ollama)],
    ['claude-cli', new ClaudeCodeProvider(bridgeInfo, () => settings.get().cliPaths['claude-cli'])],
    ['codex-cli', new CodexProvider(bridgeInfo, () => settings.get().cliPaths['codex-cli'])],
    ['copilot-cli', copilot],
  ]);

  const win = new AppWindow(settings, history, sitePermissions);
  appWindow = win;
  // Keep the runtime and its IPC handlers alive when the Mac window closes.
  // Dock activation restores the same window instead of booting a second runtime.
  if (process.platform === 'darwin') {
    let hideAfterFullscreen = false;
    win.window.on('close', event => {
      if (quitting) return;
      event.preventDefault();
      if (hideAfterFullscreen) return;
      if (win.window.isFullScreen()) {
        // macOS removes the dedicated fullscreen Space on exit. Hiding the
        // window first can leave that Space open with a black screen.
        hideAfterFullscreen = true;
        win.window.setFullScreen(false);
      } else {
        win.window.hide();
      }
    });
    win.window.on('leave-full-screen', () => {
      if (!hideAfterFullscreen) return;
      hideAfterFullscreen = false;
      if (!quitting && !win.window.isDestroyed()) win.window.hide();
    });
  }

  approvals.setEmitter((req) => win.send(CH.agentApprovalRequest, req));
  questions.setEmitter((q) => win.send(CH.agentQuestion, q));
  localModelDownload.on('status', status => win.send(CH.localModelChanged, status));

  // The built-in tool set is fixed; plugin and MCP tools are re-read on every
  // turn so reloading an integration takes effect without a restart.
  const files=new FileStore(userDataPath);
  const datasets=new DatasetStore(userDataPath,files);
  const localFiles=new LocalFolderStore([userDataPath],file=>shell.trashItem(file));
  const folderAccess=new FolderAccessController(localFiles,{
    exists:scope=>!!sessions.load(scope),
    changed:scope=>win.send(CH.localFolderChanged,{sessionId:scope}),
    choose:async()=>{
      const result=await dialog.showOpenDialog({title:'Choose a folder for Nabsun',buttonLabel:'Choose folder',defaultPath:app.getPath('documents'),properties:['openDirectory','dontAddToRecent']});
      return result.canceled?null:result.filePaths[0]??null;
    },
    confirm:async(folder,reason,scope)=>{
      const result=await dialog.showMessageBox({type:'question',title:'Folder access',message:'Let Nabsun use this folder?',detail:'Folder: '+folder.replace(/[\x00-\x1f\x7f]/g,' ')+'\nChat: '+JSON.stringify(sessions.load(scope)?.title??'This chat')+'\n\nTask: '+JSON.stringify(reason)+'\n\nChoose read-only access, or allow creating, editing, copying, moving and deleting files too. Deleted files go to Recycle Bin/Trash. This includes files in subfolders, for this chat until you disconnect the folder or close Nabsun. File contents you ask it to read may be sent to your selected AI service. Changes still follow your approval choices.',buttons:['Cancel','Read only','Read and make changes'],defaultId:0,cancelId:0,noLink:true});
      return result.response===1?'read':result.response===2?'read-write':null;
    },
  });
  const calendar = new CalendarStore();
  const builtins: Tool[] = [
    ...calendarTools(calendar),
    ...localFileTools(),
    ...fileTools(),
    ...datasetTools(),
    ...browserTools(),
    ...tabTools(),
    ...webTools(),
    ...dataTools(),
    ...memoryTools(),
  ];

  const agent:Agent = new Agent({
    issueTaskBridge:(access,ttlMs)=>{const capability=bridge.issue(access,ttlMs);return {info:{url:bridge.url,token:capability.token,serverScript:mcpServerScript},revoke:capability.revoke}},
    files,datasets,localFiles,
    requestFolderAccess:(scope,reason,signal)=>folderAccess.request(scope,reason,signal),
    providers: providers as Map<string, Provider>,
    settings,
    sessions,
    tabs: win.tabs,
    history,
    approvals,
    questions,
    userDataPath,
    getTools: () => [...builtins, ...plugins.tools, ...mcp.tools],
    emit: (event) => win.send(CH.agentEvent, event),
  });

  const dataWorkspace=new DataWorkspace(userDataPath,files,agent,win.tabs,sessions,settings,providers as Map<string,Provider>,batch=>win.send(CH.batchChanged,batch),datasets);

  bindOwnedDownloads(downloads, files, id => agent.downloadOwner(id), scope => !!sessions.load(scope));

  bridgeCall = (name, args, clientId) => agent.runToolForExternalAgent(name, args, clientId);
  await bridge.start().catch((err: unknown) => {
    // The browser is fully usable without it; only the CLI backends and
    // external editor agents depend on the bridge.
    console.error('[bridge] failed to start:', err);
  });

  // Extensions live in the tab partition, so their content scripts run in the
  // pages the user actually looks at.
  extensions.attach(session.fromPartition('persist:nabsun'));
  win.setExtensionPopupResolver((id) => {
    const ext = extensions.byId(id);
    const status = extensions.status().find((s) => s.id === id);
    if (!ext || !status?.popupPath) return null;
    return { url: `${ext.url}${status.popupPath.replace(/^\/+/, '')}` };
  });

  const reloadIntegrations = async () => {
    await plugins.reload();
    await mcp.reload(settings.get().mcpServers);
  };

  const deps: IpcDeps = {
    folderAccess,
    win,
    sitePermissions,
    settings,
    secrets,
    history,
    savedWorkspaces,
    sessions,
    agent,
    approvals,
    questions,
    mcp,
    plugins,
    providers,
    localModelDownload,
    downloads,
    dataWorkspace,
    extensions,
    accounts,
    passwords,
    reloadIntegrations,
    bridgeInfo: () => ({
      running: bridge.running,
      url: bridge.url,
      token: bridge.token,
      serverScript: mcpServerScript,
    }),
  };

  const updateHistory = (event: IpcMainInvokeEvent, change: () => void) => {
    const frame = event.senderFrame;
    if (frame && !event.sender.isDestroyed() && frame === event.sender.mainFrame && frame.url === 'nabsun://history/' &&
        win.tabs.active?.liveWc === event.sender) {
      change();
      win.tabs.clearPreviews();
      return history.search('', 500);
    }
    throw Error('Untrusted history page.');
  };
  ipcMain.handle(CH.historyRemoveEntry, (event, id: number) => updateHistory(event, () => history.removeEntry(id)));
  ipcMain.handle(CH.historyRemoveRange, (event, from: number, through: number) =>
    updateHistory(event, () => history.removeRange(from, through)));
  registerInternalProtocol(session.fromPartition('persist:nabsun'), () => {
    const config = settings.get();
    return {
      // Internal pages read this off <html>. "system" resolves to an empty
      // string on purpose: the palette's prefers-color-scheme rule only
      // applies when neither explicit value is set.
      THEME: config.theme === 'system' ? '' : config.theme,
      APPEARANCE: config.appearance,
      APP_VERSION: app.getVersion(),
      INTERFACE_LANGUAGE: config.interfaceLanguage,
      PAGE_MESSAGES: JSON.stringify(Object.fromEntries([
        'New Tab', 'Search the web or enter an address', 'Search', 'Quick links', 'Continue a workspace',
        'Do more with', 'Assistant', 'Offline tools', 'Offline games', 'Pause examples',
        'Page not available', 'This page could not be loaded', 'Try again', 'Go back',
        'Continue to HTTP site', 'A secure connection is required', 'Nabsun could not open this page safely in HTTPS-only mode.',
        "This site can't be found", 'No internet connection', 'This site refused to connect',
        'This site took too long to respond', 'The connection was reset', 'This connection is not private',
        'This page is redirecting in a loop', 'This site sent no data', 'Loading was stopped',
      ].map(text => [text, interfaceText(config.interfaceLanguage, text)]))),
      HOME_SEARCH_URL: JSON.stringify(searchTemplateFor(config)),
      CHROMIUM: process.versions.chrome,
      ELECTRON: process.versions.electron,
      NODE: process.versions.node,
      V8: process.versions.v8,
      PLATFORM: process.platform,
      ARCH: process.arch,
      PROVIDER: config.provider,
      MODEL: config.provider === 'local' ? localModelDownload.status().displayName
        : config.models[config.provider]?.trim() || 'Assistant default',
      TOOL_COUNT: String(agent.toolSpecs().length),
      PLUGIN_COUNT: String(plugins.status().filter((p) => p.loaded).length),
      MCP_COUNT: String(mcp.status(config.mcpServers).filter((m) => m.connected).length),
      USER_DATA: userDataPath,
      CONFIG_FILE: path.join(userDataPath, 'settings.json'),
      PLUGINS_DIR: plugins.directory,
      SOUL_FILE: soulPath(userDataPath),
      // `</` is escaped so a page title can never close the script element.
      HISTORY_JSON: JSON.stringify(history.search('', 500)).replace(/<\//g, '<\\/'),
      WORKSPACES_JSON: JSON.stringify(savedWorkspaces.list().slice(0, 4).map(({ id, name }) => ({ id, name }))),
      TOP_SITES_JSON: JSON.stringify(favourites(history).map(site => ({
        ...site,
        preview: win.tabs.previewFor(site.url),
      }))),
    };
  });

  const closeCalendarIpc = registerCalendarIpc(calendar,
    () => win.tabs.all.flatMap(tab => tab.liveWc ? [tab.liveWc] : []), win.reminders.webContents, height => win.setReminderHeight(height));
  calendar.on('changed', snapshot => win.setCalendarReminders(snapshot));
  calendar.ready = migrateCalendar(calendar, session.fromPartition('persist:nabsun'));
  void calendar.ready.then(() => { if (!win.window.isDestroyed()) calendar.start(); }).catch(error => console.error('[calendar] Could not load existing calendar', error));
  const resumeCalendar = () => { void calendar.ready.then(() => calendar.tick()).catch(() => {}); };
  powerMonitor.on('resume', resumeCalendar);
  win.window.once('closed', () => {
    powerMonitor.removeListener('resume', resumeCalendar);
    calendar.close(); closeCalendarIpc();
  });

  /* --------------------------------------------------- password autofill */

  // These come from the page preload, so the sender's own URL decides the
  // origin — never a value the page could choose for itself.
  const passwordOrigin = (event: IpcMainEvent | IpcMainInvokeEvent) => {
    if (event.sender.isDestroyed() || !event.senderFrame || event.senderFrame !== event.sender.mainFrame ||
        !win.tabs.all.some((tab) => tab.liveWc === event.sender)) return null;
    return PasswordStore.originOf(event.senderFrame.url);
  };
  ipcMain.handle('pw:for-origin', (event) => {
    if (!settings.get().savePasswords) return null;
    const origin = passwordOrigin(event);
    if (!origin) return null;
    const found = passwords.forOrigin(origin);
    return found.length ? found : null;
  });

  ipcMain.on('pw:used', (event, id: string) => {
    const origin = passwordOrigin(event);
    if (settings.get().savePasswords && origin && typeof id === 'string' &&
        passwords.forOrigin(origin).some((credential) => credential.id === id)) passwords.markUsed(id);
  });

  ipcMain.on('pw:capture', (event, payload: { username: string; password: string }) => {
    if (!settings.get().savePasswords) return;
    const origin = passwordOrigin(event);
    if (!origin || typeof payload?.password !== 'string' || !payload.password ||
        (payload.username !== undefined && typeof payload.username !== 'string')) return;
    // Nothing to ask about if we already hold exactly this credential.
    if (passwords.isKnown(origin, payload.username ?? '', payload.password)) return;

    win.setPendingLogin({ origin, username: payload.username ?? '', password: payload.password });
    win.send(CH.pwPrompt, {
      origin,
      username: payload.username ?? '',
      isUpdate: passwords.isUpdate(origin, payload.username ?? ''),
    });
  });

  ipcMain.on('page:continue-workspace', (event, id: unknown) => {
    if (event.sender !== win.tabs.active?.liveWc || event.senderFrame !== event.sender.mainFrame ||
        !/^nabsun:\/\/home\/?$/.test(event.senderFrame.url)) return;
    const workspace = savedWorkspaces.list().find(entry => entry.id === id);
    if (!workspace) return;
    savedWorkspaces.open(workspace.id, win.tabs);
    if (typeof workspace.chatId === 'string' && sessions.load(workspace.chatId)) {
      win.showAssistantCommand({ command: 'continue-workspace-chat', arg: workspace.chatId });
    }
  });

  ipcMain.on('page:selection', () => {
    /* reserved for the selection-aware assistant actions */
  });

  /* ------------------------------------------- browsing behaviour wiring */

  downloads.attach(session.fromPartition('persist:nabsun'));
  downloads.on('change', () => win.send(CH.downloadsChanged, downloads.list()));

  const contextMenuDeps = {
    window: win.window,
    tabs: win.tabs,
    getSettings: () => settings.get(),
    contentBounds: () => win.contentBounds,
    askAssistant: (prompt: string) => {
      win.toggleSidebar(true);
      win.send(CH.overlayCommand, { command: 'ask-selection', arg: prompt });
    },
  };
  // Every tab gets a context menu, including ones opened later.
  win.tabs.on('tab-created', (tab) => attachContextMenu(contextMenuDeps, tab));
  for (const tab of win.tabs.all) attachContextMenu(contextMenuDeps, tab);

  registerIpc(deps);
  buildMenu(deps);
  // Reserve the first-use workspace before restoring pages. The shell replays
  // this choice when ready, so a homepage cannot cover the getting-started flow.
  const setupPrompt = needsSetupPrompt(settings.get());
  if (setupPrompt) {
    win.openWorkspace('onboarding');
  }

  let menuLanguage = settings.get().interfaceLanguage;
  settings.onChange(next => {
    local.updateSelection(next.provider === 'local');
    if (next.interfaceLanguage !== menuLanguage) {
      menuLanguage = next.interfaceLanguage;
      buildMenu(deps);
    }
    win.send(CH.settingsChanged, next);
  });

  // Restore the previous window, like every browser does. Falls back to the
  // homepage on a first run or after a crash left nothing to restore.
  const sessionFile = path.join(userDataPath, 'window-session.json');
  const startup = settings.get();
  let restored = false;
  try {
    if (startup.startupBehavior === 'restore' && fs.existsSync(sessionFile)) {
      restored = win.tabs.restore(
        JSON.parse(fs.readFileSync(sessionFile, 'utf8')) as { urls: string[]; activeIndex: number },
      );
    }
  } catch (err) {
    console.error('[session] could not restore tabs:', err);
  }
  if (!restored) win.tabs.create(setupPrompt ? SETUP_LANDING_URL : startup.startupBehavior === 'restore' ? startup.homepage : 'nabsun://home');
  else if (setupPrompt) showSetupLanding(win.tabs);
  openExternalLinks = () => {
    if (quitting || win.window.isDestroyed() || !pendingExternalLinks.size) return;
    for (const url of pendingExternalLinks) win.tabs.create(url);
    pendingExternalLinks.clear();
    win.window.show();
    win.window.focus();
  };
  openExternalLinks();

  // Written on a debounce as tabs change, so a hard kill still leaves a
  // recent snapshot behind.
  let saveTimer: NodeJS.Timeout | null = null;
  const saveSession = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    if (win.window.isDestroyed()) return;
    try {
      fs.writeFileSync(sessionFile, JSON.stringify(win.tabs.snapshot()), 'utf8');
    } catch {
      /* a failed snapshot must never interrupt browsing */
    }
  };
  win.tabs.on('update', () => {
    if (saveTimer) clearTimeout(saveTimer);
    if (!win.window.isDestroyed()) saveTimer = setTimeout(saveSession, 1500);
  });
  // Capture the session before tab teardown and cancel delayed writes after it.
  win.window.on('close', saveSession);
  win.window.on('closed', () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
  });

  // Integrations start in the background: a slow MCP server or extension must
  // not delay the first paint of the browser.
  void reloadIntegrations();
  void extensions.loadAll().then(() => win.send(CH.extChanged, extensions.status()));

  let copilotShutdown: Promise<void> | undefined;
  let readyToQuit = false;
  // macOS can request quit during logout without a powerMonitor notification.
  // Never veto a macOS quit just to wait for Copilot.
  let systemShutdown = false;
  if (process.platform === 'linux') powerMonitor.on('shutdown', () => { systemShutdown = true; });
  app.on('before-quit', event => {
    const mustClose = process.platform === 'darwin' || systemShutdown;
    if (readyToQuit || mustClose) win.prepareToQuit();
    if (readyToQuit) return;
    if (!mustClose) event.preventDefault();
    if (copilotShutdown) return;
    accounts.cancelAll();
    agent.abortAll();
    approvals.denyAll();
    localFiles.clear();
    questions.cancelAll();
    // A stranded llama-server would keep a gigabyte of weights resident.
    local.shutdown();
    settings.flush();
    history.flush();
    passwords.flush();
    calendar.close();
    bridge.stop();
    void mcp.shutdown();
    plugins.shutdown();
    if (mustClose) {
      readyToQuit = true;
      void copilot.close().catch(() => {});
      return;
    }
    let timeout: ReturnType<typeof setTimeout> | undefined;
    copilotShutdown = Promise.race([
      copilot.close().catch(() => {}),
      new Promise<void>(resolve => { timeout = setTimeout(resolve, 3_000); }),
    ]).finally(() => {
      clearTimeout(timeout);
      readyToQuit = true;
      app.quit();
    });
  });
}

/**
 * Tiles for the new tab page: bookmarks the user put on the bar first, since
 * those are a deliberate choice, then most-visited sites to fill the grid.
 */
function favourites(history: HistoryStore): { url: string; title: string }[] {
  const out: { url: string; title: string }[] = [];
  const seen = new Set<string>();

  for (const bm of history.bookmarks()) {
    if (bm.onBar === false || seen.has(bm.url)) continue;
    seen.add(bm.url);
    out.push({ url: bm.url, title: bm.title });
  }
  for (const site of history.topSites(12)) {
    if (seen.has(site.url)) continue;
    seen.add(site.url);
    out.push({ url: site.url, title: site.title });
  }
  return out.slice(0, 12);
}

/** A small, honest tracker blocklist plus a conservative permission policy. */



async function configureSession(settings: SettingsStore,sites:SitePermissions) {
  const ses = session.fromPartition('persist:nabsun');
  try{await applyBrowserNetwork(ses,settings.get().browserNetwork??defaultNetwork)}catch{await applyBrowserNetwork(ses,defaultNetwork);console.warn('[network] Invalid saved proxy settings; using the system network settings.')}

  applyTrackerBlocking(ses, () => settings.get());

  applyPermissionPolicy(ses,sites);

  // A bad certificate is not something to click through casually: refuse it and
  // let did-fail-load render the explanation page.
  app.on('certificate-error', (event, _wc, _url, _error, _cert, callback) => {
    event.preventDefault();
    console.warn('[security] rejected a website certificate');
    callback(false);
  });

  new NetworkAuth(ses).install();

  // Use Electron/Chromium's native user agent and client hints. In particular,
  // do not claim Windows on macOS/Linux or rewrite only low-entropy hints.
}

function zoomActive(deps: IpcDeps, direction: 'in' | 'out' | 'reset') {
  if (deps.win.assistant.webContents.isFocused()) {
    deps.win.zoomAssistant(direction === 'reset' ? null : direction === 'in' ? 0.1 : -0.1);
    return;
  }
  const id = deps.win.tabs.activeTabId;
  if (id) deps.win.tabs.zoom(id, direction);
}

/**
 * A tab change the *user* made, from the menu or a keyboard shortcut.
 *
 * The agent has to hear about it for the same reason a click does: it drops any
 * tab the assistant had chosen earlier, so "this page" keeps meaning the page
 * in front of the user. Clicking a tab went through IPC and told the agent;
 * Ctrl+Tab called TabManager directly and did not.
 */
function switchTab(deps: IpcDeps, change: () => void): void {
  change();
  deps.agent.userSwitchedTab();
}

function buildMenu(deps: IpcDeps) {
  const run = (command: string) => () => handleCommand(deps, command);
  const locale = deps.settings.get().interfaceLanguage;
  const menu = Menu.buildFromTemplate(localizedMenu([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: run('new-tab') },
        { label: 'Move Tab to New Window', click: run('detach-tab') },
        { label: 'New Private Window', accelerator: 'CmdOrCtrl+Shift+N', click: run('new-private-window') },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: run('close-tab') },
        { type: 'separator' },
        { label: 'Save Page As…', accelerator: 'CmdOrCtrl+S', click: run('save-page') },
        { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: () => deps.win.tabs.active?.wc.print() },
        { type: 'separator' },
        { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: run('open-settings') },
        {
          label: 'Clear Browsing Data…',
          accelerator: 'CmdOrCtrl+Shift+Delete',
          click: run('clear-data'),
        },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        { label: 'Find in Page', accelerator: 'CmdOrCtrl+F', click: run('find') },
      ],
    },
    {
      label: 'Tabs',
      submenu: [
        // Every one of these is the user changing which tab they are on, so
        // they notify the agent exactly as clicking a tab does. Going straight
        // to TabManager meant switching by mouse and by keyboard left the
        // assistant pointing at different tabs.
        {
          label: 'Next Tab',
          accelerator: 'Control+Tab',
          click: () => switchTab(deps, () => deps.win.tabs.cycle(1)),
        },
        {
          label: 'Previous Tab',
          accelerator: 'Control+Shift+Tab',
          click: () => switchTab(deps, () => deps.win.tabs.cycle(-1)),
        },
        {
          label: 'Reopen Closed Tab',
          accelerator: 'CmdOrCtrl+Shift+T',
          click: () => switchTab(deps, () => deps.win.tabs.reopenLast()),
        },
        { type: 'separator' },
        // Ctrl+1..8 pick a tab by position; Ctrl+9 jumps to the last one,
        // matching every other browser.
        ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
          label: interfaceText(locale, 'Tab {number}').replace('{number}', String(n)),
          accelerator: `CmdOrCtrl+${n}`,
          click: () => switchTab(deps, () => deps.win.tabs.activateByIndex(n - 1)),
          visible: false,
        })),
        {
          label: 'Last Tab',
          accelerator: 'CmdOrCtrl+9',
          click: () => switchTab(deps, () => deps.win.tabs.activateByIndex(-1)),
          visible: false,
        },
        {
          label: 'Duplicate Tab',
          click: () => {
            const id = deps.win.tabs.activeTabId;
            if (id) deps.win.tabs.duplicate(id);
          },
        },
      ],
    },
    {
      label: 'View',
      submenu: [
        // Alt+Left/Right, as every browser binds them. The toolbar arrows were
        // the only way to go back, which is not where anyone reaches first.
        { label: 'Back', accelerator: 'Alt+Left', click: run('back') },
        { label: 'Forward', accelerator: 'Alt+Right', click: run('forward') },
        { label: 'Home', accelerator: 'Alt+Home', click: run('home') },
        { label: 'Tracking protection for this site…', click: run('site-tracking-protection') },
        { type: 'separator' },
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: run('reload') },
        {
          label: 'Hard Reload',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => deps.win.tabs.active?.reload(true),
        },
        {
          label: 'Stop',
          accelerator: 'Escape',
          click: () => deps.win.tabs.active?.wc.stop(),
        },
        { type: 'separator' },
        {
          label: 'Zoom In',
          accelerator: 'CmdOrCtrl+Plus',
          click: () => zoomActive(deps, 'in'),
        },
        // Chrome accepts both the shifted and unshifted key for zoom in.
        {
          label: interfaceText(locale, 'Zoom In') + ' (=)',
          accelerator: 'CmdOrCtrl+=',
          click: () => zoomActive(deps, 'in'),
          visible: false,
        },
        {
          label: 'Zoom Out',
          accelerator: 'CmdOrCtrl+-',
          click: () => zoomActive(deps, 'out'),
        },
        {
          label: 'Actual Size',
          accelerator: 'CmdOrCtrl+0',
          click: () => zoomActive(deps, 'reset'),
        },
        { type: 'separator' },
        {
          label: 'History',
          accelerator: process.platform === 'darwin' ? 'Cmd+Y' : 'Ctrl+H',
          click: () => deps.win.tabs.create('nabsun://history'),
        },
        {
          label: 'Bookmark This Page',
          accelerator: 'CmdOrCtrl+D',
          click: () => handleCommand(deps, 'bookmark-page'),
        },
        {
          label: 'Bookmarks',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: () => handleCommand(deps, 'open-bookmarks'),
        },
        {
          label: 'Show Bookmarks Bar',
          accelerator: 'CmdOrCtrl+Shift+B',
          click: () => deps.win.toggleBookmarksBar(),
        },
        {
          label: 'Saved Passwords',
          click: () => handleCommand(deps, 'open-passwords'),
        },
        {
          label: 'Full Screen',
          accelerator: 'F11',
          click: () => deps.win.window.setFullScreen(!deps.win.window.isFullScreen()),
        },
        {
          label: 'Downloads',
          accelerator: 'CmdOrCtrl+J',
          click: () => {
            deps.win.toggleSidebar(true);
            deps.win.send(CH.overlayCommand, { command: 'open-downloads' });
          },
        },
        {
          label: 'View Source',
          accelerator: 'CmdOrCtrl+U',
          click: run('view-source'),
        },
        { type: 'separator' },
        {
          label: 'Open Address Bar',
          accelerator: 'CmdOrCtrl+L',
          click: () => deps.win.showOverlay('omnibox', { query: deps.win.tabs.active?.wc.getURL() ?? '' }),
        },
        {
          label: 'Command Palette',
          accelerator: 'CmdOrCtrl+Shift+P',
          click: () => deps.win.showOverlay('palette', {workflows:deps.dataWorkspace?.workflows.list().map(({id,name})=>({id,name}))??[]}),
        },
        { type: 'separator' },
        { label: 'Toggle Assistant', accelerator: 'CmdOrCtrl+Shift+A', click: run('toggle-sidebar') },
        { type: 'separator' },
        { label: 'Toggle Page Developer Tools', accelerator: 'F12', click: run('devtools') },
      ],
    },
    {
      label: 'Developer',
      submenu: [
        { label: 'Toggle Page Developer Tools', accelerator: process.platform === 'darwin' ? 'Alt+Cmd+I' : 'Ctrl+Shift+I', click: run('devtools') },
        { label: 'Open Page Developer Tools in a Separate Window', click: run('devtools-detached') },
        { label: 'View Page Source', click: run('view-source') },
        { type: 'separator' },
        { label: 'Inspect Nabsun Browser UI', click: () => {
          if (!deps.win.window.isDestroyed() && !deps.win.shell.webContents.isDestroyed()) deps.win.shell.webContents.openDevTools({ mode: 'detach' });
        } },
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'About Nabsun', click: () => {
          deps.win.openWorkspace('settings');
          deps.win.send(CH.overlayCommand, { command: 'reveal-settings', arg: 'about' });
        } },
        { label: 'Send feedback', click: () => {
          deps.win.openWorkspace('settings');
          deps.win.send(CH.overlayCommand, { command: 'reveal-settings', arg: 'feedback' });
        } },
        { label: 'Automatic crash reports…', click: () => void toggleCrashReporting() },
        { type: 'separator' },
        { label: 'Plugins Folder', click: () => void shell.openPath(deps.plugins.directory) },
        { label: 'Profile Folder', click: () => void shell.openPath(app.getPath('userData')) },
      ],
    },
  ], locale));
  deps.win.browserMenu = menu;
  Menu.setApplicationMenu(menu);
}

app.whenReady().then(boot).catch((err) => {
  console.error('[main] failed to start:', err);
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (appWindow) {
    appWindow.window.show();
    appWindow.window.focus();
  }
});






