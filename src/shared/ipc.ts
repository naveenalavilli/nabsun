import type { RibbonAction, RibbonResult } from './browserRibbon';
import type {DatasetSummary,Workflow,RecordedTask,Batch,BatchReport} from './workflows';
import type { UpdateStatus } from './updates';
import type { LocalModelId, LocalModelStatus } from './localModel';
import type {LocalFolder} from './localFiles';
import type {VoiceAvailability,VoiceEvent} from './voice';
import type {
  AttachedFile,
  AgentEvent,
  AccountStatus,
  AgentExtension,
  AgentQuestion,
  ApprovalDecision,
  ApprovalRequest,
  SessionToolGrant,
  Bookmark,
  BridgeInfo,
  ChatSession,
  ConfigActionResult,
  ClearDataRequest,
  ConfigPaths,
  DownloadEntry,
  ExtensionStatus,
  HistoryEntry,
  McpStatus,
  OmniboxSuggestion,
  PasswordPrompt,
  PluginStatus,
  ProviderId,
  ProviderStatus,
  PromptQueueState,
  SavedLogin,
  SavedWorkspace,
  ScheduledTask,
  ScheduledTaskInput,
  Settings,
  TabState,
  ToolSpec,
  WindowState,
} from './types';

/** Renderer -> main, request/response. */
export const CH = {
  ribbonAction: 'window:ribbon-action',
  sitePermissionsSet: 'site-permissions:set',
  mediaStatus: 'site-permissions:media-status',
  mediaSettings: 'site-permissions:media-settings',
  scheduledTasksList: 'scheduled-tasks:list',
  scheduledTaskSave: 'scheduled-tasks:save',
  scheduledTaskEnable: 'scheduled-tasks:enable',
  scheduledTaskRemove: 'scheduled-tasks:remove',
  scheduledTaskStop: 'scheduled-tasks:stop',
  scheduledTaskRunNow: 'scheduled-tasks:run-now',
  scheduledTasksChanged: 'scheduled-tasks:changed',
  scheduledTaskMarkRead: 'scheduled-tasks:mark-read',
  savedWorkspaceList: 'saved-workspace:list',
  savedWorkspaceCandidates: 'saved-workspace:candidates',
  savedWorkspaceSave: 'saved-workspace:save',
  savedWorkspaceRename: 'saved-workspace:rename',
  savedWorkspaceRemove: 'saved-workspace:remove',
  savedWorkspaceRemovePage: 'saved-workspace:remove-page',
  savedWorkspaceOpen: 'saved-workspace:open',
  activityList:'activity:list',
  activityExport:'activity:export',
  sitePermissionsList:'site-permissions:list',
  sitePermissionsRevoke:'site-permissions:revoke',
  updateCheck: 'updates:check',
  updateDownload: 'updates:download',
  automaticUpdateStatus: 'updates:automatic-status',
  automaticUpdateChanged: 'updates:automatic-changed',
  updateRestart: 'updates:restart',
  // shell lifecycle
  shellReady: 'shell:ready',
  windowState: 'window:state', // main -> renderer push

  // tabs
  tabNew: 'tab:new',
  tabClose: 'tab:close',
  tabMenu: 'tab:menu',
  tabDragOut: 'tab:drag-out',
  tabDropBack: 'tab:drop-back',
  tabActivate: 'tab:activate',
  tabReorder: 'tab:reorder',
  tabNavigate: 'tab:navigate',
  tabBack: 'tab:back',
  tabForward: 'tab:forward',
  tabReload: 'tab:reload',
  tabStop: 'tab:stop',
  tabMute: 'tab:mute',
  tabPin: 'tab:pin',
  tabDuplicate: 'tab:duplicate',

  // window chrome
  winMinimize: 'win:minimize',
  winMenu: 'win:menu',
  googleSignInHelp: 'win:google-sign-in-help',
  siteControlsMenu: 'win:site-controls-menu',
  winMaximize: 'win:maximize',
  winClose: 'win:close',
  sidebarToggle: 'sidebar:toggle',
  sidebarResize: 'sidebar:resize',
  starterPrompt: 'window:starter-prompt',
  workspace: 'window:workspace',
  pageDevTools: 'window:page-devtools',
  assistantView: 'assistant:view',
  assistantDetach: 'assistant:detach',

  // find in page
  findStart: 'find:start',
  findNext: 'find:next',
  findStop: 'find:stop',
  findResult: 'find:result', // main -> renderer push

  // omnibox
  omniboxSuggest: 'omnibox:suggest',

  // agent
  agentSend: 'agent:send',
  agentAbort: 'agent:abort',
  agentQueue: 'agent:queue',
  agentCancelQueued: 'agent:cancel-queued',
  agentEvent: 'agent:event', // main -> renderer push
  agentTools: 'agent:tools',
  agentApprovalRequest: 'agent:approval-request', // main -> renderer push
  agentApprovalResolve: 'agent:approval-resolve',
  agentSessionGrants: 'agent:session-grants',
  agentRevokeSessionTool: 'agent:revoke-session-tool',
  agentQuestion: 'agent:question', // main -> renderer push
  agentAnswer: 'agent:answer',
  agentAttachPage: 'agent:attach-page',
  localFolderChoose:'local-folders:choose',
  localFolderList:'local-folders:list',
  localFolderRevoke:'local-folders:revoke',
  localFolderChanged:'local-folders:changed',
  fileAttach:'files:attach',
  fileList:'files:list',
  filePreview:'files:preview',
  fileRemove:'files:remove',
  voiceAvailability:'voice:availability',
  voiceStart:'voice:start',
  voiceRecordingStarted:'voice:recording-started',
  voiceTranscribe:'voice:transcribe',
  voiceStop:'voice:stop',
  voiceEvent:'voice:event',
  dataOpen:'data:open',
  dataContext:'data:context',
  dataList:'data:list',
  dataPreview:'data:preview',
  dataAttach:'data:attach',
  dataPaste:'data:paste',
  workflowList:'workflow:list',
  workflowTrace:'workflow:trace',
  workflowSave:'workflow:save-trace',
  workflowUpdate:'workflow:update',
  workflowImport:'workflow:import',
  workflowExport:'workflow:export',
  workflowScope:'workflow:scope',
  batchList:'batch:list',
  batchStart:'batch:start',
  batchControl:'batch:control',
  batchReport:'batch:report',
  batchExport:'batch:export',
  batchChanged:'batch:changed',

  // sessions
  sessionList: 'session:list',
  sessionLoad: 'session:load',
  sessionNew: 'session:new',
  sessionDelete: 'session:delete',
  sessionRename: 'session:rename',
  sessionExport: 'session:export',
  savedPromptList: 'saved-prompts:list',
  savedPromptSave: 'saved-prompts:save',
  savedPromptRemove: 'saved-prompts:remove',

  // settings + credentials
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  pickDownloadDirectory: 'settings:pick-download-directory',
  loginItemStatus: 'settings:login-item-status',
  loginItemSet: 'settings:login-item-set',
  defaultBrowserStatus: 'settings:default-browser-status',
  setDefaultBrowser: 'settings:set-default-browser',
  localModelStatus: 'local-model:status',
  localModelDownload: 'local-model:download',
  localModelSelect: 'local-model:select',
  localModelWarmUp: 'local-model:warm-up',
  localModelCancel: 'local-model:cancel',
  localModelRemove: 'local-model:remove',
  localModelDiscardPartial: 'local-model:discard-partial',
  localModelChanged: 'local-model:changed',
  settingsChanged: 'settings:changed', // main -> renderer push
  credsStatus: 'creds:status',
  copilotModels: 'copilot:models',
  credsSet: 'creds:set',
  credsClear: 'creds:clear',

  // configuration file management
  configExport: 'config:export',
  configImport: 'config:import',
  configReset: 'config:reset',
  configPaths: 'config:paths',
  configRuntime: 'config:runtime',
  feedbackSubmit: 'feedback:submit',
  configOpenFolder: 'config:open-folder',
  soulOpen: 'soul:open',

  // external agent bridge
  bridgeInfo: 'bridge:info',

  // downloads
  downloadsChanged: 'downloads:changed', // main -> renderer push
  downloadsList: 'downloads:list',
  downloadsCancel: 'downloads:cancel',
  downloadsPause: 'downloads:pause',
  downloadsOpen: 'downloads:open',
  downloadsReveal: 'downloads:reveal',
  downloadsClear: 'downloads:clear',
  downloadsFolder: 'downloads:folder',

  // extensions
  extList: 'ext:list',
  extAdd: 'ext:add',
  extRemove: 'ext:remove',
  extToggle: 'ext:toggle',
  extReload: 'ext:reload',
  extOpenFolder: 'ext:open-folder',
  extAction: 'ext:action', // open an extension's toolbar popup
  extChanged: 'ext:changed', // main -> renderer push
  agentExtList: 'agent-ext:list',
  acctStatus: 'acct:status',
  acctLogin: 'acct:login',
  acctLogout: 'acct:logout',
  acctCancel: 'acct:cancel',
  acctEvent: 'acct:event', // main -> renderer push
  agentExtActivate: 'agent-ext:activate',

  // integrations
  mcpStatus: 'mcp:status',
  mcpReload: 'mcp:reload',
  mcpApprove:'mcp:approve',
  mcpRevoke:'mcp:revoke',
  pluginStatus: 'plugin:status',
  pluginReload: 'plugin:reload',
  pluginApprove:'plugin:approve',
  pluginRevoke:'plugin:revoke',
  pluginOpenFolder: 'plugin:open-folder',

  // passwords
  pwList: 'pw:list',
  pwReveal: 'pw:reveal',
  pwRemove: 'pw:remove',
  pwEdit: 'pw:edit',
  pwImport: 'pw:import',
  pwExport: 'pw:export',
  pwGenerate: 'pw:generate',
  pwBreachCheck: 'pw:breach-check',
  pwSave: 'pw:save',
  pwPrompt: 'pw:prompt', // main -> renderer push
  pwDismiss: 'pw:dismiss',
  /** main -> renderer: something the user must be told about, e.g. a save that refused. */
  notice: 'ui:notice',

  // browsing data
  dataClear: 'data:clear',

  // history / bookmarks
  historySearch: 'history:search',
  historyClear: 'history:clear',
  historyRemoveEntry: 'history:remove-entry',
  historyRemoveRange: 'history:remove-range',
  continueHttp: 'https:continue',
  bookmarkList: 'bookmark:list',
  bookmarkAdd: 'bookmark:add',
  bookmarkImport: 'bookmark:import',
  browserImportProfiles: 'browser-import:profiles',
  browserImport: 'browser-import:run',
  bookmarkExport: 'bookmark:export',
  bookmarkRemove: 'bookmark:remove',
  bookmarkUpdate: 'bookmark:update',
  bookmarkReorder: 'bookmark:reorder',
  bookmarkFolders: 'bookmark:folders',
  bookmarksChanged: 'bookmark:changed', // main -> renderer push
  bookmarkBarToggle: 'bookmark:bar-toggle',

  // overlay
  overlayShow: 'overlay:show',
  overlayOpen: 'overlay:open',
  overlayClose: 'overlay:close',
  overlayCommand: 'overlay:command',
} as const;

/** A message the user has to see, because an action did not do what it looked like. */
export interface UiNotice {
  kind: 'error' | 'info';
  message: string;
}

/**
 * What happened to a credential save.
 *
 * Not `void`: without a keychain the key is held for this session only, and a
 * caller that ignores the outcome would show a saved-looking UI for something
 * that will be gone on restart.
 */
export interface CredentialSaveResult {
  ok: boolean;
  /** Kept in memory for this session, but not written to disk. */
  sessionOnly?: boolean;
  error?: string;
}

/** The surface exposed on `window.nabsun` inside the shell renderer. */
export interface ShellApi {
  activity:{list(day?:string):Promise<{days:string[];records:import('./types').ActivityRecord[]}>;export(day:string):Promise<void>};
  sitePermissions:{list():Promise<{origin:string;capability:string;allowed:boolean}[]>;revoke(origin?:string):Promise<void>;
    set(origin:string,capability:string,value:'ask'|'allow'|'block'):Promise<void>;
    mediaStatus():Promise<{camera:string;microphone:string;canOpenSettings:boolean}>;
    openMediaSettings(device:'camera'|'microphone'|'location'):Promise<void>;
  };
  readonly platform: string;
  updates: {
    check(manual?: boolean): Promise<UpdateStatus>;
    download(): Promise<void>;
    automaticStatus(): Promise<import('./updates').AutomaticUpdateStatus>;
    onAutomaticChanged(cb: (status: import('./updates').AutomaticUpdateStatus) => void): () => void;
    restart(): Promise<void>;
  };
  onWindowState(cb: (state: WindowState) => void): () => void;
  onAgentEvent(cb: (event: AgentEvent) => void): () => void;
  onApprovalRequest(cb: (req: ApprovalRequest) => void): () => void;
  onQuestion(cb: (question: AgentQuestion) => void): () => void;
  onSettingsChanged(cb: (settings: Settings) => void): () => void;
  onFindResult(cb: (r: { activeMatch: number; matches: number }) => void): () => void;
  onCommand(cb: (command: string, arg?: unknown) => void): () => void;
  onNotice(cb: (notice: UiNotice) => void): () => void;

  ready(): void;

  scheduledTasks: {
    markRead(id: string, through: number): Promise<void>;
    list(): Promise<ScheduledTask[]>;
    save(input: ScheduledTaskInput, id?: string): Promise<void>;
    setEnabled(id: string, enabled: boolean): Promise<void>;
    remove(id: string): Promise<void>;
    stop(id: string): Promise<void>;
    runNow(id: string): Promise<void>;
    onChanged(cb: () => void): () => void;
  };
  savedWorkspaces: {
    list(): Promise<SavedWorkspace[]>;
    candidates(): Promise<TabState[]>;
    save(name: string, ids: string[], chatId?: string): Promise<SavedWorkspace>;
    removePage(id: string, index: number, expectedPages: string): Promise<SavedWorkspace>;
    rename(id: string, name: string): Promise<void>;
    remove(id: string): Promise<void>;
    open(id: string): Promise<string[]>;
  };
  tabs: {
    create(url?: string, opts?: { background?: boolean }): Promise<string>;
    close(id: string): void;
    showMenu(id: string): void;
    dragOut(id: string): void;
    dropBack(id: string, index: number): void;
    activate(id: string): void;
    reorder(id: string, toIndex: number): void;
    navigate(id: string, input: string): void;
    back(id: string): void;
    forward(id: string): void;
    reload(id: string, hard?: boolean): void;
    stop(id: string): void;
    mute(id: string, muted: boolean): void;
    pin(id: string, pinned: boolean): void;
    duplicate(id: string): void;
  };

  window: {
    ribbonAction(action: RibbonAction): Promise<RibbonResult>;
    showMenu(): void;
    googleSignInHelp(): Promise<void>;
    showSiteControls(x: number, y: number): void;
    minimize(): void;
    maximize(): void;
    close(): void;
    toggleSidebar(open?: boolean): void;
    resizeSidebar(width: number): void;
    prefillAssistant(prompt: string): void;
    openWorkspace(name: 'settings' | 'onboarding' | 'workflows' | 'activity' | null, target?: 'approvals' | 'assistant-choice' | 'company-ai' | 'updates'): void;
    openAssistantView(name: string): void;
    detachAssistant(detached: boolean): void;
    pageDevTools(action: 'toggle' | 'detach'): void;
    /** Asks the main process to attach the overlay view (omnibox / palette). */
    showOverlay(kind: 'omnibox' | 'palette', payload?: unknown): void;
  };

  find: {
    start(query: string, forward?: boolean): void;
    next(forward: boolean): void;
    stop(): void;
  };

  omnibox: {
    suggest(query: string): Promise<OmniboxSuggestion[]>;
  };

  agent: {
    send(sessionId: string, text: string, opts?: { attachPage?: boolean }): void;
    abort(sessionId: string): void;
    queue(sessionId: string): Promise<PromptQueueState>;
    cancelQueued(sessionId: string, id: string): Promise<boolean>;
    tools(): Promise<ToolSpec[]>;
    resolveApproval(id: string, decision: ApprovalDecision): void;
    sessionGrants(sessionId:string):Promise<SessionToolGrant[]>;
    revokeSessionTool(sessionId:string,toolName:string,source?:string):Promise<void>;
    /** Answers a question from the assistant; null means the user skipped it. */
    answer(id: string, text: string | null): void;
  };

  workflows:{
    open(scope:string,workflowId?:string):Promise<void>;
    context():Promise<string|null>;
    onScope(cb:(scope:{scope:string;workflowId?:string})=>void):()=>void;
    onChanged(cb:(batch:Batch)=>void):()=>void;
    datasets(scope:string):Promise<DatasetSummary[]>;
    preview(scope:string,id:string):Promise<Record<string,string>[]>;
    attach(scope:string):Promise<DatasetSummary|null>;
    paste(scope:string,text:string,name:string):Promise<DatasetSummary>;
    list():Promise<Workflow[]>;
    trace(scope:string):Promise<RecordedTask>;
    saveTrace(scope:string,name:string,successText:string,datasetId?:string,variables?:Record<string,string>):Promise<Workflow>;
    update(workflow:Workflow):Promise<void>;
    import():Promise<Workflow|null>;
    export(id:string):Promise<void>;
    batches(scope:string):Promise<Batch[]>;
    start(spec:{scope:string;datasetId:string;workflowId?:string;taskTemplate?:string;successText?:string;stepBudget?:number;tokenBudget?:number;timeBudgetMs?:number;maxConsecutiveFailures?:number}):Promise<Batch>;
    control(scope:string,id:string,action:'pause'|'resume'|'stop'|'skip'|'complete'|'review-skip'|'retry'):Promise<void>;
    report(scope:string,id:string):Promise<BatchReport>;
    exportReport(scope:string,id:string,format:'csv'|'json'):Promise<void>;
  };

  localFolders:{
    choose(sessionId:string):Promise<LocalFolder|null>;
    list(sessionId:string):Promise<LocalFolder[]>;
    revoke(sessionId:string,id:string):Promise<void>;
    onChanged(callback:(event:{sessionId:string})=>void):()=>void;
  };
  files:{
    preview(sessionId:string,id:string):Promise<string|null>;
    attach(sessionId:string):Promise<AttachedFile[]>;
    list(sessionId:string):Promise<AttachedFile[]>;
    remove(sessionId:string,fileId:string):Promise<void>;
  };
  voice:{
    availability():Promise<VoiceAvailability>;
    start(sessionId:string,requestId:string,language:string):Promise<boolean>;
    recordingStarted(requestId:string):Promise<boolean>;
    transcribe(requestId:string,pcm:Int16Array):Promise<void>;
    stop(requestId:string):void;
    onEvent(callback:(event:VoiceEvent)=>void):()=>void;
  };

  sessions: {
    list(query?: string): Promise<import('./types').ChatHistoryItem[]>;
    load(id: string): Promise<ChatSession | null>;
    create(): Promise<ChatSession>;
    remove(id: string): Promise<void>;
    rename(id: string, title: string): Promise<void>;
    export(id: string): Promise<boolean>;
  };
  savedPrompts: {
    list(): Promise<import('./types').SavedPrompt[]>;
    save(name: string, text: string, id?: string): Promise<void>;
    remove(id: string): Promise<void>;
  };

  settings: {
    pickDownloadDirectory(): Promise<string | null>;
    loginItemStatus(): Promise<boolean | null>;
    setLoginItem(enabled: boolean): Promise<boolean>;
    defaultBrowserStatus(): Promise<boolean | null>;
    setDefaultBrowser(): Promise<boolean>;
    get(): Promise<Settings>;
    set(patch: Partial<Settings>): Promise<Settings>;
    credentialStatus(): Promise<ProviderStatus[]>;
    copilotModels(): Promise<{ id: string; name: string }[]>;
    setCredential(provider: ProviderId, key: string): Promise<CredentialSaveResult>;
    clearCredential(provider: ProviderId): Promise<void>;
  };

  localModel: {
    status(): Promise<LocalModelStatus>;
    select(id: LocalModelId): Promise<LocalModelStatus>;
    warmUp(): void;
    download(id?: LocalModelId): Promise<LocalModelStatus>;
    cancel(): void;
    remove(): Promise<LocalModelStatus>;
    discardPartial(): Promise<LocalModelStatus>;
    onStatus(cb: (status: LocalModelStatus) => void): () => void;
  };

  config: {
    /** Writes the current configuration to a file the user picks. */
    export(): Promise<ConfigActionResult>;
    /** Reads a configuration file the user picks and applies it. */
    import(): Promise<ConfigActionResult>;
    reset(): Promise<Settings>;
    paths(): Promise<ConfigPaths>;
    runtime(): Promise<{ engine: Record<string, string>; assistant: Record<string, string> }>;
    submitFeedback(input: { category: string; message: string; email: string; diagnostics: boolean }): Promise<void>;
    openFolder(): void;
    /** Opens soul.md in the user's editor, creating it first if absent. */
    openSoul(): void;
    /** Connection details so an external agent can drive this browser. */
    bridge(): Promise<BridgeInfo>;
  };

  extensions: {
    onChanged(cb: (items: ExtensionStatus[]) => void): () => void;
    list(): Promise<ExtensionStatus[]>;
    /** Opens a folder picker and loads the unpacked extension it contains. */
    add(): Promise<{ ok: boolean; error?: string; name?: string; cancelled?: boolean }>;
    remove(path: string): Promise<ExtensionStatus[]>;
    setEnabled(path: string, enabled: boolean): Promise<ExtensionStatus[]>;
    reload(): Promise<ExtensionStatus[]>;
    openFolder(path: string): void;
    /** Shows the extension's toolbar popup, anchored under the given x. */
    openAction(id: string, anchorX: number): void;
  };

  accounts: {
    onEvent(cb: (e: {
      provider: ProviderId;
      message?: string;
      chunk?: string;
      /** A sign-in URL the browser should open in a tab. */
      url?: string;
      /** A device code for the user to enter on the sign-in page. */
      code?: string;
      done?: boolean;
      ok?: boolean;
      error?: string;
    }) => void): () => void;
    status(provider: ProviderId): Promise<AccountStatus>;
    connect(provider: ProviderId, mode: 'browser' | 'device' | 'apiKey' | 'repair', apiKey?: string): void;
    disconnect(provider: ProviderId): Promise<{ ok: boolean; error?: string }>;
    cancel(provider: ProviderId): void;
  };

  agentExtensions: {
    list(): Promise<AgentExtension[]>;
    /** Makes this backend the one the assistant uses. */
    activate(id: ProviderId): Promise<AgentExtension[]>;
  };

  integrations: {
    mcpStatus(): Promise<McpStatus[]>;
    mcpReload(): Promise<McpStatus[]>;
    mcpApprove(name:string,fingerprint:string):Promise<McpStatus[]>;
    mcpRevoke(name:string):Promise<McpStatus[]>;
    pluginStatus(): Promise<PluginStatus[]>;
    pluginReload(): Promise<PluginStatus[]>;
    pluginApprove(id:string,fingerprint:string):Promise<PluginStatus[]>;
    pluginRevoke(id:string):Promise<PluginStatus[]>;
    openPluginFolder(): void;
  };

  downloads: {
    onChanged(cb: (items: DownloadEntry[]) => void): () => void;
    list(): Promise<DownloadEntry[]>;
    cancel(id: string): void;
    togglePause(id: string): void;
    open(id: string): void;
    reveal(id: string): void;
    clearFinished(): void;
    openFolder(): void;
  };

  passwords: {
    edit(input: { origin: string; username: string; password: string }, id?: string): Promise<SavedLogin>;
    importCsv(): Promise<{ added: number; skipped: number } | null>;
    exportCsv(): Promise<boolean>;
    generate(): Promise<string>;
    checkBreach(id: string): Promise<boolean | null>;
    onPrompt(cb: (p: PasswordPrompt) => void): () => void;
    list(): Promise<SavedLogin[]>;
    reveal(id: string): Promise<string | null>;
    remove(id: string): Promise<SavedLogin[]>;
    /** Confirms the save offered by onPrompt. */
    confirmSave(): void;
    dismissPrompt(): void;
  };

  data: {
    historySearch(q: string, limit?: number): Promise<HistoryEntry[]>;
    historyClear(): Promise<void>;
    bookmarks(): Promise<Bookmark[]>;
    importBookmarks(): Promise<number | null>;
    browserImportProfiles(): Promise<import('./browserImport').BrowserImportProfile[]>;
    importBrowserProfile(id: string | null, categories: import('./browserImport').BrowserImportCategory[]): Promise<import('./browserImport').BrowserImportResult | null>;
    exportBookmarks(): Promise<boolean>;
    addBookmark(url: string, title: string): Promise<Bookmark>;
    removeBookmark(id: string): Promise<void>;
    updateBookmark(id: string, patch: Partial<Bookmark>): Promise<Bookmark[]>;
    reorderBookmark(id: string, toIndex: number): Promise<Bookmark[]>;
    bookmarkFolders(): Promise<string[]>;
    onBookmarksChanged(cb: (items: Bookmark[]) => void): () => void;
    toggleBookmarksBar(visible?: boolean): void;
    clear(request: ClearDataRequest): Promise<void>;
  };
}

declare global {
  interface Window {
    nabsun: ShellApi;
  }
}






