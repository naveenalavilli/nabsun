import type { TabState } from '../../shared/types';

declare global {
  interface Window {
    privateBrowser: {
      command(command: string, value?: string): void;
      onState(listener: (tabs: TabState[], active: string | null) => void): void;
      onFocus(listener: () => void): void;
      onMessage(listener: (message: string) => void): void;
    };
  }
}

const api = window.privateBrowser;
const address = document.querySelector<HTMLInputElement>('#address')!;
const tabs = document.querySelector('#tabs')!;
const note = document.querySelector('#note')!;
const privacyNote = note.textContent;
const back = document.querySelector<HTMLButtonElement>('[data-command="back"]')!;
const forward = document.querySelector<HTMLButtonElement>('[data-command="forward"]')!;
let previousActive: string | null = null;
let previousUrl = '';
let previousTabs = '';
let editingAddress = false;

document.querySelector('#toolbar')!.addEventListener('submit', event => {
  event.preventDefault();
  editingAddress = false;
  note.textContent = privacyNote;
  api.command('navigate', address.value);
});
document.querySelectorAll<HTMLButtonElement>('[data-command]').forEach(button => {
  button.addEventListener('click', () => api.command(button.dataset.command!));
});
address.addEventListener('input', () => { editingAddress = true; });
address.addEventListener('blur', () => {
  editingAddress = false;
  address.value = previousUrl;
});
api.onFocus(() => { address.focus(); address.select(); });
api.onMessage(message => { note.textContent = message; });
api.onState((items, active) => {
  const current = items.find(tab => tab.id === active);
  const url = current?.url && current.url !== 'about:blank' ? current.url : '';
  if (active !== previousActive || url !== previousUrl) editingAddress = false;
  if (!editingAddress) {
    address.value = url;
    note.textContent = privacyNote;
  }
  previousActive = active;
  previousUrl = url;
  back.disabled = !current?.canGoBack;
  forward.disabled = !current?.canGoForward;
  const tabKey = JSON.stringify(items.map(tab => [tab.id, tab.title, tab.id === active]));
  if (previousTabs === tabKey) return;
  previousTabs = tabKey;
  tabs.replaceChildren(...items.map(tab => {
    const row = document.createElement('div');
    row.className = 'tab';
    const title = tab.url === 'about:blank' ? 'New Tab' : tab.title || 'New Tab';
    const select = document.createElement('button');
    select.className = 'tab-label';
    select.textContent = title;
    select.title = title;
    select.setAttribute('aria-current', String(tab.id === active));
    select.addEventListener('click', () => api.command('activate', tab.id));
    const close = document.createElement('button');
    close.textContent = '×';
    close.setAttribute('aria-label', 'Close ' + title);
    close.addEventListener('click', () => api.command('close', tab.id));
    row.append(select, close);
    return row;
  }));
});
