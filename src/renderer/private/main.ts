import type { InterfaceLanguage } from '../../shared/interfaceLanguage';
import { interfaceText } from '../../shared/interfaceMessages';
import type { TabState } from '../../shared/types';

declare global {
  interface Window {
    privateBrowser: {
      command(command: string, value?: string): void;
      onState(listener: (tabs: TabState[], active: string | null, language: InterfaceLanguage) => void): void;
      onFocus(listener: () => void): void;
      onMessage(listener: (message: string) => void): void;
      onNavigationAccepted(listener: (value: string) => void): void;
      onDownloadCount(listener: (count: number) => void): void;
    };
  }
}

const api = window.privateBrowser;
const address = document.querySelector<HTMLInputElement>('#address')!;
const tabs = document.querySelector('#tabs')!;
const note = document.querySelector('#note')!;
const privacyNote = note.textContent;
let locale: InterfaceLanguage = 'en';
const text = (source: string) => interfaceText(locale, source);
const back = document.querySelector<HTMLButtonElement>('[data-command="back"]')!;
const forward = document.querySelector<HTMLButtonElement>('[data-command="forward"]')!;
let previousActive: string | null = null;
let previousUrl = '';
let previousTabs = '';
let editingAddress = false;

document.querySelector('#toolbar')!.addEventListener('submit', event => {
  event.preventDefault();
  note.textContent = text(privacyNote);
  editingAddress = true;
  api.command('navigate', address.value);
});
document.querySelectorAll<HTMLButtonElement>('[data-command]').forEach(button => {
  button.addEventListener('click', () => api.command(button.dataset.command!));
});
address.addEventListener('input', () => { editingAddress = true; });
address.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  editingAddress = false;
  address.value = previousUrl;
  note.textContent = text(privacyNote);
});
api.onFocus(() => { address.focus(); address.select(); });
api.onMessage(message => { note.textContent = text(message); });
api.onDownloadCount(count => {
  const badge = document.querySelector<HTMLElement>('#private-download-count')!;
  badge.textContent = String(count);
  badge.hidden = count === 0;
});
api.onNavigationAccepted(value => {
  if (address.value === value) editingAddress = false;
});
api.onState((items, active, language) => {
  if (locale !== language) {
    locale = language;
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
    document.title = text('Private Browsing · Nabsun');
    document.querySelector('.private-label')!.lastChild!.textContent = text('Private');
    tabs.setAttribute('aria-label', text('Private tabs'));
    for (const [command, label] of [
      ['back', 'Back'], ['forward', 'Forward'], ['reload', 'Reload'], ['new', 'New private tab'],
      ['site-controls', 'Site controls'], ['bookmarks', 'Bookmarks'], ['downloads', 'Downloads'],
    ]) {
      const button = document.querySelector(`[data-command="${command}"]`)!;
      button.setAttribute('aria-label', text(label));
      button.setAttribute('title', text(label));
    }
    address.placeholder = text('Search or enter address');
    address.setAttribute('aria-label', address.placeholder);
    previousTabs = '';
  }
  const current = items.find(tab => tab.id === active);
  const url = current?.url && current.url !== 'about:blank' ? current.url : '';
  if (active !== previousActive) editingAddress = false;
  if (!editingAddress) {
    address.value = url;
    note.textContent = text(privacyNote);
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
    const title = tab.url === 'about:blank' ? text('New Tab') : tab.title || text('New Tab');
    const select = document.createElement('button');
    select.className = 'tab-label';
    select.textContent = title;
    select.title = title;
    select.setAttribute('aria-current', String(tab.id === active));
    select.addEventListener('click', () => api.command('activate', tab.id));
    const close = document.createElement('button');
    close.textContent = '×';
    close.setAttribute('aria-label', text('Close tab: {title}').replace('{title}', title));
    close.addEventListener('click', () => api.command('close', tab.id));
    row.append(select, close);
    return row;
  }));
});
