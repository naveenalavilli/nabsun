import { t, translateUI } from './i18n';
import type { AccountStatus, AgentExtension, ExtensionStatus, ProviderId } from '../../shared/types';
import { ASSISTANT_ACCOUNT_NAMES } from '../../shared/assistantSettings';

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

/** Account connections embedded in Settings > Assistant choice. */
export class AssistantsView {
  private root: HTMLElement | null;
  private agents: AgentExtension[] = [];
  private accounts = new Map<ProviderId, AccountStatus>();
  private accountErrors = new Map<ProviderId, string>();
  private connections = new Map<ProviderId, { busy: boolean; signingOut?: boolean; message: string; url?: string; code?: string; error?: string }>();
  private generation = 0;

  constructor(
    private readonly onProviderChanged: () => void,
    root?: HTMLElement | null,
    private readonly onConnectionFinished?: (provider: ProviderId, connected: boolean) => void,
    private readonly onPractice?: () => Promise<void>,
  ) {
    this.root = root ?? document.querySelector<HTMLElement>('#assistants-body');
    // Subscribe once: repainting must not open duplicate sign-in tabs.
    window.nabsun.accounts.onEvent(event => {
      const state = this.connections.get(event.provider) ?? { busy: true, message: '' };
      if (event.message) state.message = event.message;
      if (event.error) state.error = event.error;
      if (event.code) state.code = event.code;
      if (event.url && event.url !== state.url) {
        state.url = event.url;
        // Claude's native sign-in opens the default browser itself.
        // GitHub requires the visible one-time code before opening its page.
        if (event.provider !== 'claude-cli' && event.provider !== 'copilot-cli') void this.openSignIn(event.provider, event.url);
      }
      if (event.done) {
        state.busy = false;
        state.url = undefined;
        state.code = undefined;
        if (event.ok) {
          state.error = undefined;
          state.message = '';
          this.accounts.set(event.provider, { provider: event.provider, supported: true, connected: true, detail: 'Connected' });
          this.onProviderChanged();
        }
        void this.render();
      }
      this.connections.set(event.provider, state);
      this.paint();
      if (event.done && !state.signingOut) this.onConnectionFinished?.(event.provider, event.ok === true);
    });
  }

  startSignIn(id: ProviderId) {
    if (this.connections.get(id)?.busy) return;
    this.accountErrors.delete(id);
    this.connections.set(id, { busy: true, message: 'Preparing your connection...' });
    this.paint();
    window.nabsun.accounts.connect(id, 'browser');
  }

  /** Moves the persistent connection controller into the latest Settings tree. */
  mount(root: HTMLElement): Promise<void> {
    if (this.root === root && this.agents.length) {
      this.paint();
      return Promise.resolve();
    }
    this.root = root;
    return this.render();
  }

  async render(): Promise<void> {
    const generation = ++this.generation;
    let agents: AgentExtension[];
    try {
      agents = await window.nabsun.agentExtensions.list();
    } catch {
      if (generation !== this.generation) return;
      if (!this.root) return;
      this.root.textContent = 'Could not load assistants. ';
      const retry = el('button', { textContent: 'Try again' });
      retry.addEventListener('click', () => void this.render());
      this.root.append(retry);
      return;
    }
    if (generation !== this.generation) return;
    this.agents = agents;
    this.paint();
    // A slow or broken CLI must not hide the other assistant or the whole panel.
    await Promise.all((['codex-cli', 'claude-cli', 'copilot-cli'] as const).map(async id => {
      let status: AccountStatus;
      let error: string | undefined;
      try { status = await window.nabsun.accounts.status(id); }
      catch {
        error = 'Could not check this account. Try connecting again.';
        status = { provider: id, supported: true, connected: false, detail: error };
      }
      if (generation !== this.generation) return;
      if (this.connections.get(id)?.busy) return;
      if (error) this.accountErrors.set(id, error); else this.accountErrors.delete(id);
      this.accounts.set(id, status);
      this.paint();
    }));
  }

  private async openSignIn(id: ProviderId, url: string): Promise<void> {
    try {
      if (id === 'copilot-cli') {
        await window.nabsun.tabs.create(url, { background: true });
      } else {
        await window.nabsun.tabs.create(url);
      }
      const state = this.connections.get(id);
      if (state?.url !== url) return;
      const recovered = state.error?.startsWith('Could not open sign-in.');
      if (recovered) state.error = undefined;
      if (id === 'copilot-cli') {
        state.message = 'GitHub is open in a new tab. Copy the code below, then switch to the GitHub tab and paste it.';
      }
      if (id === 'copilot-cli' || recovered) this.paint();
    }
    catch {
      const state = this.connections.get(id);
      if (state?.busy && state.url === url) {
        state.error = 'Could not open sign-in. Try opening the page again.';
        this.paint();
      }
    }
  }

  private paint() {
    if (!this.root) return;
    this.root.textContent = '';
    const section = this.assistantsSection();
    translateUI(section);
    this.root.append(section);
  }

  /* ------------------------------------------------------ AI assistants -- */

  private assistantsSection(): HTMLElement {
    const set = el('fieldset', { className: 'assistant-connections' });
    set.append(el('legend', { textContent: 'Account connections' }));
    set.append(
      el('div', {
        className: 'hint assistant-connections-intro',
        textContent:
          'Already use ChatGPT, Claude, or GitHub Copilot? Sign in with the same account.',
      }),
    );

    const cards = el('div', { className: 'assistant-connection-grid' });
    for (const agent of this.agents.filter(agent => agent.kind === 'cli')) cards.append(this.agentCard(agent));
    set.append(cards);
    return set;
  }

  private agentCard(agent: AgentExtension): HTMLElement {
    const accountName = ASSISTANT_ACCOUNT_NAMES[agent.id] ?? agent.name;
    const connected = this.accounts.get(agent.id)?.connected ?? false;
    const active = agent.active && (agent.kind !== 'cli' || connected);
    const card = el('article', { className: `ext-card assistant-connection-card${active ? ' active' : ''}` });

    const head = el('div', { className: 'ext-head' });
    const icon = el('div', {
      className: 'ext-icon',
      ariaHidden: 'true',
      textContent: agent.id === 'codex-cli' ? 'GPT' : accountName.charAt(0),
    });
    const titles = el('div', { className: 'ext-titles' });
    titles.append(el('div', { className: 'ext-name', textContent: t('{name} account').replace('{name}', accountName) }));
    head.append(icon, titles);

    if (active) {
      head.append(el('span', { className: 'ext-badge on', textContent: 'In use' }));
    }
    card.append(head);

    card.append(this.accountBlock(agent, accountName));
    return card;
  }

  /* ----------------------------------------------------------- accounts -- */

  private accountBlock(agent: AgentExtension, accountName: string): HTMLElement {
    const box = el('div', { className: 'ext-account' });
    const state = this.connections.get(agent.id);
    const connected = this.accounts.get(agent.id)?.connected ?? false;
    const busy = state?.busy ?? false;
    const text = state?.error || this.accountErrors.get(agent.id) ||
      (busy ? state?.message : undefined) || (connected ? `${accountName} connected`
        : this.accounts.has(agent.id) ? 'Not connected' : 'Checking connection…');
    box.append(el('div', { className: 'status-line', role: 'status', ariaLive: 'polite' }, [
      el('span', { className: `dot ${state?.error || this.accountErrors.has(agent.id) ? 'off' : connected ? 'on' : ''}` }),
      el('span', { textContent: text }),
    ]));
    const actions = el('div', { className: 'inline' });
    if (busy) {
      const cancel = el('button', { className: 'ghost', textContent: 'Cancel' });
      cancel.addEventListener('click', () => window.nabsun.accounts.cancel(agent.id));
      actions.append(el('button', { className: 'primary', disabled: true, textContent: state?.signingOut ? 'Signing out...' : 'Connecting...' }));
      if (!state?.signingOut) actions.append(cancel);
      const githubSignIn = agent.id === 'copilot-cli' && state?.url;
      if (state?.url && !githubSignIn) {
        const open = el('button', {
          className: 'ghost',
          textContent: agent.id === 'claude-cli' ? 'Open in Nabsun' : 'Open sign-in page',
        });
        open.addEventListener('click', () => void this.openSignIn(agent.id, state.url!));
        actions.append(open);
      }
      if (state?.code) {
        const code = state.code;
        box.append(el('div', { className: 'signin-code', textContent: 'Enter this code: ' + code }));
        const copy = el('button', { type: 'button', className: 'ghost', textContent: 'Copy code' });
        copy.addEventListener('click', async () => {
          try { await navigator.clipboard.writeText(code); copy.textContent = 'Code copied'; }
          catch { copy.textContent = 'Could not copy code'; }
        });
        actions.append(copy);
      }
      if (githubSignIn) {
        const githubLink = el('a', { className: 'assistants-github-link', href: githubSignIn, textContent: 'Open GitHub in a new tab ↗' });
        githubLink.addEventListener('click', event => {
          event.preventDefault();
          void this.openSignIn(agent.id, githubSignIn);
        });
        box.append(githubLink);
      }
    } else {
      if (connected && !agent.active) {
        const use = el('button', { className: 'primary', textContent: 'Use ' + accountName + ' account' });
        use.addEventListener('click', async () => {
          this.agents = await window.nabsun.agentExtensions.activate(agent.id);
          this.onProviderChanged();
          this.paint();
        });
        actions.append(use);
      } else if (!connected) {
        const connect = el('button', {
          className: 'primary',
          textContent: state?.error ? 'Retry connection' : 'Sign in with ' + accountName,
        });
        connect.addEventListener('click', () => this.startSignIn(agent.id));
        actions.append(connect);
      }
      if (connected && agent.active && this.onPractice) {
        const practice = el('button', { className: 'primary', textContent: 'Try your first task' });
        practice.addEventListener('click', async () => {
          practice.disabled = true;
          try {
            await this.onPractice?.();
          } catch {
            box.append(el('p', { role: 'alert', textContent: 'Could not open the practice page. Try again.' }));
          } finally {
            practice.disabled = false;
          }
        });
        actions.append(practice);
      }
      const repair = el('button', { className: 'ghost', textContent: 'Repair or update', title: 'Update the software that connects this assistant.' });
      repair.addEventListener('click', () => {
        ++this.generation;
        this.accountErrors.delete(agent.id);
        this.connections.set(agent.id, { busy: true, message: 'Updating your assistant...' });
        this.paint();
        window.nabsun.accounts.connect(agent.id, 'repair');
      });
      if (agent.id !== 'copilot-cli') actions.append(repair);
      if (connected) {
        const disconnect = el('button', { className: 'ghost', textContent: 'Sign out', title: 'Other apps that share this sign-in may also sign out.' });
        disconnect.addEventListener('click', async () => {
          ++this.generation;
          this.connections.set(agent.id, { busy: true, signingOut: true, message: 'Signing out...' });
          this.paint();
          try {
            const result = await window.nabsun.accounts.disconnect(agent.id);
            this.connections.set(agent.id, { busy: false, message: result.ok ? 'Signed out' : '', error: result.error });
          } catch { this.connections.set(agent.id, { busy: false, message: '', error: 'Sign-out failed. Try again.' }); }
          await this.render();
        });
        actions.append(disconnect);
      }
    }
    box.append(actions);
    return box;
  }

}

/** Chrome-compatible packages loaded into the persistent browser session. */
export class ExtensionsView {
  private root = document.querySelector<HTMLElement>('#extensions-body')!;
  private browserExts: ExtensionStatus[] = [];
  private generation = 0;

  constructor() {
    window.nabsun.extensions.onChanged((items) => {
      this.browserExts = items;
      if (this.root.offsetParent !== null) this.paint();
    });
  }

  async render(): Promise<void> {
    const generation = ++this.generation;
    try {
      this.browserExts = await window.nabsun.extensions.list();
    } catch {
      if (generation !== this.generation) return;
      this.root.textContent = 'Could not load browser extensions. ';
      const retry = el('button', { textContent: 'Try again' });
      retry.addEventListener('click', () => void this.render());
      this.root.append(retry);
      return;
    }
    if (generation === this.generation) this.paint();
  }

  private paint() {
    this.root.textContent = '';
    this.root.append(this.browserSection());
  }

  /* -------------------------------------------------- browser extensions -- */

  private browserSection(): HTMLElement {
    const set = el('fieldset');
    set.append(el('legend', { textContent: 'Browser extensions' }));

    const add = el('button', { className: 'primary', textContent: 'Load unpacked extension…' });
    const feedback = el('div', { className: 'hint' });
    add.addEventListener('click', async () => {
      const res = await window.nabsun.extensions.add();
      if (res.cancelled) return;
      feedback.textContent = res.ok
        ? `Added ${res.name}.`
        : `Could not add it: ${res.error}`;
      await this.render();
    });

    const reload = el('button', { className: 'ghost', textContent: 'Reload all' });
    reload.addEventListener('click', async () => {
      this.browserExts = await window.nabsun.extensions.reload();
      this.paint();
    });

    set.append(
      el('div', { className: 'inline' }, [add, reload]),
      feedback,
      el('div', {
        className: 'hint',
        textContent:
          'Chrome-compatible extensions, loaded from a folder containing manifest.json. Electron implements a subset of the Chrome APIs: content scripts, storage, runtime, much of tabs and webRequest. There is no Web Store install flow.',
      }),
    );

    if (!this.browserExts.length) {
      set.append(el('div', { className: 'hint', textContent: 'No extensions added yet.' }));
      return set;
    }

    for (const ext of this.browserExts) set.append(this.browserCard(ext));
    return set;
  }

  private browserCard(ext: ExtensionStatus): HTMLElement {
    const card = el('div', { className: 'ext-card' });

    const head = el('div', { className: 'ext-head' });
    if (ext.iconDataUrl) {
      head.append(el('img', { className: 'ext-icon-img', src: ext.iconDataUrl, alt: '' }));
    } else {
      head.append(el('div', { className: 'ext-icon', textContent: ext.name.charAt(0).toUpperCase() }));
    }

    const titles = el('div', { className: 'ext-titles' });
    titles.append(
      el('div', { className: 'ext-name', textContent: ext.name }),
      el('div', {
        className: 'ext-pub',
        textContent: [ext.version && `v${ext.version}`, ext.manifestVersion && `MV${ext.manifestVersion}`]
          .filter(Boolean)
          .join(' · '),
      }),
    );
    head.append(titles);

    const toggle = el('input', { type: 'checkbox', checked: ext.enabled });
    toggle.addEventListener('change', async () => {
      this.browserExts = await window.nabsun.extensions.setEnabled(ext.path, toggle.checked);
      this.paint();
    });
    head.append(toggle);
    card.append(head);

    if (ext.description) {
      card.append(el('div', { className: 'ext-summary', textContent: ext.description }));
    }

    card.append(
      el('div', { className: 'status-line' }, [
        el('span', { className: `dot ${ext.loaded ? 'on' : ext.enabled ? 'off' : ''}` }),
        el('span', {
          className: 'muted',
          textContent: ext.loaded
            ? `Loaded${ext.hasAction ? ' · has a toolbar button' : ''}`
            : ext.enabled
              ? (ext.error ?? 'Failed to load')
              : 'Disabled',
        }),
      ]),
    );

    card.append(el('div', { className: 'hint ext-path', textContent: ext.path }));

    const actions = el('div', { className: 'inline' });
    const folder = el('button', { className: 'ghost', textContent: 'Open folder' });
    folder.addEventListener('click', () => window.nabsun.extensions.openFolder(ext.path));
    const remove = el('button', { className: 'ghost', textContent: 'Remove' });
    remove.addEventListener('click', async () => {
      this.browserExts = await window.nabsun.extensions.remove(ext.path);
      this.paint();
    });
    actions.append(folder, remove);
    card.append(actions);

    return card;
  }
}
