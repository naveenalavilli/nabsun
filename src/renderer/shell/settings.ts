import { isImeKey } from './keyboard';
import { appendLanguageOptions, languagePicker, t, translateUI } from './i18n';
import { isAssistantReplyLanguage } from '../../shared/interfaceLanguage';
import { searchEngines, validSearchTemplate } from '../../shared/searchEngines';
import { isPageZoom, pageZoomOptions } from '../../shared/pageZoom';
import { browserImportCategories } from '../../shared/browserImport';
import type { ProviderId, ProviderStatus, Settings } from '../../shared/types';
import { isOnDevice } from '../../shared/types';
import { modelPicker } from './model-picker';
import { appearanceSelector } from './appearance';
import { updatesSection } from './updates';
import { AssistantsView } from './extensions';
import { APPROVAL_MODES, ASSISTANT_ACCOUNT_NAMES, approvalMode, approvalSettings, assistantSelection, type AssistantApprovalMode } from '../../shared/assistantSettings';
import { LOCAL_MODEL, localModelSize, type LocalModelStatus } from '../../shared/localModel';
import { localModelPicker } from './localModelPicker';
import { ActivityView } from './activity';
import { version as appVersion } from '../../../package.json';

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const child of children) node.append(child);
  return node;
};

const categoryIcons: Record<string, string> = {
  overview: 'M12 3v4m0 10v4M3 12h4m10 0h4m-9-5 1.5 3.5L17 12l-3.5 1.5L12 17l-1.5-3.5L7 12l3.5-1.5Z',
  model: 'M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8l-5 4v-4H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm3 6h8',
  language: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0Zm0 0h18M12 3a17 17 0 0 1 0 18 17 17 0 0 1 0-18Z',
  appearance: 'M4 5h16v14H4Zm0 4h16m-9 0v10',
  assistant: 'M12 3l8 4v5c0 4-3 7-8 9-5-2-8-5-8-9V7Zm-3 9 2 2 4-4',
  browsing: 'M3 5h18v14H3Zm0 4h18m-14 5h6m-6 3h9',
  integrations: 'M9 4v5m6-5v5M7 9h10v3a5 5 0 0 1-10 0Zm5 8v4',
  updates: 'M3 12a9 9 0 0 1 15-6l3 3m0-5v5h-5M21 12a9 9 0 0 1-15 6l-3-3m0 5v-5h5',
  advanced: 'M4 6h7m4 0h5M4 12h2m4 0h10M4 18h11m4 0h1M11 4v4m4 8v4m-9-10v4',
  activity: 'M3 12h4l3-7 4 14 3-7h4',
  feedback: 'M4 5h16v12h-9l-5 4v-4H4Zm4 5h8m-8 3h5',
  about: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0Zm9-1v6m0-10h.01',
};

function categoryIcon(id: string): SVGSVGElement {
  const namespace = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(namespace, 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  icon.setAttribute('class', 'settings-category-icon');
  const path = document.createElementNS(namespace, 'path');
  path.setAttribute('d', categoryIcons[id]);
  icon.append(path);
  return icon;
}

let fieldId = 0;
function field(label: string, control: HTMLElement, hint?: string): HTMLElement {
  const wrap = el('div', { className: 'field' });
  const caption = el('label', { textContent: label });
  const input = control.matches('input, select, textarea') ? control : control.querySelector('input, select, textarea');
  if (input) { input.id ||= `setting-field-${++fieldId}`; caption.htmlFor = input.id; }
  wrap.append(caption, control);
  if (hint) wrap.append(el('div', { className: 'hint', textContent: hint }));
  return wrap;
}

function checkbox(
  label: string,
  checked: boolean,
  hint: string,
  onChange: (v: boolean) => void,
): HTMLElement {
  const input = el('input', { type: 'checkbox', checked });
  input.className = 'settings-toggle';
  input.setAttribute('role', 'switch');
  input.setAttribute('aria-label', label);
  input.addEventListener('change', () => onChange(input.checked));
  const text = el('div', {}, [el('span', { textContent: label })]);
  if (hint) text.append(el('div', { className: 'hint', textContent: hint }));
  return el('label', { className: 'check' }, [input, text]);
}

export class SettingsView {
  private feedbackMessage = '';
  private root = document.querySelector<HTMLElement>('#settings-body')!;
  private settings: Settings | null = null;
  private localModelSaves = Promise.resolve();
  private credentials: ProviderStatus[] | null = null;
  private credentialsCheckFailed = false;
  private renderGeneration = 0;
  private refreshAssistantDetails?: () => void;
  private refreshReadiness?: () => void;
  private updateLocalModelControls?: () => void;
  private localModelStatus: LocalModelStatus | null = null;
  private localModelRevision = 0;
  private paintAbort = new AbortController();
  private activeCategory = 'overview';
  private searchQuery = '';
  private saveError = '';
  private paintGeneration = 0;
  private approvalSave: Promise<void> = Promise.resolve();
  private integrationSave:Promise<void>=Promise.resolve();
  private assistantsView: AssistantsView | null = null;
  private assistantsRoot: HTMLDivElement | null = null;
  private setIntegrationControl(key:'plugins'|'mcp'|'extensions',value:boolean){
    this.integrationSave=this.integrationSave.then(async()=>{
      const current=this.settings;if(!current)return;
      try{this.settings=await window.nabsun.settings.set({integrationControls:{plugins:true,mcp:true,extensions:true,...current.integrationControls,[key]:value}});this.onChanged(this.settings)}catch{this.settings=await window.nabsun.settings.get().catch(()=>this.settings);this.saveError='The change could not be fully applied. Check integration status and try again.';this.paint()}
    });
  }

  /**
   * What happened to the last credential save, per provider.
   *
   * A failed or session-only save has to outlive the redraw that follows it,
   * or the UI shows "Key stored" for a key that reached nothing.
   */
  private saveOutcomes = new Map<string, { message: string; sessionOnly: boolean }>();

  constructor(
    private readonly onChanged: (s: Settings) => void,
    private readonly onConnectionFinished?: (provider: ProviderId, connected: boolean) => void,
    private readonly onPractice?: () => Promise<void>,
  ) {
    window.nabsun.localModel.onStatus(status => {
      this.updateLocalModelStatus(status);
    });
  }

  private updateLocalModelStatus(status: LocalModelStatus) {
    const wasReady = this.localModelStatus?.state === 'ready';
    this.localModelRevision++;
    this.localModelStatus = status;
    this.updateLocalModelControls?.();
    this.updateSelectionSummary();
    if (wasReady !== (status.state === 'ready')) this.refreshReadiness?.();
  }

  async render(waitForDetails = true): Promise<void> {
    const generation = ++this.renderGeneration;
    try {
      const settings = await window.nabsun.settings.get();
      if (generation !== this.renderGeneration) return;
      this.settings = settings;
      this.paint();
      const refreshCredentials = (value: ProviderStatus[] | null) => {
        if (generation !== this.renderGeneration) return;
        if (value) this.credentials = value;
        this.credentialsCheckFailed = value === null;
        this.refreshAssistantDetails?.();
      };
      const localModelRevision = this.localModelRevision;
      const details = Promise.all([
        window.nabsun.settings.credentialStatus().then(refreshCredentials, () => refreshCredentials(null)),
        window.nabsun.localModel.status().then(status => {
          if (generation !== this.renderGeneration || localModelRevision !== this.localModelRevision) return;
          this.updateLocalModelStatus(status);
        }, () => { /* Keep the last known download status. */ }),
      ]);
      if (waitForDetails) await details;
      else void details.catch(error => console.warn('Could not refresh assistant options.', error));
    } catch {
      if (generation !== this.renderGeneration) return;
      const error = el('p', { className: 'settings-save-error', textContent: 'Could not load settings. Please try again.' });
      error.setAttribute('role', 'alert');
      const retry = el('button', { className: 'ghost', textContent: 'Try again' });
      retry.addEventListener('click', () => void this.render());
      this.root.replaceChildren(error, retry);
    }
  }

  private updateSelectionSummary() {
    const summary = this.root.querySelector('.assistant-selection-summary');
    const name = this.localModelStatus?.displayName;
    if (summary && this.settings) summary.textContent = `In use · ${assistantSelection(this.settings, name && t(name))}`;
  }

  private async savePatch(patch: Partial<Settings>) {
    this.settings = await window.nabsun.settings.set(patch);
    this.updateSelectionSummary();
    this.saveError = '';
    this.root.querySelector('.settings-save-error')?.remove();
    this.onChanged(this.settings);
  }

  private async patch(patch: Partial<Settings>) {
    try {
      await this.savePatch(patch);
    } catch {
      this.saveError = 'Could not save settings. Your previous settings are still active. Please try again.';
      this.paint();
    }
  }

  private languageSection(s: Settings, refreshSearch: () => void): HTMLElement {
    const preview = el('div', { className: 'language-preview' }, [
      el('strong', { textContent: 'Assistant' }),
      el('div', { className: 'language-preview-message' }, [
        el('span', { textContent: 'Tell me what you need help with...' }),
        el('span', { className: 'language-preview-send', textContent: 'Send' }),
      ]),
    ]);
    const interfaceCard = el('fieldset', { className: 'language-card' }, [
      el('legend', { textContent: 'Interface language' }),
      languagePicker(s.interfaceLanguage, next => {
        this.settings = next;
        this.onChanged(next);
        translateUI(this.root);
        refreshSearch();
      }),
      el('p', { className: 'hint', textContent: 'Live preview' }),
      preview,
    ]);

    const select = el('select', { id: 'assistant-reply-language' });
    select.add(new Option('Match my message', 'match'));
    select.add(new Option('Use the interface language', 'interface'));
    appendLanguageOptions(select);
    select.value = s.assistantReplyLanguage;
    const status = el('p', { className: 'hint language-save-status' });
    status.setAttribute('role', 'status');
    select.addEventListener('change', async () => {
      const value = select.value;
      if (!isAssistantReplyLanguage(value)) return;
      const hadFocus = document.activeElement === select;
      select.disabled = true;
      status.textContent = '';
      try {
        const next = await window.nabsun.settings.set({ assistantReplyLanguage: value });
        this.settings = next;
        this.onChanged(next);
      } catch {
        select.value = this.settings?.assistantReplyLanguage ?? 'match';
        status.textContent = 'Could not save your choice. Please try again.';
        translateUI(status);
      } finally {
        select.disabled = false;
        if (hadFocus && document.activeElement === document.body) select.focus();
      }
    });
    const replyCard = el('fieldset', { className: 'language-card' }, [
      el('legend', { textContent: 'Assistant replies' }),
      field('Preferred reply language', select, 'Applies to new replies. You can still ask for a different language in a message.'),
      el('p', { className: 'hint', textContent: 'Language quality depends on the AI model you use.' }),
      status,
    ]);
    return el('div', { className: 'language-settings' }, [interfaceCard, replyCard]);
  }

  private paint() {
    this.paintAbort.abort();
    this.paintAbort = new AbortController();
    const generation = ++this.paintGeneration;
    const s = this.settings;
    if (!s) return;
    this.root.textContent = '';
    if (this.saveError) {
      const error = el('p', { className: 'settings-save-error', textContent: this.saveError });
      error.setAttribute('role', 'alert');
      this.root.append(error);
    }
    const layout = el('div', { className: 'settings-layout' });
    const rail = el('nav', { className: 'settings-rail' });
    rail.setAttribute('aria-label', 'Settings categories');
    rail.append(el('p', { className: 'settings-eyebrow', textContent: 'MAKE IT YOURS' }), el('h1', { textContent: 'Settings' }));
    const search = el('input', { type: 'search', placeholder: 'Find a setting', value: this.searchQuery });
    search.setAttribute('aria-label', 'Find a setting');
    rail.append(search);
    const content = el('div', { className: 'settings-content', id: 'settings-content' });
    content.tabIndex = -1;
    const categories: [string, string, string, string][] = [
      ['overview', 'Getting started', 'A good place to begin', 'start welcome setup'],
      ['model', 'Assistant choice', 'Connect your account, use local AI, or bring your company’s AI', 'provider account connection api key local ollama codex claude github copilot token engine private enterprise work'],
      ['language', 'Language', 'Choose the language for Nabsun’s interface.', 'language English español العربية हिन्दी 日本語 한국어 简体中文 Arabic Spanish Hindi Japanese Korean Chinese'],
      ['appearance', 'Appearance', 'Make Nabsun feel like home', 'theme color light dark style default zoom page size ribbon screenshot print toolbar'],
      ['assistant', 'Assistant & permissions', 'Decide how your assistant works', 'approval access folders revoke autopilot privacy memory soul reasoning steps screenshots'],
      ['browsing', 'Browsing & data', 'Your everyday browser preferences', 'startup restore tabs homepage search downloads passwords clear history cookies cache ads trackers fingerprinting privacy notices camera microphone permissions popups pop-ups import bookmarks Chrome Edge Firefox'],
      ['integrations', 'Advanced connections', 'MCP servers, plugins, and the browser bridge', 'mcp plugins bridge external agents'],
      ['updates', 'App updates', 'Keep your browser current', 'version release download'],
      ['advanced', 'Advanced settings', 'Files and advanced preferences', 'paths profile config reset'],
      ['activity', 'Assistant activity', 'Review and export assistant actions', 'journal audit'],
      ['feedback', 'Send feedback', 'Tell us what happened or suggest an improvement', 'email support'],
      ['about', 'About Nabsun', 'Version, website, and technical details', 'about version support diagnostics'],
    ];
    const panels = new Map<string, HTMLElement>();
    const buttons = new Map<string, HTMLButtonElement>();
    const overview = el('div', { className: 'settings-overview' });
    overview.append(el('p', { className: 'settings-eyebrow', textContent: 'GETTING STARTED' }),
      el('h2', { textContent: 'Start with the essentials' }),
      el('p', { className: 'settings-lead', textContent: 'Choose your assistant and how much it can do. Everything saves automatically.' }));
    const welcome = el('button', { className: 'setup-banner', textContent: 'Take the 3-step tour \u2192' });
    welcome.addEventListener('click', () => window.dispatchEvent(new CustomEvent('nabsun:welcome', { detail: { guide: true } })));
    let readiness = this.readiness(s, () => select('model', true));
    overview.append(readiness, welcome);
    const cards = el('div', { className: 'settings-cards' });
    const activityBody = el('div', { className: 'data-page settings-activity' });
    const activityView = new ActivityView(activityBody, false);
    const activityBack = el('button', { type: 'button', className: 'ghost', textContent: 'Back to About Nabsun' });
    let activityOrigin = 'about';
    activityBack.addEventListener('click', () => select(activityOrigin, true));
    const openActivity = (origin: 'about' | 'assistant') => {
      activityOrigin = origin;
      activityBack.textContent = origin === 'assistant' ? 'Back to Assistant & permissions' : 'Back to About Nabsun';
      select('activity', true);
    };
    const select = (id: string, focus = false) => {
      this.activeCategory = id;
      for (const [key, panel] of panels) panel.hidden = key !== id;
      for (const [key, button] of buttons) button.setAttribute('aria-current', key === id ? 'page' : 'false');
      content.scrollTop = 0;
      if (focus) content.focus();
      if (id === 'model') this.mountAssistantConnections();
      if (id === 'activity') void activityView.render();
    };
    const mount = (id: string, node: HTMLElement) => {
      const info = categories.find(c => c[0] === id)!;
      const panel = el('section', { className: 'settings-category', id: `settings-${id}` });
      panel.setAttribute('aria-label', info[1]);
      if (id !== 'overview') panel.append(el('h2', { textContent: info[1] }), el('p', { className: 'settings-lead', textContent: info[2] }));
      panel.append(node);
      translateUI(panel);
      panels.set(id, panel);
      content.append(panel);
      panel.hidden = this.activeCategory !== id;
    };
    for (const [id, title, description] of categories) {
      const button = el('button', { type: 'button' }, [categoryIcon(id), el('span', { textContent: title })]);
      button.setAttribute('aria-controls', `settings-${id}`);
      button.addEventListener('click', () => select(id, true));
      buttons.set(id, button); rail.append(button);
      if (id === 'model' || id === 'assistant') {
        const card = el('button', { className: 'settings-card' }, [el('strong', { textContent: title }), el('span', { textContent: description }), el('span', { className: 'settings-card-link', textContent: 'Open \u2192' })]);
        card.addEventListener('click', () => select(id, true)); cards.append(card);
      }
    }
    const empty = el('p', { className: 'hint', textContent: 'No categories match. Try model, theme, or privacy.', hidden: true });
    rail.append(empty, el('p', { className: 'hint', textContent: 'Your preferences save automatically. Accounts and browser actions keep their existing permission controls.' }));
    const filter = () => {
      this.searchQuery = search.value;
      const query = search.value.trim().toLowerCase();
      let matches = 0;
      for (const [id, title, description, keywords] of categories) {
        const match = `${title} ${description} ${t(title)} ${t(description)} ${keywords}`.toLowerCase().includes(query);
        buttons.get(id)!.hidden = !match;
        if (match) matches++;
      }
      empty.hidden = matches > 0;
    };
    search.addEventListener('input', filter);
    search.addEventListener('keydown', e => {
      if (isImeKey(e)) return;
      if (e.key === 'Enter') { const first = [...buttons].find(([, b]) => !b.hidden); if (first) select(first[0], true); }
    });
    overview.append(cards);
    mount('overview', overview);
    mount('updates', updatesSection());
    mount('language', this.languageSection(s, filter));
    mount('appearance', this.appearanceSection(s));
    let model = this.modelSection(s);
    mount('model', model);
    let draftEdited = false;
    let refreshPending = false;
    const trackModelEdits = () => {
      model.addEventListener('input', event => {
        if (event.target instanceof HTMLElement && event.target.matches('textarea, input:not([type=checkbox]):not([type=radio])')) {
          draftEdited = true;
        }
      });
      model.addEventListener('focusout', event => {
        if (!refreshPending || draftEdited || (event.relatedTarget instanceof Node && model.contains(event.relatedTarget))) return;
        // Let the control's change or click handler finish before replacing it.
        window.setTimeout(() => {
          if (model.isConnected && refreshPending && !draftEdited) this.refreshAssistantDetails?.();
        }, 0);
      });
    };
    trackModelEdits();
    this.refreshReadiness = () => {
      if (!this.settings) return;
      const nextReadiness = this.readiness(this.settings, () => select('model', true));
      translateUI(nextReadiness);
      readiness.replaceWith(nextReadiness);
      readiness = nextReadiness;
    };
    this.refreshAssistantDetails = () => {
      if (!this.settings) return;
      this.refreshReadiness?.();
      const focused = document.activeElement instanceof HTMLElement && model.contains(document.activeElement)
        ? document.activeElement : null;
      const warning = model.querySelector<HTMLElement>('#assistant-options-warning');
      if (warning) warning.hidden = !this.credentialsCheckFailed || !this.credentials;
      if (draftEdited || focused?.matches('input, textarea, select, button')) {
        refreshPending = true;
        return;
      }
      refreshPending = false;
      const nextModel = this.modelSection(this.settings, this.assistantsRoot ?? undefined);
      translateUI(nextModel);
      model.replaceWith(nextModel);
      model = nextModel;
      trackModelEdits();
      const focusTarget = focused?.isConnected ? focused : focused?.id ? document.getElementById(focused.id) : null;
      focusTarget?.focus({ preventScroll: true });
    };
    mount('assistant', this.behaviourSection(s, () => openActivity('assistant')));
    mount('browsing', this.browsingSection(s));
    mount('about', this.aboutSection(() => select('updates', true), () => openActivity('about'), () => select('feedback', true)));
    mount('activity', el('div', {}, [activityBack, activityBody]));
    mount('feedback', this.feedbackSection(() => select('about', true)));
    translateUI(rail);
    layout.append(rail, content); this.root.append(layout);
    // Expose category selection for commands such as Clear browsing data.
    this.root.addEventListener('settings:reveal', event => select((event as CustomEvent<string>).detail, true), { signal: this.paintAbort.signal });
    select(this.activeCategory); filter();
    void this.integrationsSection().then(node => {
      if (generation !== this.paintGeneration) return;
      mount('integrations', node);
    }).catch(() => {
      if (generation === this.paintGeneration) mount('integrations', el('p', { textContent: 'Could not load integrations. Reopen Settings to try again.' }));
    });
    void this.advancedSection().then(node => {
      if (generation === this.paintGeneration) mount('advanced', node);
    }).catch(() => {
      if (generation === this.paintGeneration) mount('advanced', el('p', { textContent: 'Could not load configuration. Reopen Settings to try again.' }));
    });
  }

  /* ---------------------------------------------------------------- model */

  private readiness(settings: Settings, openSetup: () => void): HTMLElement {
    const heading = el('strong', { textContent: 'Assistant readiness' });
    const status = el('p', { textContent: 'Checking setup…' });
    status.setAttribute('role', 'status');
    const setup = el('button', { type: 'button', className: 'ghost', textContent: 'Open assistant settings', hidden: true });
    setup.addEventListener('click', openSetup);
    const show = (label: string, message: string, action = true) => {
      status.textContent = `${label} · ${message}`;
      setup.hidden = !action;
    };
    if (this.credentialsCheckFailed || !this.credentials) {
      if (this.credentialsCheckFailed) show('Connection issue', 'Could not check assistant setup.');
      return el('fieldset', {}, [heading, status, setup]);
    }
    const current = this.credentials.find(item => item.id === settings.provider);
    if (current?.kind === 'local') {
      if (this.localModelStatus ? this.localModelStatus.state === 'ready' : current.hasCredentials) show('Ready', 'Local setup is complete.', false);
      else show('Setup needed', 'Finish installing the local model or choose another connection.');
    } else if (!current?.hasCredentials) {
      show('Setup needed', current?.id === 'copilot-cli' ? 'Sign in with GitHub Copilot.'
        : current?.kind === 'cli' ? 'Install and connect an account.' : 'Set up an assistant connection.');
    } else if (current.kind === 'cli') {
      void window.nabsun.accounts.status(settings.provider).then(account => {
        if (account.connected) show('Ready', 'An account is connected.', false);
        else if (account.supported) show('Setup needed', 'Finish signing in.');
        else show('Connection issue', 'Account status could not be checked. Review the connection settings.');
      }).catch(() => show('Connection issue', 'Could not check account status. Review the connection settings.'));
    } else if (current.models.length) {
      show('Ready', 'The connection responded.', false);
    } else {
      show('Connection issue', 'Could not verify the connection. Check its settings.');
    }
    return el('fieldset', {}, [heading, status, setup]);
  }

  private chatAccess(): HTMLElement {
    const details = el('details', { className: 'settings-advanced' });
    const picker = el('select', { disabled: true });
    const rows = el('div');
    const status = el('p', { className: 'hint' });
    status.setAttribute('role', 'status');
    let generation = 0;
    const refresh = async () => {
      const ticket = ++generation;
      const scope = picker.value;
      rows.replaceChildren();
      status.textContent = scope ? 'Loading chat access…' : 'Choose a chat.';
      if (!scope) return;
      try {
        const [folders, grants] = await Promise.all([
          window.nabsun.localFolders.list(scope),
          window.nabsun.agent.sessionGrants(scope),
        ]);
        if (ticket !== generation) return;
        status.textContent = folders.length || grants.length ? '' : 'This chat has no shared folders or remembered tool approvals.';
        const row = (label: string, detail: string, action: string, revoke: () => Promise<void>) => {
          const button = el('button', { type: 'button', className: 'ghost', textContent: action });
          button.addEventListener('click', async () => {
            button.disabled = true;
            try {
              await revoke();
              if (scope === picker.value) await refresh();
            } catch {
              button.disabled = false;
              if (scope === picker.value) status.textContent = 'Could not revoke access. Try again.';
            }
          });
          rows.append(el('div', { className: 'local-folder-row' }, [
            el('div', {}, [el('strong', { textContent: label }), el('span', { className: 'local-folder-mode', textContent: detail })]),
            button,
          ]));
        };
        for (const folder of folders) row(folder.name, `${folder.mode === 'read' ? 'Read only' : 'Read and change files'} · ${folder.path ?? folder.name}`, 'Disconnect', () => window.nabsun.localFolders.revoke(scope, folder.id));
        for (const grant of grants) row(grant.toolName.replace(/_/g, ' '), grant.source ? `Auto-allowed tool · ${grant.source}` : 'Auto-allowed tool', 'Ask again', () => window.nabsun.agent.revokeSessionTool(scope, grant.toolName, grant.source));
      } catch {
        if (ticket === generation) status.textContent = 'Could not load chat access. Close and reopen this section to retry.';
      }
    };
    picker.addEventListener('change', () => void refresh());
    details.addEventListener('toggle', async () => {
      if (!details.open) return;
      const previous = picker.value;
      try {
        const chats = await window.nabsun.sessions.list();
        picker.replaceChildren(new Option('Choose a chat', ''), ...chats.map(chat => new Option(chat.title, chat.id)));
        picker.disabled = !chats.length;
        if (chats.some(chat => chat.id === previous)) picker.value = previous;
        if (chats.length) await refresh();
        else status.textContent = 'No chats yet.';
      } catch {
        status.textContent = 'Could not load chats. Close and reopen this section to retry.';
      }
    });
    details.append(
      el('summary', { textContent: 'Shared folders and chat permissions' }),
      field('Chat', picker, 'Choose a chat to see its shared folders and saved approvals. Disconnecting a folder stops work in that chat.'),
      status, rows,
    );
    return details;
  }

  private mountAssistantConnections() {
    const root = this.assistantsRoot;
    if (!root) return;
    void this.getAssistantsView().mount(root);
  }

  startAssistantSignIn(account: ProviderId) {
    this.getAssistantsView().startSignIn(account);
  }

  private getAssistantsView() {
    return this.assistantsView ??= new AssistantsView(
      () => void this.render(), undefined, this.onConnectionFinished, this.onPractice,
    );
  }

  private modelSection(s: Settings, connections = el('div', { className: 'assistant-connections-settings' })): HTMLElement {
    this.updateLocalModelControls = undefined;
    const section = el('div', { id: 'assistant-choice-settings', tabIndex: -1 });
    const set = el('fieldset');
    set.append(el('legend', { textContent: 'Current assistant' }));
    set.append(el('p', {
      id: 'assistant-options-warning', role: 'status', hidden: !this.credentialsCheckFailed || !this.credentials,
      textContent: 'Could not refresh assistant status. The options below reflect the last check.',
    }));
    this.assistantsRoot = connections;
    const companyAi = el('fieldset', { id: 'company-ai-settings', tabIndex: -1 }, [
      el('legend', { textContent: 'Use your company’s AI' }),
      el('p', { textContent: 'Connect Nabsun to a private AI model hosted by your company.' }),
      el('p', { className: 'hint', textContent: 'Ask IT for the server address and model name. For an OpenAI-compatible API, you’ll also need an API key. If the server is private, connect to your company network or VPN first.' }),
    ]);
    const chooseConnection = el('button', { type: 'button', className: 'ghost', textContent: 'Choose connection type' });
    companyAi.append(chooseConnection);
    const name = this.localModelStatus?.displayName;
    section.append(el('p', { className: 'hint assistant-selection-summary', textContent: `In use · ${assistantSelection(s, name && t(name))}` }), connections, companyAi, set);

    if (!this.credentials) {
      set.append(el('p', { role: 'status', textContent: this.credentialsCheckFailed
        ? 'Could not load assistant options.' : 'Loading assistant options…' }));
      if (this.credentialsCheckFailed) {
        const retry = el('button', { type: 'button', className: 'ghost', textContent: 'Try again' });
        retry.addEventListener('click', () => void this.render());
        set.append(retry);
      }
      return section;
    }
    const providerSelect = el('select', { id: 'assistant-provider' });
    for (const p of this.credentials) {
      const account = ASSISTANT_ACCOUNT_NAMES[p.id];
      const label = p.id === 'openai' ? 'OpenAI or OpenAI-compatible API' : p.id === 'ollama' ? 'Ollama server' : p.label;
      providerSelect.append(el('option', { value: p.id, textContent: account ? `${account} account` : label, selected: s.provider === p.id }));
    }
    providerSelect.addEventListener('change', async () => {
      await this.patch({ provider: providerSelect.value as ProviderId });
      this.paint();
    });
    chooseConnection.addEventListener('click', () => {
      providerSelect.scrollIntoView({ block: 'nearest' });
      providerSelect.focus({ preventScroll: true });
    });
    set.append(field('Assistant', providerSelect, 'Choose which assistant answers your next message.'));

    const current = this.credentials.find((c) => c.id === s.provider);
    if (current?.id === 'copilot-cli') {
      set.append(
        field('Status', el('p', { textContent: current.hasCredentials ? 'GitHub Copilot connected' : 'Sign in with GitHub Copilot above.' })),
        field('Model', modelPicker(s, next => {
          this.settings = next;
          this.onChanged(next);
          section.querySelector('.assistant-selection-summary')!.textContent = `In use · ${assistantSelection(next)}`;
        }), 'Choose a model available with your account.'),
      );
      return section;
    }

    // CLI backends use their own login; model choices still apply per turn.
    if (current?.kind === 'cli') {
      const status = el('div', { className: 'status-line' }, [
        el('span', { className: `dot ${current.hasCredentials ? 'on' : 'off'}` }),
        el('span', {
          textContent: current.hasCredentials ? 'Installed' : 'Not found',
        }),
        el('span', { className: 'muted', textContent: current.detail ?? '' }),
      ]);

      const pathInput = el('input', {
        type: 'text',
        value: s.cliPaths[current.id as 'claude-cli' | 'codex-cli'] ?? '',
        placeholder: 'Leave blank to find it on PATH',
      });
      pathInput.addEventListener('change', async () => {
        await this.patch({
          cliPaths: { ...s.cliPaths, [current.id]: pathInput.value.trim() },
        });
        await this.render();
      });

      const modelInput = modelPicker(s, next => {
        this.settings = next;
        this.onChanged(next);
        section.querySelector('.assistant-selection-summary')!.textContent = `In use · ${assistantSelection(next)}`;
      });

      set.append(
        field(
          'Status',
          status,
          'Sign in or manage your account above.',
        ),
        field('Model', modelInput),
      );
      const advanced = el('details', { className: 'settings-advanced' });
      advanced.append(el('summary', { textContent: `Advanced settings for ${current.label}` }));
      advanced.append(
        field('Executable path', pathInput, 'Only needed when the CLI is not on your PATH.'),
        field(
          'Browser tools',
          el('div', {
            className: 'hint',
            textContent:
              'The CLI gets this browser as an MCP tool server, so it can read pages, click and type here. Its own file and shell tools stay disabled. Every browser action still goes through the approval gate below.',
          }),
        ),
      );
      set.append(advanced);
      return section;
    }
    // Local AI needs no key and no model list; its optional weights can be
    // missing, while the advanced controls still affect RAM and startup.
    if (current?.kind === 'local') {
      const picker = localModelPicker(status => this.updateLocalModelStatus(status));
      const dot = el('span');
      const label = el('span');
      const detail = el('span', { className: 'muted' });
      const status = el('div', { className: 'status-line' }, [dot, label, detail]);
      const statusField = field('Status', status);
      const statusHint = el('div', { className: 'hint' });
      statusField.append(statusHint);

      const modelControl = el('div', { className: 'local-model-settings' });
      const discard = el('button', { className: 'ghost', textContent: 'Discard partial download' });
      translateUI(discard);
      discard.addEventListener('click', () => {
        discard.disabled = true;
        void window.nabsun.localModel.discardPartial().then(status => this.updateLocalModelStatus(status)).catch(() => {
          detail.textContent = t('Could not discard the partial download. Try again.');
        }).finally(() => { discard.disabled = false; });
      });
      const downloadControls = el('div', {}, [modelControl, discard]);
      const progress = el('progress', { max: 100, ariaLabel: 'Local AI download progress' });
      const progressText = el('span', { className: 'hint' });
      const cancel = el('button', { className: 'ghost', textContent: 'Cancel download' });
      cancel.addEventListener('click', () => window.nabsun.localModel.cancel());
      const download = el('button', { className: 'primary' });
      let downloadRequestPending = false;
      let downloadRequestError = '';
      download.addEventListener('click', () => {
        downloadRequestPending = true;
        downloadRequestError = '';
        this.updateLocalModelControls?.();
        const revision = this.localModelRevision;
        void window.nabsun.localModel.download(this.localModelStatus?.modelId).then(status => {
          if (revision === this.localModelRevision) this.updateLocalModelStatus(status);
        }).catch(() => {
          if (revision === this.localModelRevision) downloadRequestError = 'Could not start the Local AI download. Try again.';
        }).finally(() => {
          downloadRequestPending = false;
          this.updateLocalModelControls?.();
        });
      });
      const remove = el('button', { className: 'ghost', textContent: 'Remove downloaded model' });
      translateUI(remove);
      let confirmRemove: ReturnType<typeof setTimeout> | undefined;
      let confirmRemoveUntil = 0;
      const resetRemoval = () => {
        clearTimeout(confirmRemove);
        confirmRemoveUntil = 0;
        remove.textContent = 'Remove downloaded model';
        translateUI(remove);
      };
      remove.addEventListener('blur', resetRemoval);
      remove.addEventListener('click', () => {
        if (Date.now() >= confirmRemoveUntil) {
          resetRemoval();
          confirmRemoveUntil = Date.now() + 5_000;
          confirmRemove = setTimeout(resetRemoval, 5_000);
          remove.textContent = 'Confirm model removal';
          translateUI(remove);
          return;
        }
        resetRemoval();
        remove.disabled = true;
        void window.nabsun.localModel.remove().then(() => this.render()).catch(() => {
          remove.disabled = false;
          this.saveError = 'Could not remove the local model. Close any local AI task and try again.';
          this.paint();
        });
      });

      let visibleControl: HTMLElement | undefined;
      this.updateLocalModelControls = () => {
        const modelStatus = this.localModelStatus;
        picker.update(modelStatus);
        const downloading = modelStatus?.state === 'downloading' || modelStatus?.state === 'verifying';
        const ready = modelStatus ? modelStatus.state === 'ready' : current.hasCredentials;
        const customMissing = modelStatus?.state === 'failed' && modelStatus.source === 'custom';
        discard.hidden = downloading || !(modelStatus?.hasPartialDownload ||
          (modelStatus && !ready && !customMissing && modelStatus.downloadedBytes > 0));
        if (ready || downloading || customMissing) downloadRequestError = '';
        dot.className = `dot ${ready ? 'on' : modelStatus?.state === 'failed' ? 'off' : ''}`;
        label.textContent = customMissing ? t('Custom model file missing') : ready ? 'Ready'
          : modelStatus?.state === 'downloading' ? 'Downloading'
          : modelStatus?.state === 'verifying' ? 'Verifying' : 'Ready to download';
        detail.textContent = modelStatus?.fallbackModelName ? `${modelStatus.fallbackModelName}. ${t(downloadRequestError || modelStatus.error || '')}` : ready
          ? modelStatus?.source === 'custom' ? 'Using your model file' : modelStatus?.displayName ?? 'Downloaded local model'
          : t(customMissing ? '' : downloadRequestError || modelStatus?.error || '');
        statusHint.textContent = modelStatus?.fallbackModelName
          ? 'Your existing model remains available until the selected model is ready.'
          : customMissing ? t('Clear your custom model file in Advanced settings to choose a download.') : ready
          ? 'Answers are generated on your computer. Your questions and included page text are not sent to an online AI service. Browsing websites still uses the internet.'
          : 'Download AI to use it on this computer, or choose an assistant above.';

        const canRemove = modelStatus?.source !== 'custom' && (modelStatus?.hasManagedDownload || modelStatus?.source === 'managed');
        const nextControl = downloading ? progress : customMissing ? undefined : !ready ? download : canRemove ? remove : undefined;
        if (nextControl !== visibleControl) {
          if (visibleControl === remove) resetRemoval();
          visibleControl = nextControl;
          modelControl.replaceChildren(...(downloading ? [progress, progressText, cancel] : nextControl ? [nextControl] : []));
          if (nextControl === remove) translateUI(remove);
        }
        if (downloading) {
          const percent = modelStatus.state === 'verifying' ? 100
            : Math.min(100, Math.floor(modelStatus.downloadedBytes / modelStatus.totalBytes * 100));
          progress.value = percent;
          const text = modelStatus.state === 'verifying' ? 'Checking the downloaded file…'
            : `${percent}% of ${(modelStatus.totalBytes / 1_000_000_000).toFixed(1)} GB`;
          if (progressText.textContent !== text) progressText.textContent = text;
        } else if (!ready) {
          download.textContent = modelStatus?.downloadedBytes ? t('Resume local AI download')
            : t('Download AI for this computer ({size})').replace('{size}', localModelSize(modelStatus?.totalBytes ?? LOCAL_MODEL.bytes));
          download.disabled = downloadRequestPending || modelStatus?.selectionLocked === true;
        }
      };
      this.updateLocalModelControls();

      const saveLocalField = <K extends keyof Settings['localModel']>(key: K, value: Settings['localModel'][K]) => {
        this.localModelSaves = this.localModelSaves.then(async () => {
          await this.patch({ localModel: { ...(this.settings?.localModel ?? s.localModel), [key]: value } });
          if (key !== 'modelPath') return;
          const revision = this.localModelRevision;
          const savedPath = this.settings?.localModel.modelPath;
          void window.nabsun.localModel.status().then(status => {
            if (revision === this.localModelRevision && savedPath === this.settings?.localModel.modelPath) {
              this.updateLocalModelStatus(status);
            }
          }).catch(() => {});
        });
      };
      const localInput = (
        key: 'serverPath' | 'modelPath' | 'visionProjectorPath',
        placeholder: string,
      ): HTMLInputElement => {
        const input = el('input', { type: 'text', value: s.localModel[key] ?? '', placeholder });
        input.addEventListener('change', () => saveLocalField(key, input.value.trim()));
        return input;
      };

      const numberInput = (
        key: 'contextSize' | 'threads',
        min: number,
        hint: string,
      ): HTMLInputElement => {
        const input = el('input', { type: 'number', value: String(s.localModel[key]) });
        input.min = String(min);
        input.title = hint;
        input.addEventListener('change', () => {
          const parsed = Number(input.value);
          if (!Number.isFinite(parsed)) return;
          saveLocalField(key, Math.max(min, Math.round(parsed)));
        });
        return input;
      };

      set.append(
        statusField,
        field('Local AI model', picker.root),
        field('AI download', downloadControls, 'Local AI is best for short, simple tasks and may respond slowly on computers with less memory or a slower processor.'),
        field(
          'When to switch',
          el('div', {
            className: 'hint',
            textContent:
              'Local AI is best for short, simple tasks. For longer research or more demanding questions, choose a more capable assistant above — your settings for it are kept.',
          }),
        ),
      );
      const advanced = el('details', { className: 'settings-advanced' });
      advanced.append(el('summary', { textContent: 'Advanced settings for Local AI' }));
      advanced.append(
        field(
          'Model file',
          localInput('modelPath', 'Leave blank to use the downloaded model'),
          'Any GGUF llama.cpp can load. A larger model is slower but more capable.',
        ),
        field(
          'Engine path',
          localInput('serverPath', 'Leave blank to use the included llama-server'),
          'Only needed to run your own build of llama.cpp.',
        ),
        field('Image projector file', localInput('visionProjectorPath', 'Optional mmproj GGUF path'),
          'For image analysis, enter the projector file that comes with your custom vision model. It applies to your next Local AI task.'),
        field(
          'Context size',
          numberInput('contextSize', 2048, 'Tokens held in the window'),
          'Tokens the model can see at once. A page snapshot is most of it. Higher costs RAM.',
        ),
        field(
          'CPU threads',
          numberInput('threads', 0, 'Threads; 0 lets llama.cpp choose'),
          '0 lets llama.cpp choose based on your CPU.',
        ),
      );
      set.append(advanced);
      return section;
    }

    const modelInput = el('input', { type: 'text', value: s.models[s.provider] ?? '' });
    const datalistId = 'model-options';
    modelInput.setAttribute('list', datalistId);
    const datalist = el('datalist', { id: datalistId });
    for (const m of current?.models ?? []) datalist.append(el('option', { value: m }));
    modelInput.addEventListener('change', () => {
      void this.patch({ models: { ...s.models, [s.provider]: modelInput.value.trim() } });
    });
    const modelHint = s.provider === 'ollama'
      ? current?.models.length
        ? 'Choose a model installed on your Ollama server, or enter its exact name.'
        : 'Enter the name of a model installed on your Ollama server. If none are listed, check the server address and make sure it is running.'
      : current?.models.length
        ? 'Pick from the list, or enter a model name your account can use.'
        : 'Enter the model name from your AI service. Save an API key to load available models.';
    set.append(
      field(
        'Model',
        el('div', {}, [modelInput, datalist]),
        modelHint,
      ),
    );

    // Only the selected provider belongs on this page. Showing every API key
    // beside an unrelated assistant made this feel like a second integrations
    // console instead of a clear choice.
    for (const provider of current ? [current] : []) {
      // Ollama needs no key; CLI and Local AI are handled above.
      if (provider.id === 'ollama' || provider.kind === 'cli' || provider.kind === 'local') continue;
      const row = el('div', { className: 'inline' });
      const input = el('input', {
        type: 'password',
        placeholder: provider.hasCredentials ? '•••••••••• (saved)' : 'Paste an API key',
      });
      // Shown only when a save did not do what it looked like.
      // Held in view state, not in this DOM node.
      //
      // The warning used to be written straight into the note and then wiped by
      // the `render()` on the next line, leaving "Key stored" on screen for a
      // key that had not been stored. A redraw must be able to reconstruct the
      // outcome, so the outcome lives where a redraw can see it.
      const outcome = this.saveOutcomes.get(provider.id);
      const note = el('div', { className: 'hint error' });
      note.hidden = !outcome;
      if (outcome) note.textContent = outcome.message;

      const save = el('button', { className: 'ghost', textContent: 'Save' });
      save.addEventListener('click', async () => {
        if (!input.value.trim()) return;
        // The result is not decorative: without a keychain the key is kept for
        // this session only, and clearing the field and redrawing as if it were
        // saved is exactly how someone ends up trusting a key that is not there.
        const result = await window.nabsun.settings.setCredential(provider.id, input.value.trim()).catch(() => ({
          ok: false as const, error: 'Could not save the API key. Check your settings and try again.', sessionOnly: false,
        }));
        if (result?.ok === false) {
          this.saveOutcomes.set(provider.id, {
            message:
              result.error ?? 'That key could not be saved and is only held for this session.',
            sessionOnly: result.sessionOnly === true,
          });
          if (!result.sessionOnly) {
            // Nothing was stored at all; keep the typed value so it is not lost.
            note.textContent = this.saveOutcomes.get(provider.id)!.message;
            note.hidden = false;
            return;
          }
        } else {
          this.saveOutcomes.delete(provider.id);
        }
        input.value = '';
        await this.render();
      });
      const clear = el('button', { className: 'ghost', textContent: 'Clear' });
      clear.addEventListener('click', async () => {
        await window.nabsun.settings.clearCredential(provider.id);
        this.saveOutcomes.delete(provider.id);
        await this.render();
      });
      row.append(input, save, clear);

      // A key held only for this session is not "stored", and saying so is the
      // whole point of the outcome surviving the redraw.
      const stateLabel = outcome?.sessionOnly
        ? 'Held for this session only — not saved'
        : provider.hasCredentials
          ? 'Key stored'
          : 'No key configured';
      const status = el('div', { className: 'status-line' }, [
        el('span', {
          className: `dot ${outcome?.sessionOnly ? 'warn' : provider.hasCredentials ? 'on' : 'off'}`,
        }),
        el('span', { textContent: stateLabel }),
      ]);

      set.append(
        field(
          `${provider.label} API key`,
          el('div', {}, [status, row, note]),
          'Encrypted with the OS keychain, and bound to the endpoint it is saved for. ' +
            'If no keychain is available it is not written to disk at all. ' +
            'Environment variables are used as a fallback.',
        ),
      );
    }

    if (s.provider === 'ollama') {
      const ollamaUrl = el('input', { type: 'text', value: s.baseUrls.ollama });
      ollamaUrl.addEventListener('change', () => {
        void this.patch({ baseUrls: { ...s.baseUrls, ollama: ollamaUrl.value.trim() } });
      });
      set.append(field('Ollama endpoint', ollamaUrl, 'Enter the address of your local or company-hosted Ollama server.'));
    }

    if (s.provider === 'openai') {
      const openaiUrl = el('input', { type: 'text', value: s.baseUrls.openai });
      openaiUrl.addEventListener('change', () => {
        void this.patch({ baseUrls: { ...s.baseUrls, openai: openaiUrl.value.trim() } });
      });
      set.append(
        field('OpenAI-compatible endpoint', openaiUrl, 'For company-hosted AI, enter the endpoint from IT before saving the API key.'),
      );
    }

    return section;
  }

  /* ------------------------------------------------------------ behaviour */

  private behaviourSection(s: Settings, openActivity: () => void) {
    const section = el('div');
    const permissions = el('fieldset');
    permissions.append(el('legend', { textContent: 'Action approvals' }), this.approvalChoices(s));

    const preferences = el('fieldset');
    preferences.append(
      el('legend', { textContent: 'Chat and privacy' }),
      checkbox('Let the assistant see screenshots', s.vision,
        'The assistant can use a screenshot of the page when it needs to see the layout.',
        v => void this.patch({ vision: v })),
      checkbox('Show approved actions in chat', s.showApprovalMessages === true,
        'Show a confirmation in chat after you approve an action.',
        v => void this.patch({ showApprovalMessages: v })),
      checkbox('Use saved notes', s.memoryEnabled,
        'Ask the assistant to remember something for later, or ask it to find or delete a saved note.',
        v => void this.patch({ memoryEnabled: v })),
      checkbox('Keep saved notes on this device', s.memoryLocalOnly,
        'Only AI running on this computer can use saved notes. Turn this off to let your other assistants use them too.',
        v => void this.patch({ memoryLocalOnly: v })),
    );

    const activity = el('fieldset');
    const review = el('button', { className: 'ghost', textContent: 'View activity' });
    review.addEventListener('click', openActivity);
    const retention = el('select');
    for (const days of [7, 30, 90, 365]) {
      retention.append(el('option', { value: String(days), textContent: `${days} days` }));
    }
    retention.value = String(s.auditRetentionDays ?? 30);
    retention.addEventListener('change', () => void this.patch({ auditRetentionDays: Number(retention.value) }));
    activity.append(
      el('legend', { textContent: 'Assistant activity' }),
      field('Activity history', review, 'See what the assistant did. The history is saved on this device.'),
      field('Keep activity for', retention),
    );

    const advanced = el('details', { className: 'settings-advanced' });
    const steps = el('input', { type: 'number', value: String(s.maxAgentSteps), min: '1', max: '200' });
    steps.addEventListener('change', () => {
      void this.patch({ maxAgentSteps: Math.max(1, Number(steps.value) || 40) });
    });
    const inputBudget = el('input', { type: 'number', value: String(s.inputTokenBudget), min: '8000', max: '128000', step: '1000' });
    inputBudget.addEventListener('change', () => void this.patch({ inputTokenBudget: Math.max(8000, Math.min(128000, Number(inputBudget.value) || 24000)) }));
    advanced.append(
      el('summary', { textContent: 'Advanced assistant settings' }),
      checkbox('Show reasoning summary', s.extendedThinking, 'Show a short explanation of how the assistant arrived at its answer.',
        v => void this.patch({ extendedThinking: v })),
      checkbox('Show detailed progress', s.verbose, 'Show individual tool calls and reasoning details in chat.',
        v => void this.patch({ verbose: v })),
      field('Maximum steps per task', steps, 'How many rounds of actions a task can take before the assistant checks in.'),
      field('Input token budget per request', inputBudget, 'Limits how much text Nabsun sends to an API-based model at once. ChatGPT, Claude, and GitHub Copilot account connections manage their own limits.'),
      this.soulField(s),
    );

    if (s.approvalMigrationNotice) {
      const notice=el('p',{className:'muted',textContent:'Your previous always-allow choices were cleared. You can allow an action once, for the current task on this site, or for 24 hours on this site.'});
      const dismiss=el('button',{className:'ghost',textContent:'Got it'});
      dismiss.addEventListener('click',()=>void this.patch({approvalMigrationNotice:false}));
      permissions.append(notice,dismiss);
    }
    if (s.siteToolGrants?.length) {
      const reset = el('button', {
        className: 'ghost',
        textContent: `Revoke all ${s.siteToolGrants.length} site permissions`,
      });
      reset.addEventListener('click', () => void this.patch({ siteToolGrants: [] }));
      permissions.append(
        field('Site action permissions', reset, s.siteToolGrants.map(grant=>`${grant.tool} on ${grant.origin} until ${new Date(grant.expiresAt).toLocaleString()}`).join('; ')),
      );
    }

    section.append(permissions, preferences, activity, this.chatAccess(), advanced);
    return section;
  }

  private approvalChoices(s: Settings): HTMLElement {
    const group = el('div', { className: 'approval-modes', id: 'approval-mode-settings' });
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'When should the assistant ask you first?');
    group.append(el('h3', { textContent: 'When should the assistant ask you first?' }));
    const options = el('div', { className: 'approval-mode-options' });
    const warning = el('div', { className: 'full-access-confirmation', hidden: true });
    const save = (mode: AssistantApprovalMode) => {
      warning.hidden = true;
      for (const b of options.querySelectorAll('button')) b.disabled = true;
      this.approvalSave = this.approvalSave.then(() => this.patch(approvalSettings(mode))).finally(() => {
        for (const b of options.querySelectorAll<HTMLButtonElement>('button')) {
          b.disabled = false;
          b.setAttribute('aria-pressed', String(b.dataset.approvalMode === approvalMode(this.settings!)));
        }
      });
    };
    for (const mode of ['ask', 'automatic', 'full'] as const) {
      const choice = el('button', { type: 'button', className: 'approval-mode-choice' });
      choice.dataset.approvalMode = mode;
      choice.setAttribute('aria-pressed', String(approvalMode(s) === mode));
      choice.append(el('span', { className: 'approval-mode-mark', textContent: mode === 'full' ? '!' : '' }),
        el('span', { className: 'approval-mode-copy' }, [el('strong', { textContent: APPROVAL_MODES[mode].label }), el('span', { textContent: APPROVAL_MODES[mode].description })]));
      choice.addEventListener('click', () => {
        if (mode === approvalMode(this.settings!)) { warning.hidden = true; return; }
        if (mode === 'full') { warning.hidden = false; warning.querySelector<HTMLButtonElement>('[data-confirm-full]')!.focus(); }
        else save(mode);
      });
      options.append(choice);
    }
    const confirm = el('button', { type: 'button', className: 'danger', textContent: 'Enable full access' });
    confirm.dataset.confirmFull = '';
    confirm.addEventListener('click', () => save('full'));
    const cancel = el('button', { type: 'button', className: 'ghost', textContent: 'Cancel' });
    cancel.addEventListener('click', () => { warning.hidden = true; options.querySelector<HTMLButtonElement>('[data-approval-mode="full"]')!.focus(); });
    warning.append(el('strong', { textContent: 'Let the assistant act without asking?' }), el('p', { textContent: 'The assistant can run scripts on pages, upload files, and change files in folders you share with Nabsun without asking each time. This also applies to connected assistants. Nabsun still protects credentials and asks before approving new integrations.' }), confirm, cancel);
    group.append(options, warning, el('p', { className: 'hint', textContent: 'Switching options resets previous approvals. Connected apps keep their own file access settings.' }));
    return group;
  }

  /* ------------------------------------------------------------- browsing */

  private sitePermissionsField(){
    const body=el('div');
    const refresh=async()=>{
      body.replaceChildren();
      const decisions=await window.nabsun.sitePermissions.list();
      if(!decisions.length)body.append(el('p',{className:'hint',textContent:'No remembered choices. Websites ask before using your camera, microphone, location, notifications, or clipboard.'}));
      for(const origin of [...new Set(decisions.map(item=>item.origin))]){
        const row=el('div',{className:'settings-field'});
        row.append(el('p',{textContent:origin}),el('p',{className:'hint',textContent:decisions.filter(item=>item.origin===origin).map(item=>`${item.capability}: ${item.allowed?'allowed':'blocked'}`).join('; ')}));
        const reset=el('button',{className:'ghost',textContent:'Reset permissions'});
        reset.addEventListener('click',()=>{void window.nabsun.sitePermissions.revoke(origin).then(refresh).catch(()=>{body.append(el('p',{textContent:'Could not reset permissions. Try again.'}))})});
        row.append(reset);body.append(row);
      }
    };
    void refresh().catch(()=>body.append(el('p',{className:'hint',textContent:'Could not read site permissions.'})));
    const editor=el('div');
    const website=el('input',{type:'url',placeholder:'https://example.com',id:'permission-website'});
    const capability=el('select',{id:'permission-capability'});
    for(const [value,label] of [['camera','Camera'],['microphone','Microphone'],['popups','Pop-ups'],['location','Location'],['notifications','Notifications'],['clipboard-read','Clipboard']]) capability.append(el('option',{value,textContent:label}));
    const choice=el('select',{id:'permission-choice'});
    for(const [value,label] of [['ask','Use default / ask'],['allow','Allow'],['block','Block']]) choice.append(el('option',{value,textContent:label}));
    const apply=el('button',{className:'ghost',textContent:'Apply permission'}),status=el('p',{className:'hint',role:'status'});
    apply.addEventListener('click',async()=>{apply.disabled=true;try{await window.nabsun.sitePermissions.set(website.value,capability.value,choice.value as 'ask'|'allow'|'block');await refresh();status.textContent='Permission choices refreshed.';}catch{status.textContent='Could not change permission. Enter a full http:// or https:// website address.';}finally{apply.disabled=false;}});
    editor.append(field('Website address',website),field('Permission',capability),field('Choice',choice),apply,status,body);
    void Promise.resolve().then(()=>window.nabsun.sitePermissions.mediaStatus()).then(state=>{
      editor.append(el('p',{className:'hint',textContent:`System access — Camera: ${state.camera}; Microphone: ${state.microphone}`}));
      if(state.canOpenSettings)for(const device of ['camera','microphone','location'] as const){const button=el('button',{className:'ghost',textContent:`Open system ${device} settings`});button.addEventListener('click',()=>{void window.nabsun.sitePermissions.openMediaSettings(device).catch(()=>{status.textContent='Could not open system settings.';});});editor.append(button);}
    }).catch(()=>{});
    editor.append(el('p',{className:'hint',textContent:'Location sharing: choose a website, select Location, then Allow or Block. If a site says location is blocked, apply Allow and retry after the page reloads. Your system Location Services must also allow Nabsun. Reset permissions to ask again.'}));
    return field('Website permissions',editor,'Permission changes reload matching tabs and may end active calls. Only you can answer native permission prompts.');
  }

  private networkField(s:Settings){
    const config=s.browserNetwork??{mode:'system',pacUrl:'',proxy:'',integratedDomains:''};
    const details=el('details'),summary=el('summary',{textContent:'Network and work sign-in'}),body=el('div');details.append(summary,body);
    body.append(el('p',{className:'hint',textContent:'Most people can keep system settings. Your workplace may provide a proxy or sign-in domain. These settings apply to browser tabs.'}));
    const mode=el('select');for(const [value,label] of [['system','Use system settings'],['direct','Connect directly'],['pac','Use a PAC configuration URL'],['manual','Use a proxy server']])mode.append(el('option',{value,textContent:label}));mode.value=config.mode;
    const pac=el('input',{type:'url',value:config.pacUrl,placeholder:'https://work.example/proxy.pac'}),proxy=el('input',{type:'text',value:config.proxy,placeholder:'proxy.work.example:8080'}),domains=el('input',{type:'text',value:config.integratedDomains,placeholder:'portal.work.example, *.trusted.work.example'});
    const update=()=>{pac.disabled=mode.value!=='pac';proxy.disabled=mode.value!=='manual'};mode.addEventListener('change',update);update();
    body.append(field('Connection',mode),field('PAC URL',pac),field('Proxy host and port',proxy),field('Integrated Windows sign-in domains',domains,'Only listed domains may use your Windows sign-in automatically. Leave empty to ask for credentials. A global wildcard is not allowed.'));
    const apply=el('button',{className:'ghost',textContent:'Apply network settings'}),status=el('p',{className:'hint'});
    apply.addEventListener('click',()=>{apply.disabled=true;void window.nabsun.settings.set({browserNetwork:{mode:mode.value as 'system'|'direct'|'pac'|'manual',pacUrl:pac.value,proxy:proxy.value,integratedDomains:domains.value}}).then(next=>{this.settings=next;this.onChanged(next);status.textContent='Network settings saved.'},()=>{status.textContent='Could not apply these settings. Check the URL, host:port, and domain list.'}).finally(()=>apply.disabled=false)});
    body.append(apply,status);return details;
  }

  private appearanceSection(s: Settings): HTMLElement {
    const root = el('div');
    const size = el('select', { id: 'default-page-zoom' });
    for (const percent of pageZoomOptions) {
      size.append(el('option', { value: String(percent), textContent: `${percent}%`, selected: percent === s.defaultPageZoom }));
    }
    const status = el('p', { className: 'hint', role: 'status' });
    size.addEventListener('change', async () => {
      const value = Number(size.value);
      if (!isPageZoom(value)) return;
      status.textContent = '';
      size.disabled = true;
      try {
        await this.savePatch({ defaultPageZoom: value });
      } catch {
        size.value = String(this.settings?.defaultPageZoom ?? s.defaultPageZoom);
        status.textContent = t('Could not save the zoom level. Try again.');
      } finally {
        size.disabled = false;
      }
    });
    const pages = el('fieldset', {}, [
      el('legend', { textContent: 'Web pages' }),
      field('Default page zoom', size, 'Applies to web pages that use the default zoom. Reset a page’s zoom to use this size.'),
      status,
    ]);
    root.append(appearanceSelector(s, next => { this.settings = next; this.onChanged(next); }),
      checkbox('Show browser tools ribbon', s.browserRibbonVisible,
        'Screenshot, page zoom, Find, Copy link, and Print below the address bar.',
        value => void this.patch({ browserRibbonVisible: value })), pages);
    return root;
  }

  private browserImportSection(): HTMLElement {
    const details = el('details', { id: 'browser-import' });
    const profiles = el('select', { id: 'browser-import-profile' });
    const folder = el('option', { value: '', textContent: 'Choose a profile folder…' });
    profiles.add(folder);
    const labels = { bookmarks: 'Bookmarks', history: 'Browsing history', tabs: 'Open tabs' };
    const checks = browserImportCategories.map(category => {
      const input = el('input', { type: 'checkbox', checked: category !== 'tabs' });
      return { category, input, label: el('label', { className: 'check' }, [input, el('span', { textContent: labels[category] })]) };
    });
    const start = el('button', { type: 'button', className: 'ghost', textContent: 'Import from profile' });
    const status = el('p', { className: 'hint', role: 'status' });
    const tabHint = el('p', { className: 'hint', hidden: true, textContent: 'Quit the other browser before importing open tabs.' });
    const updateControls = () => {
      start.disabled = profiles.disabled || !checks.some(({ input }) => input.checked);
      tabHint.hidden = !checks.some(({ category, input }) => category === 'tabs' && input.checked);
    };
    for (const { input } of checks) input.addEventListener('change', updateControls);
    let loaded = false;
    details.addEventListener('toggle', async () => {
      if (!details.open || loaded || profiles.disabled) return;
      profiles.disabled = true;
      updateControls();
      try {
        const found = await window.nabsun.data.browserImportProfiles();
        for (const { id, browser, name } of found) profiles.add(el('option', { value: id, textContent: `${browser} · ${name}` }), folder);
        if (found.length) profiles.value = found[0].id;
        loaded = true;
      } catch {
        status.textContent = t('Could not find browser profiles. You can choose a folder.');
      } finally {
        profiles.disabled = false;
        updateControls();
      }
    });
    start.addEventListener('click', async () => {
      profiles.disabled = true;
      for (const { input } of checks) input.disabled = true;
      updateControls();
      status.textContent = t('Importing browser data…');
      try {
        const result = await window.nabsun.data.importBrowserProfile(profiles.value || null,
          checks.filter(({ input }) => input.checked).map(({ category }) => category));
        if (!result) { status.textContent = ''; return; }
        const counts = [
          result.bookmarks ? t('Bookmarks imported: {count}').replace('{count}', result.bookmarks.toLocaleString()) : '',
          result.history ? t('History entries imported: {count}').replace('{count}', result.history.toLocaleString()) : '',
          result.tabs ? t('Tabs saved to workspaces: {count}').replace('{count}', result.tabs.toLocaleString()) : '',
        ].filter(Boolean);
        const warnings: string[] = [];
        if (result.unavailable.length) warnings.push(t('Unavailable in this profile: {items}').replace('{items}', result.unavailable.map(item => t(labels[item])).join(', ')));
        if (result.failed.length) warnings.push(t('Could not import {items}. Close the other browser and try again.').replace('{items}', result.failed.map(item => t(labels[item])).join(', ')));
        if (result.tabsLimited) warnings.push(t('Some tabs exceeded the workspace limit.'));
        status.textContent = [...(counts.length ? counts : [t('No new items were imported.')]), ...warnings].join(' ');
      } catch {
        status.textContent = t('Could not read this profile. Choose a Chrome, Edge, or Firefox profile folder and try again.');
      } finally {
        profiles.disabled = false;
        for (const { input } of checks) input.disabled = false;
        updateControls();
      }
    });
    details.append(el('summary', { textContent: 'Import from another browser' }),
      el('p', { className: 'hint', textContent: 'Bring data from Chrome, Edge, or Firefox. Open tabs go to Saved workspaces.' }),
      field('Browser profile', profiles), ...checks.map(({ label }) => label), tabHint, start, status);
    return details;
  }

  private browsingSection(s: Settings): HTMLElement {
    const set = el('fieldset');
    set.append(el('legend', { textContent: 'Browsing' }));
    const popups=el('input',{type:'checkbox',id:'block-popups',checked:s.blockPopups!==false});
    popups.addEventListener('change',()=>void this.patch({blockPopups:popups.checked}));
    set.append(field('Pop-up blocker',el('label',{className:'check'},[popups,el('span',{textContent:'Block automatic pop-ups'})]),'Links you click can open new tabs. Use Site controls beside the address bar to allow or block pop-ups for a specific website.'));


    const startup = el('select', { id: 'browser-startup-behavior' });
    for (const [value, label] of [['restore', 'Restore previous tabs'], ['new-tab', 'Open a new tab']] as const) {
      startup.append(el('option', { value, textContent: label, selected: s.startupBehavior === value }));
    }
    startup.addEventListener('change', () => void this.patch({ startupBehavior: startup.value as Settings['startupBehavior'] }));
    set.append(field('On startup', startup));
    const login = el('input', { type: 'checkbox', disabled: true });
    const loginStatus = el('p', { className: 'hint', role: 'status' });
    const loginControl = el('div', { hidden: true }, [
      el('label', { className: 'check' }, [login, el('span', { textContent: 'Open Nabsun when I sign in' })]),
      loginStatus,
    ]);
    void window.nabsun.settings.loginItemStatus().then(enabled => {
      if (enabled === null) return;
      login.checked = enabled;
      login.disabled = false;
      loginControl.hidden = false;
    }).catch(() => {});
    login.addEventListener('change', async () => {
      const requested = login.checked;
      login.disabled = true;
      loginStatus.textContent = '';
      try {
        login.checked = await window.nabsun.settings.setLoginItem(requested);
        if (login.checked !== requested) loginStatus.textContent = 'Check your system startup settings to allow this change.';
      } catch {
        login.checked = !requested;
        loginStatus.textContent = 'Could not change startup at sign-in. Try again.';
      } finally {
        login.disabled = false;
      }
    });
    set.append(loginControl);
    const defaultBrowserStatus = el('p', { className: 'hint', role: 'status' });
    const makeDefault = el('button', { type: 'button', className: 'ghost', textContent: 'Make Nabsun my default browser' });
    const browserControl = el('div', { hidden: true }, [makeDefault, defaultBrowserStatus]);
    const showDefault = (current: boolean) => {
      makeDefault.disabled = current;
      defaultBrowserStatus.textContent = current ? 'Nabsun is your default browser.' : '';
    };
    const refreshDefault = async () => {
      const current = await window.nabsun.settings.defaultBrowserStatus().catch(() => null);
      if (current === null) return;
      browserControl.hidden = false;
      showDefault(current);
    };
    void refreshDefault();
    window.addEventListener('focus', () => void refreshDefault(), { signal: this.paintAbort.signal });
    makeDefault.addEventListener('click', async () => {
      makeDefault.disabled = true;
      try {
        const current = await window.nabsun.settings.setDefaultBrowser();
        showDefault(current);
        if (!current) defaultBrowserStatus.textContent = 'Select Nabsun in your system’s default browser settings.';
      } catch {
        makeDefault.disabled = false;
        defaultBrowserStatus.textContent = 'Could not change your default browser. Try again in system settings.';
      }
    });
    set.append(browserControl);

    const home = el('input', { type: 'text', value: s.homepage });
    home.addEventListener('change', () => void this.patch({ homepage: home.value.trim() }));
    set.append(field('Homepage', home));

    const engine = el('select');
    for (const [name, label] of Object.entries(searchEngines)) {
      engine.append(el('option', { value: name, textContent: label, selected: s.searchEngine === name }));
    }
    const searchUrl = el('input', { type: 'url', value: s.customSearchUrl, maxLength: 2048, placeholder: 'https://example.com/search?q={query}' });
    const saveEngine = el('button', { type: 'button', className: 'ghost', textContent: 'Save search engine' });
    const searchStatus = el('p', { className: 'hint', role: 'status' });
    const custom = el('div', { hidden: s.searchEngine !== 'custom' }, [field('Custom search URL', searchUrl), saveEngine, searchStatus]);
    engine.addEventListener('change', () => {
      custom.hidden = engine.value !== 'custom';
      if (custom.hidden) void this.patch({ searchEngine: engine.value as Settings['searchEngine'] });
      else searchUrl.focus();
    });
    saveEngine.addEventListener('click', async () => {
      const template = searchUrl.value.trim();
      if (!validSearchTemplate(template)) {
        searchStatus.textContent = 'Enter an HTTPS search URL with {query} in a query parameter.';
        return;
      }
      saveEngine.disabled = true;
      try {
        await this.savePatch({ searchEngine: 'custom', customSearchUrl: template });
        searchStatus.textContent = 'Search engine saved.';
      } catch {
        searchStatus.textContent = 'Could not save the search engine. Try again.';
      } finally {
        saveEngine.disabled = false;
      }
    });
    set.append(field('Search engine', engine), custom);
    set.append(checkbox('Use HTTPS-only mode', s.httpsOnly,
      'Upgrade website addresses to HTTPS. Nabsun warns if it cannot open a secure page.',
      value => void this.patch({ httpsOnly: value })));

    const downloadPath = el('input', { type: 'text', readOnly: true, value: s.downloadDirectory, placeholder: 'System Downloads folder' });
    const chooseFolder = el('button', { type: 'button', className: 'ghost', textContent: 'Choose folder' });
    const resetFolder = el('button', { type: 'button', className: 'ghost', textContent: 'Use system folder', disabled: !s.downloadDirectory });
    const folderStatus = el('p', { className: 'hint', role: 'status' });
    const saveDirectory = async (choose: boolean) => {
      chooseFolder.disabled = resetFolder.disabled = true;
      folderStatus.textContent = '';
      let saving = false;
      try {
        const value = choose ? await window.nabsun.settings.pickDownloadDirectory() : '';
        if (value === null) return;
        saving = true;
        await this.savePatch({ downloadDirectory: value });
        downloadPath.value = this.settings?.downloadDirectory ?? '';
      } catch {
        folderStatus.textContent = saving
          ? 'Could not use that folder. Choose another.'
          : 'Could not open the folder picker. Try again.';
        translateUI(folderStatus);
      } finally {
        chooseFolder.disabled = false;
        resetFolder.disabled = !downloadPath.value;
      }
    };
    chooseFolder.addEventListener('click', () => void saveDirectory(true));
    resetFolder.addEventListener('click', () => void saveDirectory(false));
    set.append(
      field('Download folder', downloadPath),
      el('div', { className: 'download-folder-actions' }, [chooseFolder, resetFolder]),
      folderStatus,
      checkbox('Ask where to save each file', s.askDownloadLocation, '', value => void this.patch({ askDownloadLocation: value })),
    );

    const privacy = el('fieldset');
    privacy.append(
      el('legend', { textContent: 'Tracking protection' }),
      checkbox(
        'Block ads and trackers',
        s.blockAds,
        'Blocks requests to known advertising and tracking services.',
        v => void this.patch({ blockAds: v }),
      ),
      checkbox(
        'Limit fingerprinting',
        s.blockFingerprinting,
        'Blocks known fingerprinting scripts and limits access to local network addresses through WebRTC.',
        v => void this.patch({ blockFingerprinting: v }),
      ),
      checkbox(
        'Hide common cookie notices',
        s.hideCookieNotices,
        'Hides supported notices without accepting or rejecting cookies for you.',
        v => void this.patch({ hideCookieNotices: v }),
      ),
      el('p', { className: 'hint', textContent: 'Applies in regular and private windows. Reload a page after changing these settings.' }),
    );
    set.append(privacy);
    set.append(
      checkbox(
        'Offer to save passwords',
        s.savePasswords,
        'Offers to save credentials typed into sign-in forms, and fills them back in on the same site. Stored encrypted with the OS keychain.',
        (v) => void this.patch({ savePasswords: v }),
      ),
      this.sitePermissionsField(),
      checkbox(
        'Show the bookmarks bar',
        s.bookmarksBarVisible,
        'The strip of bookmarks under the address bar (Ctrl+Shift+B).',
        (v) => {
          window.nabsun.data.toggleBookmarksBar(v);
          void this.patch({ bookmarksBarVisible: v });
        },
      ),
    );

    set.append(this.browserImportSection(), this.clearDataBlock());
    set.append(this.networkField(s));
    return set;
  }

  /** Chrome-style "clear browsing data", scoped by category. */
  private clearDataBlock(): HTMLElement {
    // Ctrl+Shift+Delete scrolls here, so it needs to be addressable.
    const wrap = el('div', { id: 'clear-data-block' });
    const boxes: Record<string, HTMLInputElement> = {};

    for (const [key, label] of [
      ['history', 'Browsing history and new-tab previews'],
      ['cookies', 'Cookies and site data'],
      ['cache', 'Cached files'],
      ['passwords', 'Saved passwords'],
      ['bookmarks', 'Bookmarks'],
    ] as const) {
      const input = el('input', { type: 'checkbox', checked: key === 'history' });
      boxes[key] = input;
      wrap.append(el('label', { className: 'check' }, [input, el('span', { textContent: label })]));
    }

    const status = el('div', { className: 'hint', role: 'status' });
    const button = el('button', { className: 'ghost', textContent: 'Clear now' });
    let confirmation: ReturnType<typeof setTimeout> | undefined;
    const resetConfirmation = () => {
      clearTimeout(confirmation);
      confirmation = undefined;
      button.textContent = 'Clear now';
      button.className = 'ghost';
    };
    for (const input of Object.values(boxes)) {
      input.addEventListener('change', () => {
        resetConfirmation();
        status.textContent = '';
      });
    }

    button.addEventListener('click', async () => {
      const request = {
        history: boxes.history.checked,
        cookies: boxes.cookies.checked,
        cache: boxes.cache.checked,
        passwords: boxes.passwords.checked,
        bookmarks: boxes.bookmarks.checked,
      };
      if (!Object.values(request).some(Boolean)) {
        status.textContent = 'Nothing selected.';
        return;
      }
      // Two-step: this is not undoable.
      if (!confirmation) {
        status.textContent = '';
        button.textContent = 'Click again to confirm';
        button.className = 'danger';
        confirmation = setTimeout(resetConfirmation, 4000);
        return;
      }
      resetConfirmation();
      button.disabled = true;
      for (const input of Object.values(boxes)) input.disabled = true;
      status.textContent = 'Clearing selected data…';
      try {
        await window.nabsun.data.clear(request);
        status.textContent = 'Cleared.';
      } catch {
        status.textContent = 'Could not finish clearing the selected data. Some items may have been cleared. Try again.';
      } finally {
        button.disabled = false;
        for (const input of Object.values(boxes)) input.disabled = false;
      }
    });

    return field(
      'Clear browsing data',
      el('div', {}, [wrap, el('div', { className: 'inline' }, [button]), status]),
      'Clearing cookies can sign you out of sites. Deleted history, passwords, and bookmarks cannot be recovered.',
    );
  }

  /* --------------------------------------------------------- integrations */

  private async integrationsSection(): Promise<HTMLElement> {
    const s = this.settings!;
    const section = el('div', { className: 'advanced-connections' });
    const mcp = el('fieldset', {}, [el('legend', { textContent: 'MCP servers for Nabsun' })]);
    const pluginSection = el('fieldset', {}, [el('legend', { textContent: 'Plugins and extensions' })]);
    const bridgeSection = el('fieldset', {}, [el('legend', { textContent: 'Nabsun browser bridge' })]);
    const controls = s.integrationControls ?? { plugins: true, mcp: true, extensions: true };
    mcp.append(
      el('p', { className: 'hint', textContent: 'Run local MCP servers over stdio to give the Nabsun assistant additional tools.' }),
      checkbox('Enable approved MCP servers', controls.mcp, 'Turning this off stops their processes and blocks their tools.',
        value => this.setIntegrationControl('mcp', value)),
    );
    pluginSection.append(
      checkbox('Enable approved plugins', controls.plugins, 'Turning this off stops plugin hosts and blocks their tools.',
        value => this.setIntegrationControl('plugins', value)),
      checkbox('Enable unpacked browser extensions', controls.extensions, 'Turning this off unloads extensions. Reload open pages to clear scripts they already injected.',
        value => this.setIntegrationControl('extensions', value)),
    );

    const plugins = await window.nabsun.integrations.pluginStatus();
    const pluginList = el('div');
    if (!plugins.length) {
      pluginList.append(el('div', { className: 'hint', textContent: 'No plugins installed.' }));
    }
    for (const p of plugins) {
      const line = el('div', { className: 'status-line' }, [
        el('span', { className: `dot ${p.loaded ? 'on' : 'off'}` }),
        el('span', { textContent: `${p.name} ${p.version}` }),
        el('span', {
          className: 'muted',
          textContent: p.loaded ? `${p.toolNames.length} tool(s)` : (p.error ?? 'failed'),
        }),
      ]);
      pluginList.append(line);
      if(!p.approved&&p.fingerprint){const approve=el('button',{className:'ghost',textContent:'Review and approve'});approve.addEventListener('click',()=>{approve.disabled=true;void window.nabsun.integrations.pluginApprove(p.id,p.fingerprint!).then(()=>this.render()).catch(()=>{approve.disabled=false;approve.textContent='Could not approve. Reload and review again.'})});line.append(approve)}
      if(p.approved){const revoke=el('button',{className:'ghost',textContent:'Revoke approval'});revoke.addEventListener('click',()=>{revoke.disabled=true;void window.nabsun.integrations.pluginRevoke(p.id).then(()=>this.render()).catch(()=>{revoke.disabled=false;revoke.textContent='Could not revoke. Try again.'})});line.append(revoke)}
    }
    const pluginButtons = el('div', { className: 'inline' });
    const reloadPlugins = el('button', { className: 'ghost', textContent: 'Reload plugins' });
    reloadPlugins.addEventListener('click', async () => {
      await window.nabsun.integrations.pluginReload();
      await this.render();
    });
    const openFolder = el('button', { className: 'ghost', textContent: 'Open plugins folder' });
    openFolder.addEventListener('click', () => window.nabsun.integrations.openPluginFolder());
    pluginButtons.append(reloadPlugins, openFolder);

    pluginSection.append(
      field(
        'Installed plugins',
        el('div', {}, [pluginList, pluginButtons]),
        'Plugins need approval for their exact source. They run in a separate host with restricted filesystem access and can use the network and their own storage. Browser helpers use the shared approval gate. Changed source must be reviewed again.',
      ),
    );

    const mcpStatus = await window.nabsun.integrations.mcpStatus();
    const mcpList = el('div');
    if (!mcpStatus.length) mcpList.append(el('p', { className: 'hint', textContent: 'No MCP servers configured.' }));
    for (const m of mcpStatus) {
      const line=el('div', { className: 'status-line' }, [
          el('span', { className: `dot ${m.connected ? 'on' : 'off'}` }),
          el('span', { textContent: m.name }),
          el('span', {
            className: 'muted',
            textContent: m.connected ? `${m.toolNames.length} tool(s)` : (m.error ?? 'not connected'),
          }),
        ]);mcpList.append(line);
      if(!m.approved&&m.fingerprint){const approve=el('button',{className:'ghost',textContent:'Review and approve'});approve.addEventListener('click',()=>{approve.disabled=true;void window.nabsun.integrations.mcpApprove(m.name,m.fingerprint!).then(()=>this.render()).catch(()=>{approve.disabled=false;approve.textContent='Could not approve. Reload and review again.'})});line.append(approve)}
      if(m.approved){const revoke=el('button',{className:'ghost',textContent:'Revoke approval'});revoke.addEventListener('click',()=>{revoke.disabled=true;void window.nabsun.integrations.mcpRevoke(m.name).then(()=>this.render()).catch(()=>{revoke.disabled=false;revoke.textContent='Could not revoke. Try again.'})});line.append(revoke)}
    }

    const name = el('input', { type: 'text', placeholder: 'e.g. notes', maxLength: 64 });
    const command = el('input', { type: 'text', placeholder: 'e.g. node or an executable path' });
    const args = el('textarea', { rows: 3, placeholder: 'e.g. C:\\tools\\server.js' });
    const add = el('button', { type: 'button', className: 'ghost', textContent: 'Add server' });
    const addStatus = el('p', { className: 'hint' });
    addStatus.setAttribute('role', 'status');
    const saveServers = async (servers: Settings['mcpServers']) => {
      this.settings = await window.nabsun.settings.set({ mcpServers: servers });
      this.onChanged(this.settings);
      await this.render();
    };
    add.addEventListener('click', async () => {
      const key = name.value.trim();
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(key) || !command.value.trim()) {
        addStatus.textContent = 'Enter an executable and a name using letters, numbers, hyphens, or underscores.';
        return;
      }
      add.disabled = true;
      try {
        const current = (await window.nabsun.settings.get()).mcpServers;
        if (Object.hasOwn(current, key)) {
          addStatus.textContent = 'That server name is already in use. Choose another name or edit its advanced configuration.';
          return;
        }
        await saveServers({ ...current, [key]: {
          command: command.value.trim(),
          args: args.value.split(/\r?\n/).filter(line => line.trim()),
          enabled: true,
        } });
      } catch {
        addStatus.textContent = 'Could not save the server. Review its configuration and try again.';
      } finally { add.disabled = false; }
    });
    const simpleMcp = el('details', { className: 'settings-advanced' }, [
      el('summary', { textContent: 'Add an MCP server' }),
      field('Server name', name),
      field('Executable', command, 'Use a locally installed command or its full path.'),
      field('Arguments', args, 'Optional. Enter one argument per line.'),
      add, addStatus,
    ]);
    const mcpJson = el('textarea', { rows: 9, spellcheck: false, value: JSON.stringify(s.mcpServers, null, 2) });
    const saveMcp = el('button', { className: 'ghost', textContent: 'Save and reconnect' });
    const mcpError = el('div', { className: 'hint' });
    mcpError.setAttribute('role', 'status');
    saveMcp.addEventListener('click', async () => {
      saveMcp.disabled = true;
      try {
        const parsed = JSON.parse(mcpJson.value || '{}') as Settings['mcpServers'];
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
          Object.values(parsed).some(server => !server || typeof server.command !== 'string' ||
            !server.command.trim() ||
            (server.args !== undefined && (!Array.isArray(server.args) || server.args.some(arg => typeof arg !== 'string'))) ||
            (server.enabled !== undefined && typeof server.enabled !== 'boolean'))) {
          throw Error('Each server needs a command. Arguments must be a list of strings and enabled must be true or false.');
        }
        mcpError.textContent = 'Saving connections…';
        await saveServers(Object.fromEntries(Object.entries(parsed).map(([key, server]) => [key, {
          ...server, args: server.args ?? [], enabled: server.enabled ?? true,
        }])));
      } catch (err) {
        mcpError.textContent = `Could not save configuration. ${err instanceof Error ? err.message : String(err)}`;
      } finally { saveMcp.disabled = false; }
    });
    const advancedMcp = el('details', { className: 'settings-advanced' }, [
      el('summary', { textContent: 'Advanced JSON configuration' }),
      field('MCP server configuration JSON', mcpJson, 'Enter the server map directly, with each server name as a top-level key.'),
      saveMcp, mcpError,
    ]);

    mcp.append(
      field(
        'Configured servers',
        el('div', {}, [mcpList, simpleMcp, advancedMcp]),
        'Approve a server’s source after saving. Dynamic package runners such as npx are not loaded.',
      ),
    );

    // The reverse direction: let an agent running elsewhere drive this browser.
    const bridge = await window.nabsun.config.bridge();
    const bridgeStatus = el('div', { className: 'status-line' }, [
      el('span', { className: `dot ${bridge.running ? 'on' : 'off'}` }),
      el('span', { textContent: bridge.running ? `Listening on ${bridge.url}` : 'Not running' }),
    ]);

    const snippet = el('textarea', { rows: 10, value: bridge.configJson, readOnly: true, spellcheck: false });
    const copyBtn = el('button', { type: 'button', className: 'ghost', textContent: 'Copy MCP configuration' });
    const copied = el('p', { className: 'hint', role: 'status' });
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(bridge.configJson);
        copied.textContent = 'Copied. Paste the Nabsun entry into your MCP client configuration.';
      } catch {
        copied.textContent = 'Could not copy automatically. Open the configuration preview to copy it manually.';
      }
    });
    bridgeSection.append(
      el('p', { className: 'hint', textContent: 'Connect an external MCP client to Nabsun’s browser tools. The client launches the Nabsun MCP wrapper, which connects to the local bridge.' }),
      bridgeStatus,
    );
    if (bridge.running) {
      bridgeSection.append(
        el('p', { className: 'hint', textContent: 'The configuration contains a private token that changes each time Nabsun starts. Your approval settings apply to browser actions.' }),
        copyBtn,
        el('details', { className: 'settings-advanced' }, [
          el('summary', { textContent: 'Preview client configuration' }),
          field('Client configuration JSON', snippet),
        ]),
        copied,
      );
    }

    const endpoints = el('button', { type: 'button', className: 'ghost', textContent: 'Open Assistant choice' });
    endpoints.addEventListener('click', () => window.nabsun.window.openWorkspace('settings', 'assistant-choice'));
    const endpointSection = el('fieldset', {}, [
      el('legend', { textContent: 'AI endpoints' }),
      el('p', { className: 'hint', textContent: 'Configure Ollama or an OpenAI-compatible API by selecting it in Assistant choice.' }),
      endpoints,
    ]);
    section.append(mcp, bridgeSection, pluginSection, endpointSection);
    return section;
  }

  /* --------------------------------------------------------- personal context */

  /**
   * soul.md — what the assistant knows about the person using it.
   *
   * The path is shown rather than hidden behind a button because the honest
   * answer to "where does this live?" is a path on this machine, and seeing it
   * is the reassurance. The hint says what actually happens to the contents:
   * the file stays here, but it reaches whichever model is selected the same
   * way the rest of the conversation does. Promising more than that would be a
   * lie the app cannot keep.
   */
  private soulField(s: Settings): HTMLElement {
    const wrap = el('div', {});

    wrap.append(
      checkbox(
        'Tell the assistant about you',
        s.personalContext,
        'Reads soul.md and gives it to the assistant as background, so you are not introducing yourself every session.',
        (v) => void this.patch({ personalContext: v }),
      ),
    );

    const pathRow = el('div', { className: 'hint' });
    pathRow.append(el('strong', { textContent: 'File: ' }), document.createTextNode('…'));
    void window.nabsun.config.paths().then((paths) => {
      pathRow.textContent = '';
      pathRow.append(
        el('strong', { textContent: 'File: ' }),
        document.createTextNode(paths.soulFile),
      );
    });

    const openBtn = el('button', { className: 'ghost', textContent: 'Edit soul.md' });
    openBtn.addEventListener('click', () => window.nabsun.config.openSoul());

    wrap.append(
      checkbox(
        'Only share it with models on this machine',
        s.personalContextLocalOnly,
        'Local AI and a local Ollama server see it. Cloud providers and signed-in CLIs do not.',
        (v) => void this.patch({ personalContextLocalOnly: v }),
      ),
    );

    // Say what is happening right now, for the provider actually selected.
    // A guarantee nobody can see the effect of is just a sentence.
    const onDevice = isOnDevice(s.provider, s.baseUrls);
    const sharing = !s.personalContext
      ? 'Switched off — the assistant is told nothing about you.'
      : s.personalContextLocalOnly && !onDevice
        ? `Withheld from ${s.provider}: it does not run on this machine. Untick the box above to send it anyway.`
        : `Shared with ${s.provider}${onDevice ? ', which runs on this machine' : ' — it leaves this machine with your turn'}.`;
    const status = el('div', { className: 'hint', textContent: sharing });

    const note = el('div', {
      className: 'hint',
      textContent:
        'Nothing uploads this file. With the box above ticked it only ever reaches a model running on your own hardware. Keep passwords, card numbers and one-time codes out of it regardless.',
    });

    wrap.append(
      field(
        'Personal context',
        el('div', {}, [pathRow, status, el('div', { className: 'inline' }, [openBtn]), note]),
      ),
    );
    return wrap;
  }

  /* -------------------------------------------------------------- advanced */

  private async advancedSection(): Promise<HTMLElement> {
    const set = el('fieldset');
    set.append(el('legend', { textContent: 'Configuration' }));

    const status = el('div', { className: 'hint' });
    const buttons = el('div', { className: 'inline' });

    const exportBtn = el('button', { className: 'ghost', textContent: 'Export…' });
    exportBtn.addEventListener('click', async () => {
      const res = await window.nabsun.config.export();
      if (res.cancelled) return;
      status.textContent = res.ok ? `Saved to ${res.path}` : `Export failed: ${res.error}`;
    });

    const importBtn = el('button', { className: 'ghost', textContent: 'Import…' });
    importBtn.addEventListener('click', async () => {
      const res = await window.nabsun.config.import();
      if (res.cancelled) return;
      if (res.ok) {
        status.textContent = `Imported from ${res.path}`;
        await this.render();
      } else {
        status.textContent = `Import failed: ${res.error}`;
      }
    });

    // Two-step, because this discards everything the user has configured.
    const resetBtn = el('button', { className: 'ghost', textContent: 'Reset to defaults' });
    let armed = false;
    resetBtn.addEventListener('click', async () => {
      if (!armed) {
        armed = true;
        resetBtn.textContent = 'Click again to confirm';
        resetBtn.className = 'danger';
        setTimeout(() => {
          armed = false;
          resetBtn.textContent = 'Reset to defaults';
          resetBtn.className = 'ghost';
        }, 4000);
        return;
      }
      try {
        await window.nabsun.config.reset();
        this.saveError = '';
        status.textContent = 'Settings restored to defaults. API keys were left untouched.';
        await this.render();
      } catch {
        status.textContent = 'Could not reset settings. Your previous settings are still active. Please try again.';
      }
    });

    buttons.append(exportBtn, importBtn, resetBtn);
    set.append(
      field(
        'Backup and restore',
        el('div', {}, [buttons, status]),
        'Exported files contain your settings but never your API keys.',
      ),
    );

    const paths = await window.nabsun.config.paths();
    const pathList = el('div');
    for (const [label, value] of [
      ['Config file', paths.configFile],
      ['Profile folder', paths.userData],
      ['Plugins', paths.pluginsDir],
      ['Chats', paths.sessionsDir],
      ['About you (soul.md)', paths.soulFile],
    ] as const) {
      const row = el('div', { className: 'hint' });
      row.append(el('strong', { textContent: `${label}: ` }), document.createTextNode(value));
      pathList.append(row);
    }
    const openBtn = el('button', { className: 'ghost', textContent: 'Open profile folder' });
    openBtn.addEventListener('click', () => window.nabsun.config.openFolder());

    set.append(field('Where things live', el('div', {}, [pathList, el('div', { className: 'inline' }, [openBtn])])));

    return set;
  }

  private aboutSection(openUpdates: () => void, openActivity: () => void, openFeedback: () => void): HTMLElement {
    const icon = el('img', { className: 'about-icon', alt: '', src: '../../pages/brand-mark.svg' });
    const website = el('button', { type: 'button', className: 'primary', textContent: 'Visit nabsun.com' });
    website.addEventListener('click', () => void window.nabsun.tabs.create('https://nabsun.com'));
    const updates = el('button', { type: 'button', className: 'ghost', textContent: 'App updates' });
    updates.addEventListener('click', openUpdates);
    const activity = el('button', { type: 'button', className: 'ghost', textContent: 'View assistant activity' });
    activity.addEventListener('click', openActivity);
    const feedback = el('button', { type: 'button', className: 'ghost', textContent: 'Send feedback' });
    feedback.addEventListener('click', openFeedback);
    return el('div', {}, [
      el('fieldset', {}, [
        el('legend', { textContent: 'Nabsun' }),
        el('div', { className: 'about-header' }, [icon, el('div', {}, [
          el('p', { className: 'about-version', textContent: `Version ${appVersion}` }),
          el('p', { className: 'hint', textContent: 'Nabsun is patent pending.' }),
          el('p', { textContent: 'Browse with an AI assistant that can fill in forms, work with files you share, and help you get things done on the web.' }),
        ])]),
        el('div', { className: 'about-actions' }, [website, updates]),
      ]),
      el('fieldset', {}, [
        el('legend', { textContent: 'Help & debugging' }),
        el('p', { className: 'hint', textContent: 'See what the assistant did, report a problem, or check your setup below.' }),
        el('div', { className: 'about-actions' }, [activity, feedback]),
        this.technicalDetails(),
      ]),
    ]);
  }

  private technicalDetails(): HTMLElement {
    const body = el('div', { className: 'about-diagnostics' });
    const details = el('details', { className: 'settings-advanced' }, [
      el('summary', { textContent: 'Technical details' }), body,
    ]);
    const group = (heading: string, rows: Record<string, string>) => {
      const list = el('dl');
      for (const [label, value] of Object.entries(rows)) {
        list.append(el('dt', { textContent: label }), el('dd', { textContent: value }));
      }
      return el('div', {}, [el('h3', { textContent: heading }), list]);
    };
    let loading = false;
    details.addEventListener('toggle', async () => {
      if (!details.open || loading) return;
      loading = true;
      body.textContent = 'Loading technical details…';
      try {
        const [runtime, paths] = await Promise.all([window.nabsun.config.runtime(), window.nabsun.config.paths()]);
        body.replaceChildren(
          group('Browser engine', runtime.engine),
          group('Assistant configuration', runtime.assistant),
          group('Local files and folders', {
            'Profile folder': paths.userData,
            'Settings file': paths.configFile,
            'Plugins folder': paths.pluginsDir,
            'Personal context file': paths.soulFile,
          }),
        );
      } catch {
        body.textContent = 'Could not load technical details. Close and reopen this section to try again.';
      } finally { loading = false; }
    });
    return details;
  }

  private feedbackSection(goBack: () => void): HTMLElement {
    const back = el('button', { type: 'button', className: 'ghost', textContent: 'Back to About Nabsun' });
    back.addEventListener('click', goBack);
    const category = el('select', {}, [
      el('option', { value: 'bug', textContent: 'Report a problem' }),
      el('option', { value: 'suggestion', textContent: 'Suggest an improvement' }),
      el('option', { value: 'other', textContent: 'Other' }),
    ]);
    const message = el('textarea', {
      rows: 6, maxLength: 2000, required: true, value: this.feedbackMessage,
      placeholder: 'What worked well? What could be better?',
    });
    const email = el('input', { type: 'email', maxLength: 254, autocomplete: 'email' });
    const diagnostics = checkbox('Include app version and operating system', true,
      `Shares Nabsun ${appVersion} and your operating system.`, () => {});
    const diagnosticsInput = diagnostics.querySelector('input')!;
    diagnosticsInput.defaultChecked = true;
    const send = el('button', { type: 'submit', className: 'primary', textContent: 'Send feedback', disabled: !message.value.trim() });
    const status = el('p', { className: 'hint', role: 'status' });
    const form = el('form', { className: 'feedback-form' });
    message.addEventListener('input', () => {
      this.feedbackMessage = message.value;
      send.disabled = !message.value.trim();
      status.textContent = '';
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!message.value.trim() || send.disabled) return;
      send.disabled = true;
      status.textContent = 'Sending…';
      const fields = form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select');
      for (const field of fields) field.disabled = true;
      try {
        await window.nabsun.config.submitFeedback({
          category: category.value, message: message.value, email: email.value, diagnostics: diagnosticsInput.checked,
        });
        form.reset();
        message.value = '';
        this.feedbackMessage = '';
        status.textContent = 'Thanks. Your feedback was sent.';
      } catch {
        status.textContent = 'We couldn’t confirm delivery. Your feedback is still here. Please try again.';
      } finally {
        for (const field of fields) field.disabled = false;
        send.disabled = !message.value.trim();
      }
    });
    form.append(el('fieldset', {}, [
      el('legend', { textContent: 'Your feedback' }),
      field('Category', category),
      field('Message', message),
      field('Reply email (optional)', email, 'Include an address if you’d like us to reply.'),
      diagnostics,
      send, status,
    ]));
    return el('div', { className: 'settings-feedback' }, [back, form]);
  }
}
