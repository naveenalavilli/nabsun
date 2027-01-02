import { interfaceLanguages, type InterfaceLanguage } from '../../shared/interfaceLanguage';
import { interfaceText, messages } from '../../shared/interfaceMessages';

const names: Record<InterfaceLanguage, string> = {
  en: 'English', es: 'Español', ar: 'العربية', hi: 'हिन्दी',
  ja: '日本語', ko: '한국어', 'zh-CN': '简体中文', ru: 'Русский',
};
let language: InterfaceLanguage = 'en';
let initialized = false;

export function formatCount(count: number): string {
  return count.toLocaleString(language);
}

export function t(source: string): string {
  return interfaceText(language, source);
}

const sources = new WeakMap<Node, Map<string, { source: string; rendered: string }>>();

function translate(node: Node, key: string, value: string, write: (text: string) => void): void {
  let entries = sources.get(node);
  const previous = entries?.get(key);
  const source = previous?.rendered === value ? previous.source : value;
  const trimmed = source.trim();
  if (!trimmed) return;
  const shortcut = Object.hasOwn(messages, trimmed) ? '' : trimmed.match(/ \(Ctrl\+[^)]+\)$/)?.[0] ?? '';
  const label = shortcut ? trimmed.slice(0, -shortcut.length) : trimmed;
  const translated = t(label) + shortcut;
  if (!previous && translated === trimmed && !Object.hasOwn(messages, label)) return;
  const rendered = source.replace(trimmed, () => translated);
  if (!entries) sources.set(node, entries = new Map());
  entries.set(key, { source, rendered });
  if (rendered !== value) write(rendered);
}

// Keep the English source for status changes so a later language switch is reversible.
export function setTranslatedText(element: HTMLElement, source: string): void {
  element.textContent = source;
  translateUI(element);
}

/** Apply only to app-authored UI, never to a website, transcript, or editable value. */
export function translateUI(root: HTMLElement): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: node => node.parentElement?.closest('svg, textarea, .interface-language select, #attached-files, #local-folder-access, #prompt-queue, #omnibox-text, #omnibox-scheme, .ribbon-status, [translate=no]')
      ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  while (walker.nextNode()) {
    const node = walker.currentNode;
    translate(node, 'text', node.nodeValue ?? '', value => { node.nodeValue = value; });
  }
  for (const element of [root, ...root.querySelectorAll('[title], [aria-label], [placeholder]')]) {
    for (const attribute of ['title', 'aria-label', 'placeholder']) {
      if (element.closest('[translate=no]')) continue;
      const value = element.getAttribute(attribute);
      if (value) translate(element, attribute, value, translated => element.setAttribute(attribute, translated));
    }
  }
}

export function applyInterfaceLanguage(next: InterfaceLanguage): void {
  if (initialized && language === next) return;
  initialized = true;
  language = next;
  document.documentElement.lang = next;
  // The outer shell hosts native browser views with fixed coordinates. Mirror
  // the UI inside those bounds, without moving the sidebar or its resize handle.
  for (const id of ['sidebar', 'workspace']) {
    const region = document.getElementById(id);
    if (region) region.dir = next === 'ar' ? 'rtl' : 'ltr';
  }
  for (const selector of [
    '#browser-menu', '#new-tab', '#window-controls', '#toolbar > button', '#browser-ribbon',
    '#view-passwords .view-head', '#view-bookmarks .view-head', '#pw-save', '#pw-never', '#findbar', '#new-tab-address', '.assistant-titlebar', '.assistant-startup', '#composer', '#workspace-close', '.chat-welcome', '[data-chat-role]',
    '#saved-prompts-btn', '#view-saved-prompts .view-head', '#saved-prompt-form', '#saved-prompt-list .saved-workspace-actions', '#saved-prompt-list .saved-prompt-edit',
    '.session-search',
  ]) {
    for (const region of document.querySelectorAll<HTMLElement>(selector)) translateUI(region);
  }
}

export function appendLanguageOptions(select: HTMLSelectElement): void {
  for (const code of interfaceLanguages) {
    const option = new Option(names[code], code);
    option.lang = code;
    option.dir = code === 'ar' ? 'rtl' : 'ltr';
    select.add(option);
  }
}

export function languagePicker(selected: InterfaceLanguage, onSaved?: (next: Awaited<ReturnType<typeof window.nabsun.settings.set>>) => void): HTMLElement {
  const root = document.createElement('div');
  root.className = 'interface-language';
  const label = document.createElement('label');
  label.innerHTML = `<span class="interface-language-label">Interface language</span>
    <svg class="interface-language-globe" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/>
      <path d="M3 12h18"/>
    </svg>
    <svg class="interface-language-chevron" viewBox="0 0 16 16" aria-hidden="true">
      <path d="m4 6 4 4 4-4"/>
    </svg>`;
  const select = document.createElement('select');
  appendLanguageOptions(select);
  select.value = selected;
  label.append(select);
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  root.append(label, status);
  translateUI(root);
  select.addEventListener('change', async () => {
    const value = interfaceLanguages.find(code => code === select.value);
    if (!value) return;
    const hadFocus = document.activeElement === select;
    select.disabled = true;
    status.textContent = '';
    try {
      const next = await window.nabsun.settings.set({ interfaceLanguage: value });
      selected = next.interfaceLanguage;
      applyInterfaceLanguage(selected);
      onSaved?.(next);
    } catch {
      select.value = selected;
      status.textContent = t('Could not save your choice. Please try again.');
    } finally {
      select.disabled = false;
      if (hadFocus && document.activeElement === document.body) select.focus();
    }
  });
  return root;
}
