import type { SavedWorkspace } from '../../shared/types';

export class SavedWorkspacesView {
  private readonly api = window.nabsun.savedWorkspaces;
  private readonly disclosure: HTMLDetailsElement;
  private readonly form: HTMLFormElement;
  private readonly name: HTMLInputElement;
  private readonly picker: Element;
  private readonly status: Element;
  private readonly list: Element;
  private readonly opened = new Map<string, string[]>();
  private busy = false;
  private loadingTabs = 0;
  private renderGeneration = 0;

  constructor(root: HTMLElement, private readonly draft: (text: string) => boolean, currentChat: () => string | null) {
    this.disclosure = root.querySelector<HTMLDetailsElement>('#save-workspace')!;
    this.form = root.querySelector<HTMLFormElement>('#save-workspace-form')!;
    this.name = root.querySelector<HTMLInputElement>('#workspace-name')!;
    this.picker = root.querySelector('#workspace-tab-picker')!;
    this.status = root.querySelector('#saved-workspaces-status')!;
    this.list = root.querySelector('#saved-workspaces-list')!;
    this.disclosure.addEventListener('toggle', () => {
      if (this.disclosure.open) {
        void this.refreshTabs();
        this.name.focus();
      }
    });
    root.querySelector('#refresh-workspace-tabs')!.addEventListener('click', () => void this.refreshTabs());
    this.form.addEventListener('submit', event => {
      event.preventDefault();
      void this.perform(async () => {
        const ids = [...this.picker.querySelectorAll<HTMLInputElement>('input:checked')].map(input => input.value);
        if (!ids.length || ids.length > 30) {
          this.status.textContent = 'Select between 1 and 30 tabs.';
          return;
        }
        await this.api.save(this.name.value, ids, currentChat() ?? undefined);
        this.form.reset();
        this.picker.replaceChildren();
        this.disclosure.open = false;
        await this.render();
        this.status.textContent = 'Workspace saved.';
      }, 'Could not save the workspace. Refresh the tabs and try again.');
    });
  }

  async render(edited?: { id: string; index: number }) {
    const generation = ++this.renderGeneration;
    try {
      const entries = await this.api.list();
      if (generation !== this.renderGeneration) return;
      this.list.replaceChildren(...entries.map(entry => this.card(entry)));
      if (!entries.length) this.list.textContent = 'Save a set of tabs to reopen them together later.';
      if (edited) {
        const card = Array.from(this.list.children).find(node =>
          (node as HTMLElement).dataset.workspaceId === edited.id);
        const tabs = card?.querySelector('details');
        if (!tabs) return;
        tabs.open = true;
        const buttons = tabs.querySelectorAll<HTMLButtonElement>('.remove-saved-tab');
        (buttons[Math.min(edited.index, buttons.length - 1)] ?? tabs.querySelector('summary'))?.focus();
      }
    } catch {
      if (generation === this.renderGeneration) {
        this.status.textContent = 'Could not load saved workspaces. Close this panel and try again.';
      }
    }
  }

  private async refreshTabs() {
    const request = ++this.loadingTabs;
    const choices = new Map([...this.picker.querySelectorAll<HTMLInputElement>('input')]
      .map(input => [input.value, input.checked]));
    const submit = this.form.querySelector<HTMLButtonElement>('button[type=submit]')!;
    submit.disabled = true;
    try {
      const tabs = await this.api.candidates();
      if (request !== this.loadingTabs) return;
      this.picker.replaceChildren(...tabs.map((tab, index) => {
        const label = document.createElement('label');
        const checkbox = document.createElement('input');
        const text = document.createElement('span');
        checkbox.type = 'checkbox';
        checkbox.value = tab.id;
        checkbox.checked = choices.get(tab.id) ?? index < 30;
        text.textContent = tab.title || new URL(tab.url).hostname;
        label.append(checkbox, text);
        return label;
      }));
      if (!tabs.length) this.picker.textContent = 'Open a website first, then refresh this list.';
      if (tabs.length > 30) this.status.textContent = 'Choose up to 30 tabs for this workspace.';
      submit.disabled = !tabs.length;
    } catch {
      if (request === this.loadingTabs) this.picker.textContent = 'Could not load the tabs. Try Refresh.';
    }
  }

  private async perform(action: () => Promise<void>, failure: string) {
    if (this.busy) return;
    this.busy = true;
    this.status.textContent = '';
    try {
      await action();
    } catch {
      this.status.textContent = failure;
    } finally {
      this.busy = false;
    }
  }

  private card(entry: SavedWorkspace) {
    const card = document.createElement('article');
    card.className = 'saved-workspace-card';
    card.dataset.workspaceId = entry.id;
    const title = document.createElement('h3');
    title.textContent = entry.name;
    const pages = document.createElement('details');
    const pageCount = document.createElement('summary');
    pageCount.textContent = entry.pages.length === 1 ? '1 tab' : `${entry.pages.length} tabs`;
    const pageList = document.createElement('ul');
    for (const [index, page] of entry.pages.entries()) {
      const item = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = page.title || new URL(page.url).hostname;
      item.append(label);
      if (entry.pages.length > 1) {
        const removeTab = this.button('Remove', () => this.perform(async () => {
          try {
            await this.api.removePage(entry.id, index, JSON.stringify(entry.pages));
          } catch (error) {
            await this.render();
            throw error;
          }
          this.opened.delete(entry.id);
          await this.render({ id: entry.id, index });
          this.status.textContent = 'Tab removed from the saved workspace.';
        }, 'Could not remove that saved tab. Open the tab list and try again.'));
        removeTab.classList.add('remove-saved-tab');
        removeTab.setAttribute('aria-label', `Remove ${label.textContent} from saved workspace`);
        item.append(removeTab);
      }
      pageList.append(item);
    }
    pages.append(pageCount, pageList);
    const actions = document.createElement('div');
    actions.className = 'saved-workspace-actions';
    const open = this.button('Open tabs', () => this.perform(async () => {
      this.opened.set(entry.id, await this.api.open(entry.id));
      help.hidden = false;
      compare.focus();
      this.status.textContent = 'Tabs opened. Choose an assistant task to draft it.';
    }, 'Could not open the workspace. Try again.'), 'primary');

    const help = document.createElement('div');
    help.className = 'saved-workspace-actions';
    help.hidden = !this.opened.has(entry.id);
    const compare = this.button('Compare options', () => this.draftTask(entry.id, 'compare'));
    help.append(compare, this.button('Help fill out a form', () => this.draftTask(entry.id, 'form')));
    const manage = document.createElement('details');
    const manageLabel = document.createElement('summary');
    manageLabel.textContent = 'Manage';
    const rename = document.createElement('form');
    const name = document.createElement('input');
    name.required = true;
    name.maxLength = 80;
    name.value = entry.name;
    name.setAttribute('aria-label', 'Workspace name');
    const renameButton = document.createElement('button');
    renameButton.textContent = 'Rename';
    rename.append(name, renameButton);
    rename.addEventListener('submit', event => {
      event.preventDefault();
      void this.perform(async () => {
        await this.api.rename(entry.id, name.value);
        await this.render();
        this.status.textContent = 'Workspace renamed.';
      }, 'Could not rename the workspace. Enter a name and try again.');
    });
    const remove = this.button('Remove workspace', () => {
      if (!window.confirm(`Remove “${entry.name}” from saved workspaces?`)) return;
      return this.perform(async () => {
        await this.api.remove(entry.id);
        this.opened.delete(entry.id);
        await this.render();
        this.status.textContent = 'Workspace removed.';
      }, 'Could not remove the workspace. Try again.');
    });
    manage.append(manageLabel, rename, remove);
    actions.append(open, manage);
    card.append(title, pages, actions, help);
    return card;
  }

  private async draftTask(id: string, task: 'compare' | 'form') {
    await this.perform(async () => {
      const ids = this.opened.get(id) ?? [];
      const live = new Set((await this.api.candidates()).map(tab => tab.id));
      if (!ids.length || ids.some(id => !live.has(id))) {
        this.status.textContent = 'Some workspace tabs are closed or unavailable. Open the tabs again first.';
        return;
      }
      const text = task === 'compare'
        ? 'Compare the options in these workspace tabs. If my priorities are unclear, ask me what matters most. Explain the differences and include links to the options.'
        : 'Help me fill out a form using these workspace tabs. Ask which form to use and what details I want to enter. Ask me before entering personal information or submitting anything.';
      if (!this.draft(`${text}\n\nUse these browser tab IDs: ${ids.join(', ')}.`)) {
        this.status.textContent = 'There’s already a message in the composer. Finish or clear it, then try again.';
      }
    }, 'Could not prepare the draft. Try again.');
  }

  private button(label: string, action: () => void | Promise<void>, className = 'ghost') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = label;
    button.addEventListener('click', () => void action());
    return button;
  }
}
