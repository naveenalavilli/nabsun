import { renderRibbon, startRibbon } from './ribbon';
import { isImeKey } from './keyboard';
import { applyInterfaceLanguage, formatCount, t, translateUI } from './i18n';
import { APPROVAL_MODES, approvalMode, needsSetupPrompt, needsUsageAgreement } from '../../shared/assistantSettings';
import { googleSignInRecoveryUrl } from '../../shared/googleSignIn';
import type { DownloadEntry, ExtensionStatus, ProviderId, Settings, TabState, WindowState } from '../../shared/types';
import { WorkflowsView } from './workflows';
import {ActivityView} from './activity';
import { ExtensionsView } from './extensions';
import { BookmarksView, PasswordsView } from './vault';
import { ChatView } from './chat';
import { SettingsView } from './settings';
import { OnboardingView } from './onboarding';
import { SavedWorkspacesView } from './savedWorkspaces';
import { ScheduledTasksView } from './scheduledTasks';
import { downloadUpdate, paintUpdates, startUpdateChecks } from './updates';
import { detachedTabDragType, tabDragType } from '../../shared/tabDrag';

const assistantWindow = new URLSearchParams(location.search).get('assistant') === '1';
document.documentElement.classList.add(assistantWindow ? 'assistant-window' : 'browser-window');
document.documentElement.dataset.platform = window.nabsun.platform;

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;

let state: WindowState | null = null;
let settings: Settings | null = null;
let bookmarkedUrls = new Set<string>();

/* ------------------------------------------------------------- tab strip -- */

const tabsEl = $('#tabs');
let draggingTab = false;

function renderTabs(next: WindowState) {
  if (draggingTab) return;
  tabsEl.textContent = '';
  for (const tab of next.tabs) {
    tabsEl.appendChild(renderTab(tab, tab.id === next.activeTabId));
  }
}

function renderTab(tab: TabState, active: boolean): HTMLElement {
  const el = document.createElement('div');
  el.className = `tab${active ? ' active' : ''}${tab.agentControlled ? ' agent' : ''}`;
  el.title = `${tab.title}\n${tab.url}`;
  el.setAttribute('role', 'tab');

  if (tab.loading) {
    el.appendChild(Object.assign(document.createElement('div'), { className: 'spinner' }));
  } else if (tab.favicon) {
    const img = document.createElement('img');
    img.className = 'favicon';
    img.src = tab.favicon;
    // A broken favicon must not leave a torn image in the strip.
    img.addEventListener('error', () => img.replaceWith(fallbackIcon(tab)));
    el.appendChild(img);
  } else {
    el.appendChild(fallbackIcon(tab));
  }

  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = !tab.title || (tab.title === 'New Tab' && tab.url === 'about:blank') ? t('New Tab') : tab.title;
  el.appendChild(label);
  if (tab.detached) el.title += '\n' + t('Open in a separate window');

  if (tab.audible) {
    const audio = document.createElement('span');
    audio.textContent = tab.muted ? '🔇' : '🔊';
    audio.style.fontSize = '10px';
    audio.addEventListener('click', (e) => {
      e.stopPropagation();
      window.nabsun.tabs.mute(tab.id, !tab.muted);
    });
    el.appendChild(audio);
  }

  const close = document.createElement('button');
  close.className = 'close';
  close.textContent = '✕';
  close.setAttribute('aria-label', t('Close tab: {title}').replace('{title}', () => label.textContent ?? ''));
  close.addEventListener('click', (e) => {
    e.stopPropagation();
    window.nabsun.tabs.close(tab.id);
  });
  el.appendChild(close);

  el.addEventListener('click', () => window.nabsun.tabs.activate(tab.id));
  el.addEventListener('contextmenu', event => {
    event.preventDefault();
    window.nabsun.tabs.showMenu(tab.id);
  });
  el.addEventListener('auxclick', (e) => {
    if (e.button === 1) window.nabsun.tabs.close(tab.id);
  });

  // Drag to reorder, dropping before or after depending on which half of the
  // target tab the pointer is over.
  el.draggable = true;
  el.dataset.tabId = tab.id;
  el.addEventListener('dragstart', (e) => {
    if (!e.dataTransfer) return;
    draggingTab = true;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(tabDragType, tab.id);
    el.classList.add('dragging');
  });
  el.addEventListener('dragend', event => {
    draggingTab = false;
    if (!tab.detached && event.dataTransfer?.dropEffect === 'none') window.nabsun.tabs.dragOut(tab.id);
    el.classList.remove('dragging');
    for (const t of tabsEl.children) t.classList.remove('drop-before', 'drop-after');
    if (state) renderTabs(state);
  });
  el.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.some(type => type === tabDragType || type === detachedTabDragType)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = el.getBoundingClientRect();
    const after = e.clientX > rect.left + rect.width / 2;
    el.classList.toggle('drop-before', !after);
    el.classList.toggle('drop-after', after);
  });
  el.addEventListener('dragleave', () => el.classList.remove('drop-before', 'drop-after'));
  el.addEventListener('drop', (e) => {
    const detachedId = e.dataTransfer?.getData(detachedTabDragType);
    const draggedId = detachedId || e.dataTransfer?.getData(tabDragType);
    if (!draggedId || !state) return;
    e.preventDefault();
    e.stopPropagation();
    el.classList.remove('drop-before', 'drop-after');
    if (!detachedId && draggedId === tab.id) return;
    const rect = el.getBoundingClientRect();
    const after = e.clientX > rect.left + rect.width / 2;
    const from = state.tabs.findIndex((t) => t.id === draggedId);
    let to = state.tabs.findIndex((t) => t.id === tab.id) + (after ? 1 : 0);
    // Removing the dragged tab first shifts every later index down by one.
    if (from < 0) return;
    if (from < to) to -= 1;
    if (detachedId) window.nabsun.tabs.dropBack(draggedId, to);
    else window.nabsun.tabs.reorder(draggedId, to);
  });

  return el;
}

const tabStrip = document.querySelector('#tabstrip');
tabStrip?.addEventListener('dragover', event => {
  const drag = event as DragEvent;
  if (!drag.dataTransfer?.types.includes(detachedTabDragType)) return;
  drag.preventDefault();
  drag.dataTransfer.dropEffect = 'move';
});
tabStrip?.addEventListener('drop', event => {
  const drag = event as DragEvent;
  const id = drag.dataTransfer?.getData(detachedTabDragType);
  if (!id || !state) return;
  drag.preventDefault();
  window.nabsun.tabs.dropBack(id, state.tabs.length);
});

function fallbackIcon(tab: TabState): HTMLElement {
  const span = document.createElement('span');
  span.className = 'fallback-icon';
  try {
    span.textContent = new URL(tab.url).hostname.replace(/^www\./, '').charAt(0).toUpperCase();
  } catch {
    span.textContent = '•';
  }
  return span;
}

/* --------------------------------------------------------------- toolbar -- */

const omnibox = $('#omnibox');
const newTabAddress = $<HTMLInputElement>('#new-tab-address');
let addressTabId: string | null = null;
const omniboxText = $('#omnibox-text');
const omniboxScheme = $('#omnibox-scheme');
const bookmarkBtn = $('#bookmark');

function renderToolbar(next: WindowState) {
  if (addressTabId && addressTabId !== next.activeTabId) closeNewTabAddress();
  const active = next.tabs.find((t) => t.id === next.activeTabId);
  $<HTMLButtonElement>('#nav-back').disabled = !active?.canGoBack;
  $<HTMLButtonElement>('#nav-forward').disabled = !active?.canGoForward;
  const reload = $('#nav-reload');
  reload.classList.toggle('loading', !!active?.loading);
  reload.setAttribute('aria-label', t(active?.loading ? 'Stop loading' : 'Reload'));
  reload.title = active?.loading ? t('Stop loading') : t('Reload') + ' (Ctrl+R)';

  const url = active?.url ?? '';
  $('#google-sign-in-help').hidden = !!active?.error || !googleSignInRecoveryUrl(url);
  $('#site-controls').hidden = !!active?.error || !/^https?:\/\//i.test(url);
  if (/^nabsun:\/\/settings\/?$/.test(url)) {
    omnibox.classList.remove('placeholder');
    omniboxScheme.textContent = '';
    omniboxText.textContent = 'nabsun://settings';
  } else if (!url || url === 'about:blank' || url.startsWith('nabsun://')) {
    omnibox.classList.add('placeholder');
    omniboxScheme.textContent = '';
    omniboxText.textContent = t('Search or enter address');
  } else {
    omnibox.classList.remove('placeholder');
    try {
      const parsed = new URL(url);
      omniboxScheme.textContent = parsed.protocol === 'https:' ? '🔒' : '⚠';
      omniboxText.textContent = `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      omniboxScheme.textContent = '';
      omniboxText.textContent = url;
    }
  }

  const blocked = active?.blockedPopups ?? 0;
  $('#popup-badge').hidden = !blocked;
  $('#popup-badge').textContent = String(blocked);
  $('#site-controls').title = blocked ? t('Site controls: {count} pop-up(s) blocked').replace('{count}', formatCount(blocked)) : t('Site controls');
  bookmarkBtn.setAttribute('aria-label', t(bookmarkedUrls.has(url) ? 'Remove bookmark' : 'Bookmark this page'));
  bookmarkBtn.classList.toggle('on', bookmarkedUrls.has(url));
}

function activeTabId(): string | null {
  return state?.activeTabId ?? null;
}

function closeNewTabAddress() {
  addressTabId = null;
  newTabAddress.hidden = true;
  omnibox.hidden = false;
}

function wireToolbar() {
  const googleHelp = $<HTMLButtonElement>('#google-sign-in-help');
  googleHelp.addEventListener('click', () => {
    googleHelp.disabled = true;
    void window.nabsun.window.googleSignInHelp().catch(() => {}).finally(() => { googleHelp.disabled = false; });
  });
  $('#nav-back').addEventListener('click', () => {
    const id = activeTabId();
    if (id) window.nabsun.tabs.back(id);
  });
  $('#nav-forward').addEventListener('click', () => {
    const id = activeTabId();
    if (id) window.nabsun.tabs.forward(id);
  });
  $('#nav-reload').addEventListener('click', () => {
    const id = activeTabId();
    if (!id) return;
    const tab = state?.tabs.find((t) => t.id === id);
    if (tab?.loading) window.nabsun.tabs.stop(id);
    else window.nabsun.tabs.reload(id);
  });
  $('#new-tab').addEventListener('click', () => void window.nabsun.tabs.create());

  omnibox.addEventListener('click', () => openOmnibox());
  newTabAddress.addEventListener('blur', closeNewTabAddress);
  newTabAddress.addEventListener('keydown', event => {
    if (isImeKey(event)) return;
    if (event.key === 'Escape') closeNewTabAddress();
    if (event.key !== 'Enter' || !addressTabId || !newTabAddress.value.trim()) return;
    event.preventDefault();
    window.nabsun.tabs.navigate(addressTabId, newTabAddress.value.trim());
    closeNewTabAddress();
  });

  bookmarkBtn.addEventListener('click', async () => {
    const tab = state?.tabs.find((t) => t.id === state?.activeTabId);
    if (!tab || !/^https?:/.test(tab.url)) return;
    const existing = (await window.nabsun.data.bookmarks()).find((b) => b.url === tab.url);
    if (existing) await window.nabsun.data.removeBookmark(existing.id);
    else await window.nabsun.data.addBookmark(tab.url, tab.title);
    await refreshBookmarks();
  await bookmarksView.refresh();
  });

  $('#sidebar-toggle').addEventListener('click', () => window.nabsun.window.toggleSidebar());

  $('#win-min').addEventListener('click', () => window.nabsun.window.minimize());
  $('#browser-menu').addEventListener('click', () => window.nabsun.window.showMenu());
  $('#site-controls').addEventListener('click', () => {
    const bounds = $('#site-controls').getBoundingClientRect();
    window.nabsun.window.showSiteControls(Math.round(bounds.left), Math.round(bounds.bottom));
  });
  $('#win-max').addEventListener('click', () => window.nabsun.window.maximize());
  $('#win-close').addEventListener('click', () => window.nabsun.window.close());
}

/**
 * The omnibox is a transparent overlay view owned by the main process, because
 * a dropdown drawn by this renderer would be painted over by the page view.
 */
function openOmnibox() {
  const tab = state?.tabs.find((t) => t.id === state?.activeTabId);
  const query = tab && !tab.url.startsWith('nabsun://') ? tab.url : '';
  window.nabsun.window.showOverlay('omnibox', { query });
}

async function refreshBookmarks() {
  const list = await window.nabsun.data.bookmarks();
  bookmarkedUrls = new Set(list.map((b) => b.url));
  if (state) renderToolbar(state);
}

/* --------------------------------------------------------------- findbar -- */

const findbar = $('#findbar');
const findInput = $<HTMLInputElement>('#find-input');

function wireFind() {
  findInput.addEventListener('input', () => window.nabsun.find.start(findInput.value));
  findInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') window.nabsun.find.next(!e.shiftKey);
    if (e.key === 'Escape') closeFind();
  });
  $('#find-next').addEventListener('click', () => window.nabsun.find.next(true));
  $('#find-prev').addEventListener('click', () => window.nabsun.find.next(false));
  $('#find-close').addEventListener('click', () => closeFind());

  window.nabsun.onFindResult((r) => {
    $('#find-count').textContent = r.matches ? `${r.activeMatch}/${r.matches}` : 'No results';
  });
}

function openFind(notifyMain = true) {
  findbar.hidden = false;
  if (notifyMain) window.nabsun.find.start(findInput.value);
  findInput.focus();
  findInput.select();
}

function closeFind(notifyMain = true) {
  findbar.hidden = true;
  findInput.value = '';
  $('#find-count').textContent = '';
  if (notifyMain) window.nabsun.find.stop();
}

/* --------------------------------------------------------------- sidebar -- */

function wireSidebarResize() {
  const resizer = $('#sidebar-resizer');
  let dragging = false;

  const finishResize = () => {
    dragging = false;
    resizer.classList.remove('dragging');
  };

  resizer.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || document.documentElement.classList.contains('workspace-open')) return;
    dragging = true;
    resizer.classList.add('dragging');
    e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    if (!(e.buttons & 1) || document.documentElement.classList.contains('workspace-open')) {
      finishResize();
      return;
    }
    // The sidebar is anchored right, so its width is the distance to the edge.
    window.nabsun.window.resizeSidebar(Math.round(window.innerWidth - e.clientX));
  });
  window.addEventListener('mouseup', finishResize);
  window.addEventListener('blur', finishResize);
}

/* ------------------------------------------------------------- downloads -- */

function formatBytes(n: number): string {
  if (!n) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

let latestDownloads: DownloadEntry[] = [];
let downloadStates = new Map<string, DownloadEntry['state']>();
let downloadsObserved = false;
let hasNewDownload = false;

function updateDownloadIndicator(items: DownloadEntry[]) {
  const button = $('#downloads-btn') as HTMLButtonElement;
  const badge = $('#dl-badge');
  const active = items.filter(item => item.state === 'progressing');
  if (active.length) {
    const totalsKnown = active.every(item => item.totalBytes > 0);
    const total = active.reduce((sum, item) => sum + item.totalBytes, 0);
    const received = active.reduce((sum, item) => sum + item.receivedBytes, 0);
    const percent = totalsKnown && total > 0 ? Math.min(100, Math.round(received / total * 100)) : null;
    button.dataset.state = 'active';
    button.classList.toggle('download-indeterminate', percent === null);
    button.style.setProperty('--download-progress', `${Math.max(4, percent ?? 22)}%`);
    const status = document.documentElement.lang !== 'en'
      ? t('Downloads in progress: {count}').replace('{count}', formatCount(active.length)) + (percent === null ? '' : `, ${percent}%`)
      : percent === null ? `${active.length} download${active.length === 1 ? '' : 's'} in progress` : `${active.length === 1 ? 'Downloading' : `${active.length} downloads`}, ${percent}%`;
    button.setAttribute('aria-label', status);
    button.title = `${status} (Ctrl+J)`;
    badge.hidden = true;
    return;
  }

  button.classList.remove('download-indeterminate');
  button.style.removeProperty('--download-progress');
  button.dataset.state = hasNewDownload ? 'new' : 'idle';
  button.setAttribute('aria-label', t(hasNewDownload ? 'New download ready. Open Downloads' : 'Downloads'));
  button.title = hasNewDownload ? t('New download ready (Ctrl+J)') : t('Downloads') + ' (Ctrl+J)';
  badge.hidden = !hasNewDownload;
}

function renderDownloads(items: DownloadEntry[]) {
  if (downloadsObserved) {
    for (const item of items) {
      const before = downloadStates.get(item.id);
      if (item.state !== 'progressing' && before !== item.state) hasNewDownload = true;
    }
  }
  downloadsObserved = true;
  latestDownloads = items;
  downloadStates = new Map(items.map(item => [item.id, item.state]));
  updateDownloadIndicator(items);

  const list = $('#download-list');
  list.textContent = '';

  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.style.padding = '20px 4px';
    empty.textContent = t('No downloads yet.');
    list.append(empty);
    return;
  }

  for (const item of items) {
    const row = document.createElement('div');
    row.className = `dl ${item.state}`;

    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = item.installer ? 'Nabsun update' : item.filename;
    name.title = item.savePath;

    const meta = document.createElement('div');
    meta.className = 'meta';
    if (item.state === 'progressing') {
      meta.textContent = item.totalBytes
        ? `${formatBytes(item.receivedBytes)} of ${formatBytes(item.totalBytes)}${item.paused ? ' · paused' : ''}`
        : `${formatBytes(item.receivedBytes)}${item.paused ? ' · paused' : ''}`;
    } else if (item.state === 'completed') {
      meta.textContent = item.installer
        ? window.nabsun.platform === 'darwin' ? 'Open the installer, then drag Nabsun into Applications.' : 'Ready to install. Open the installer and follow the prompts.'
        : `${formatBytes(item.receivedBytes)} · done`;
    } else {
      meta.textContent = item.state === 'cancelled' ? 'Cancelled' : item.installer ? 'The update download didn’t finish.' : 'Interrupted';
    }

    row.append(name, meta);

    if (item.state === 'progressing') {
      const bar = document.createElement('div');
      bar.className = 'bar';
      const fill = document.createElement('div');
      // An unknown total (no Content-Length) shows an indeterminate-ish bar.
      fill.style.width = item.totalBytes
        ? `${Math.min(100, (item.receivedBytes / item.totalBytes) * 100)}%`
        : '40%';
      bar.append(fill);
      row.append(bar);
    }

    const actions = document.createElement('div');
    actions.className = 'row-actions';
    const button = (label: string, fn: () => void) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.addEventListener('click', fn);
      return b;
    };

    if (item.state === 'progressing') {
      actions.append(
        button(item.paused ? 'Resume' : 'Pause', () => window.nabsun.downloads.togglePause(item.id)),
        button('Cancel', () => window.nabsun.downloads.cancel(item.id)),
      );
    } else if (item.state === 'completed') {
      actions.append(
        button(item.installer ? 'Open installer' : 'Open', () => window.nabsun.downloads.open(item.id)),
        button('Show in folder', () => window.nabsun.downloads.reveal(item.id)),
      );
    }
    if (item.installer && (item.state === 'cancelled' || item.state === 'interrupted')) {
      actions.append(button('Try again', () => void downloadUpdate()));
    }
    if (actions.childElementCount) row.append(actions);

    list.append(row);
  }
}

function acknowledgeDownloads() {
  hasNewDownload = false;
  updateDownloadIndicator(latestDownloads);
}

function wireDownloads() {
  $('#downloads-btn').addEventListener('click', async () => {
    acknowledgeDownloads();
    window.nabsun.window.toggleSidebar(true);
    showView('downloads');
    renderDownloads(await window.nabsun.downloads.list());
  });
  $('#dl-clear').addEventListener('click', () => window.nabsun.downloads.clearFinished());
  $('#dl-folder').addEventListener('click', () => window.nabsun.downloads.openFolder());

  window.nabsun.downloads.onChanged((items) => {
    // Keep progress and new-download state live even when the panel is hidden.
    renderDownloads(items);
  });
  void window.nabsun.downloads.list().then(renderDownloads);
}

/* ------------------------------------------------- extension action bar -- */

/**
 * Chromium does not draw extension toolbar buttons, so the browser does. The
 * popup itself is a native view the main process anchors under the button.
 */
function renderExtensionActions(items: ExtensionStatus[]) {
  const bar = $('#ext-actions');
  bar.textContent = '';
  for (const ext of items) {
    if (!ext.loaded || !ext.hasAction) continue;
    const btn = document.createElement('button');
    btn.className = 'ext-action';
    btn.title = ext.name;
    btn.setAttribute('aria-label', ext.name);

    if (ext.iconDataUrl) {
      const img = document.createElement('img');
      img.src = ext.iconDataUrl;
      img.alt = '';
      btn.append(img);
    } else {
      const letter = document.createElement('span');
      letter.className = 'letter';
      letter.textContent = ext.name.charAt(0).toUpperCase();
      btn.append(letter);
    }

    btn.addEventListener('click', () => {
      // The main process needs a window coordinate to anchor the popup to.
      const rect = btn.getBoundingClientRect();
      window.nabsun.extensions.openAction(ext.id, rect.right);
    });
    bar.append(btn);
  }
}

type ViewName =
  | 'onboarding'
  | 'chat'
  | 'history'
  | 'settings'
  | 'downloads'
  | 'extensions'
  | 'bookmarks'
  | 'saved-workspaces'
  | 'scheduled-tasks'
  | 'saved-prompts'
  | 'passwords';

const selectedSessionIds = new Set<string>();
let bulkDeleteArmed = false;
let sessionsRevision = 0;
const sessionSearch = $<HTMLInputElement>('#session-search');
let sessionSearchTimer: ReturnType<typeof setTimeout>;
sessionSearch.addEventListener('input', () => {
  selectedSessionIds.clear();
  bulkDeleteArmed = false;
  sessionsRevision++;
  const status = document.createElement('p');
  status.className = 'muted';
  status.setAttribute('role', 'status');
  status.textContent = t('Searching chats…');
  $('#session-list').replaceChildren(status);
  clearTimeout(sessionSearchTimer);
  sessionSearchTimer = setTimeout(() => void renderSessions(true), 120);
});

function showView(name: ViewName) {
  if (name !== 'history') {
    selectedSessionIds.clear();
    bulkDeleteArmed = false;
  }
  if (name === 'chat' && settings && needsUsageAgreement(settings)) name = 'onboarding';
  if (assistantWindow && name !== 'passwords') passwordsView.clear();
  if (name === 'settings' || name === 'onboarding') {
    window.nabsun.window.openWorkspace(name);
    return;
  }
  if (!assistantWindow) {
    closeWorkspace();
    window.nabsun.window.openAssistantView(name);
    return;
  }
  for (const view of document.querySelectorAll('.view')) view.classList.remove('active');
  $(`#view-${name}`).classList.add('active');
  if (name === 'extensions') void extensionsView.render();
  if (name === 'bookmarks') void bookmarksView.render();
  if (name === 'saved-workspaces') void savedWorkspacesView.render();
  if (name === 'scheduled-tasks') void scheduledTasksView.render();
  if (name === 'saved-prompts') void renderSavedPrompts();
  if (name === 'passwords') void passwordsView.render();
  if (name === 'history') void renderSessions();
}

async function renderSavedPrompts() {
  const list = $('#saved-prompt-list');
  const status = $('#saved-prompt-status');
  try {
    const prompts = await window.nabsun.savedPrompts.list();
    list.replaceChildren();
    if (!prompts.length) list.textContent = t('No saved prompts yet.');
    for (const prompt of prompts) {
      const item = document.createElement('article');
      item.className = 'saved-workspace-card';
      const name = Object.assign(document.createElement('h3'), { textContent: prompt.name });
      const preview = Object.assign(document.createElement('p'), { textContent: prompt.text, dir: 'auto' });
      const use = Object.assign(document.createElement('button'), { type: 'button', className: 'primary', textContent: 'Add to draft' });
      use.addEventListener('click', () => {
        const existing = $<HTMLTextAreaElement>('#prompt').value;
        showView('chat');
        chat.ask(existing.trim() ? `${existing}\n\n${prompt.text}` : prompt.text);
      });
      const remove = Object.assign(document.createElement('button'), { type: 'button', className: 'ghost', textContent: 'Remove' });
      remove.addEventListener('click', async () => {
        remove.disabled = true;
        try {
          await window.nabsun.savedPrompts.remove(prompt.id);
          await renderSavedPrompts();
        } catch {
          status.textContent = t('Could not remove the prompt. Try again.');
          remove.disabled = false;
        }
      });
      const actions = Object.assign(document.createElement('div'), { className: 'saved-workspace-actions' });
      const edit = document.createElement('details');
      edit.className = 'saved-prompt-edit';
      edit.innerHTML = '<summary>Edit</summary><form><label>Name<input name="name" maxlength="80" required></label>' +
        '<label>Prompt<textarea name="text" rows="4" maxlength="4000" required></textarea></label>' +
        '<button type="submit" class="primary">Save prompt</button><p class="hint" role="status"></p></form>';
      const editForm = edit.querySelector('form')!;
      editForm.querySelector<HTMLInputElement>('input[name="name"]')!.value = prompt.name;
      editForm.querySelector<HTMLTextAreaElement>('textarea[name="text"]')!.value = prompt.text;
      editForm.addEventListener('submit', async event => {
        event.preventDefault();
        const fields = new FormData(editForm);
        const save = editForm.querySelector<HTMLButtonElement>('button[type="submit"]')!;
        const feedback = editForm.querySelector<HTMLElement>('[role="status"]')!;
        save.disabled = true;
        feedback.textContent = '';
        try {
          await window.nabsun.savedPrompts.save(String(fields.get('name') ?? ''), String(fields.get('text') ?? ''), prompt.id);
          status.textContent = t('Prompt saved.');
          await renderSavedPrompts();
          $('#saved-prompt-status').focus();
        } catch {
          feedback.textContent = t('Could not save the prompt. Check its name and text and try again.');
        } finally {
          save.disabled = false;
        }
      });
      actions.append(use, remove);
      translateUI(actions);
      translateUI(edit);
      item.append(name, preview, actions, edit);
      list.append(item);
    }
  } catch {
    status.textContent = t('Could not load saved prompts.');
  }
}

function closeWorkspace() {
  document.documentElement.classList.remove('workspace-open');
  $('#workspace').hidden = true;
  window.nabsun.window.openWorkspace(null);
}

async function renderSessions(force = false) {
  if (!$('#view-history').classList.contains('active')) return;
  const container = $('#session-list');
  if (!force && container.querySelector('.session-rename-input:focus')) return;
  const revision = ++sessionsRevision;
  const query = sessionSearch.value.trim();
  const list = await window.nabsun.sessions.list(query).catch(() => null);
  if (revision !== sessionsRevision || query !== sessionSearch.value.trim() || !$('#view-history').classList.contains('active')) return;
  if (!force && container.querySelector('.session-rename-input:focus')) return;
  if (!list) {
    container.textContent = t('Could not load chats. Try again.');
    return;
  }
  container.textContent = '';
  const availableIds = new Set(list.map((item) => item.id));
  let selectionPruned = false;
  for (const id of selectedSessionIds) {
    if (!availableIds.has(id)) {
      selectedSessionIds.delete(id);
      selectionPruned = true;
    }
  }
  if (selectionPruned) bulkDeleteArmed = false;
  if (!list.length) {
    selectedSessionIds.clear();
    bulkDeleteArmed = false;
    container.append(
      Object.assign(document.createElement('div'), {
        className: 'muted',
        textContent: query ? t('No chats match your search.') : t('No previous chats yet.'),
      }),
    );
    return;
  }

  const toolbar = document.createElement('div');
  toolbar.className = 'session-selection-toolbar';

  const selectAllLabel = document.createElement('label');
  selectAllLabel.className = 'session-select-all';
  const selectAll = document.createElement('input');
  selectAll.type = 'checkbox';
  selectAll.setAttribute('aria-label', 'Select all chats');
  selectAllLabel.append(
    selectAll,
    Object.assign(document.createElement('span'), { textContent: 'Select all' }),
  );

  const selectionStatus = document.createElement('span');
  selectionStatus.className = 'session-selection-status';
  selectionStatus.setAttribute('role', 'status');
  selectionStatus.setAttribute('aria-live', 'polite');

  const deleteSelected = document.createElement('button');
  deleteSelected.type = 'button';
  deleteSelected.className = 'ghost session-delete-selected';

  const checkboxes = new Map<string, HTMLInputElement>();
  const updateSelection = (selectionChanged = false) => {
    if (selectionChanged) bulkDeleteArmed = false;
    const count = selectedSessionIds.size;
    selectAll.checked = count === list.length;
    selectAll.indeterminate = count > 0 && count < list.length;
    selectionStatus.textContent = count ? `${count} selected` : 'Select chats to delete';
    deleteSelected.disabled = count === 0;
    deleteSelected.classList.toggle('danger', bulkDeleteArmed);
    deleteSelected.classList.toggle('ghost', !bulkDeleteArmed);
    deleteSelected.textContent = bulkDeleteArmed
      ? `Delete ${count} chat${count === 1 ? '' : 's'}?`
      : `Delete selected${count ? ` (${count})` : ''}`;
    for (const [id, checkbox] of checkboxes) checkbox.checked = selectedSessionIds.has(id);
  };

  selectAll.addEventListener('change', () => {
    selectedSessionIds.clear();
    if (selectAll.checked) for (const item of list) selectedSessionIds.add(item.id);
    updateSelection(true);
  });
  deleteSelected.addEventListener('click', async () => {
    if (!selectedSessionIds.size) return;
    if (!bulkDeleteArmed) {
      bulkDeleteArmed = true;
      updateSelection();
      deleteSelected.focus();
      return;
    }
    const ids = [...selectedSessionIds];
    deleteSelected.disabled = true;
    deleteSelected.textContent = `Deleting ${ids.length}…`;
    let failures = 0;
    for (const id of ids) {
      try {
        await window.nabsun.sessions.remove(id);
      } catch {
        failures++;
      }
    }
    if (!failures) selectedSessionIds.clear();
    bulkDeleteArmed = false;
    await renderSessions();
    if (failures) {
      const status = container.querySelector<HTMLElement>('.session-selection-status');
      if (status) status.textContent = `Could not delete ${failures} chat${failures === 1 ? '' : 's'}. Try again.`;
    }
  });

  toolbar.append(selectAllLabel, selectionStatus, deleteSelected);
  container.append(toolbar);

  const items = document.createElement('div');
  items.className = 'session-items';
  container.append(items);

  for (const item of list) {
    const row = document.createElement('div');
    row.className = `session-item${item.id === chat.currentSessionId ? ' active' : ''}`;
    row.dataset.sessionId = item.id;

    const select = document.createElement('input');
    select.type = 'checkbox';
    select.className = 'session-select';
    select.checked = selectedSessionIds.has(item.id);
    select.setAttribute('aria-label', `Select chat ${item.title}`);
    select.addEventListener('change', () => {
      if (select.checked) selectedSessionIds.add(item.id);
      else selectedSessionIds.delete(item.id);
      updateSelection(true);
    });
    checkboxes.set(item.id, select);

    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'session-open';
    open.setAttribute('aria-label', `Open chat ${item.title}`);

    const title = document.createElement('span');
    title.className = 't';
    title.textContent = item.title;
    const text = document.createElement('span');
    text.className = 'session-open-text';
    text.append(title);
    if (item.snippet) {
      const snippet = document.createElement('span');
      snippet.className = 'session-match muted';
      snippet.dir = 'auto';
      snippet.textContent = item.snippet;
      text.append(snippet);
      open.setAttribute('aria-description', item.snippet);
    }

    const when = document.createElement('span');
    when.className = 'muted';
    when.textContent = new Date(item.updatedAt).toLocaleDateString();

    const del = document.createElement('button');
    del.className = 'icon-btn';
    del.textContent = '\u{1F5D1}';
    del.setAttribute('aria-label', `Delete chat ${item.title}`);
    del.addEventListener('click', async (e) => {
      e.stopPropagation();
      await window.nabsun.sessions.remove(item.id);
      await renderSessions();
    });

    open.append(text, when);
    open.addEventListener('click', async () => {
      await chat.open(item.id);
      showView('chat');
    });
    const actions = document.createElement('details');
    actions.className = 'session-actions';
    const more = document.createElement('summary');
    more.textContent = 'Chat options';
    const form = document.createElement('form');
    const name = document.createElement('input');
    name.type = 'text';
    name.required = true;
    name.maxLength = 120;
    name.value = item.title;
    name.className = 'session-rename-input';
    name.setAttribute('aria-label', 'Chat name');
    const rename = document.createElement('button');
    rename.type = 'submit';
    rename.className = 'ghost';
    rename.textContent = 'Rename';
    const saveTranscript = document.createElement('button');
    saveTranscript.type = 'button';
    saveTranscript.className = 'ghost';
    saveTranscript.textContent = 'Export transcript';
    const status = document.createElement('p');
    status.className = 'hint';
    status.setAttribute('role', 'status');
    form.addEventListener('submit', async event => {
      event.preventDefault();
      rename.disabled = true;
      try {
        await window.nabsun.sessions.rename(item.id, name.value);
        await renderSessions(true);
      } catch {
        status.textContent = 'Could not rename the chat. Enter a name and try again.';
      } finally {
        rename.disabled = false;
      }
    });
    saveTranscript.addEventListener('click', async () => {
      saveTranscript.disabled = true;
      status.textContent = '';
      try {
        if (await window.nabsun.sessions.export(item.id)) status.textContent = 'Transcript saved.';
      } catch {
        status.textContent = 'Could not save the transcript. Try again.';
      } finally {
        saveTranscript.disabled = false;
      }
    });
    form.append(name, rename, saveTranscript, status);
    actions.append(more, form);
    row.append(select, open, del, actions);
    items.append(row);
  }
  updateSelection();
}

/* ------------------------------------------------------------------ boot -- */

const chat = new ChatView(() => void renderSessions(), assistantWindow, () => {
  if (assistantWindow) window.nabsun.ready();
});
const bookmarksView = new BookmarksView(() => showView('bookmarks'));
const savedWorkspacesView = new SavedWorkspacesView($('#saved-workspaces-body'), text => {
  if ($<HTMLTextAreaElement>('#prompt').value.trim()) return false;
  showView('chat');
  chat.ask(text);
  return true;
}, () => chat.currentSessionId);
const scheduledTasksView = new ScheduledTasksView($('#scheduled-tasks-body'), async id => {
  if ($<HTMLTextAreaElement>('#prompt').value.trim()) return false;
  await chat.open(id);
  if (chat.currentSessionId !== id) return false;
  showView('chat');
  return true;
}, $<HTMLButtonElement>('#scheduled-task-bell'));
const passwordsView = new PasswordsView();
const extensionsView = new ExtensionsView();
const workflowsView = assistantWindow ? null : new WorkflowsView($('#workflows-body'));
const activityView = assistantWindow ? null : new ActivityView($('#activity-body'));
let setupAccount: ProviderId | undefined;
async function openPracticeTask() {
  await chat.start();
  await window.nabsun.tabs.create('nabsun://practice');
  window.nabsun.window.prefillAssistant(t(
    'Fill out the practice return form using the sample order details on this page. Stop before submitting.',
  ));
}

let shellLanguage: Settings['interfaceLanguage'] | undefined;
function applyShellLanguage(language: Settings['interfaceLanguage']) {
  applyInterfaceLanguage(language);
  if (shellLanguage === language) return;
  shellLanguage = language;
  $('#tabs').setAttribute('aria-label', t('Open tabs'));
  $('#bookmarks-bar').setAttribute('aria-label', t('Bookmarks bar'));
  bookmarksView.renderBar();
  paintUpdates();
  if (!state) return;
  renderWindowLabels(state);
  renderTabs(state);
  renderToolbar(state);
  updateDownloadIndicator(latestDownloads);
  if (!assistantWindow) renderRibbon(state);
}

const settingsView = new SettingsView((next) => {
  settings = next;
  applyShellLanguage(next.interfaceLanguage);
  applyTheme(next.theme);
}, (provider, connected) => {
  if (setupAccount !== provider) return;
  if (!connected) {
    window.nabsun.window.openWorkspace('settings', 'assistant-choice');
    return;
  }
  setupAccount = undefined;
  void openPracticeTask().catch(() => window.nabsun.window.openWorkspace('settings', 'assistant-choice'));
}, openPracticeTask);
let settingsRender: Promise<void> = Promise.resolve();
let openOnboardingGuide = false;
const onboarding = new OnboardingView($('#onboarding-body'), (next, destination, prompt, account) => {
  settings = next;
  closeWorkspace();
  if (destination === 'resume') return;
  if (destination === 'company-ai') {
    window.nabsun.window.openWorkspace('settings', 'company-ai');
    return;
  }
  if (destination === 'settings') {
    window.nabsun.window.openWorkspace('settings', 'assistant-choice');
    if (account) {
      setupAccount = account;
      settingsView.startAssistantSignIn(account);
    }
    return;
  }
  if (destination === 'browse') {
    window.nabsun.window.toggleSidebar(false);
    return;
  }
  showView(destination);
  if (prompt) window.nabsun.window.prefillAssistant(prompt);
});

function wireExtensions() {
  // The action bar mirrors whatever is loaded, including changes made while
  // the Browser extensions panel is closed.
  window.nabsun.extensions.onChanged(renderExtensionActions);
  void window.nabsun.extensions.list().then(renderExtensionActions);
}

function wireSidebarButtons() {
  $('#workflows-btn').addEventListener('click', () => {
    if (chat.currentSessionId) void window.nabsun.workflows.open(chat.currentSessionId).catch(()=>{ $('#attachment-status').textContent='Could not open Data & workflows. Finish the current row or try again.'; });
  });
  const menu = $<HTMLDetailsElement>('#assistant-menu');
  menu.addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest('button');
    if (button) menu.open = false;
  });
  document.addEventListener('pointerdown', event => {
    if (!menu.contains(event.target as Node)) menu.open = false;
  });
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); menu.open = false;
      menu.querySelector<HTMLElement>('summary')!.focus();
    }
  });
  $('#assistant-detach').addEventListener('click', () => window.nabsun.window.detachAssistant(!state?.assistantDetached));
  $('#assistant-hide').addEventListener('click', () => window.nabsun.window.toggleSidebar(false));
  $('#assistants-btn').addEventListener('click', () => window.nabsun.window.openWorkspace('settings', 'assistant-choice'));
  $('#assistant-extensions').addEventListener('click', () => showView('extensions'));
  window.addEventListener('nabsun:welcome', event => {
    openOnboardingGuide = Boolean((event as CustomEvent<{ guide?: boolean }>).detail?.guide);
    showView('onboarding');
  });
  $('#new-chat').addEventListener('click', async () => {
    await chat.start();
    showView('chat');
  });
  $('#scheduled-task-bell').addEventListener('click', () => showView('scheduled-tasks'));
  $('#history-btn').addEventListener('click', () => showView('history'));
  $('#extensions-btn').addEventListener('click', () => showView('extensions'));
  $('#bookmarks-btn').addEventListener('click', () => showView('bookmarks'));
  $('#saved-workspaces-btn').addEventListener('click', () => showView('saved-workspaces'));
  $('#assistant-saved-workspaces').addEventListener('click', () => showView('saved-workspaces'));
  $('#scheduled-tasks-btn').addEventListener('click', () => showView('scheduled-tasks'));
  $('#saved-prompts-btn').addEventListener('click', () => showView('saved-prompts'));
  const promptForm = $<HTMLFormElement>('#saved-prompt-form');
  promptForm.addEventListener('submit', async event => {
    event.preventDefault();
    const form = new FormData(promptForm);
    const button = promptForm.querySelector<HTMLButtonElement>('[type=submit]')!;
    button.disabled = true;
    try {
      await window.nabsun.savedPrompts.save(String(form.get('name') ?? ''), String(form.get('text') ?? ''));
      promptForm.reset();
      $('#saved-prompt-status').textContent = t('Prompt saved.');
      await renderSavedPrompts();
    } catch {
      $('#saved-prompt-status').textContent = t('Could not save the prompt. Check its name and text and try again.');
    } finally {
      button.disabled = false;
    }
  });
  $('#workspace-schedules-btn').addEventListener('click', () => showView('scheduled-tasks'));
  $('#passwords-btn').addEventListener('click', () => showView('passwords'));
  $('#browser-settings-btn').addEventListener('click', () => showView('settings'));
  $('#workspace-close').addEventListener('click', closeWorkspace);
  $('#settings-btn').addEventListener('click', () => showView('settings'));
  for (const btn of document.querySelectorAll('.back-to-chat')) {
    btn.addEventListener('click', () => showView('chat'));
  }
}

function wireShortcuts() {
  window.addEventListener('keydown', (e) => {
    if (isImeKey(e)) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (e.key === 'F12' || (e.key.toLowerCase() === 'i' && (window.nabsun.platform === 'darwin' ? e.metaKey && e.altKey : e.ctrlKey && e.shiftKey))) {
      e.preventDefault();
      window.nabsun.window.pageDevTools('toggle');
    } else if (ctrl && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      openFind();
    } else if (e.key === 'Escape' && !assistantWindow && !$('#workspace').hidden) {
      closeWorkspace();
    } else if (e.key === 'Escape' && !findbar.hidden) {
      closeFind();
    }
  });
}

if (!assistantWindow) startRibbon(openFind);

function renderWindowLabels(next: WindowState) {
  const maximize = $('#win-max');
  maximize.title = t(next.maximized ? 'Restore down' : 'Maximize');
  maximize.setAttribute('aria-label', maximize.title);
  $('#assistant-detach').textContent = t(next.assistantDetached ? 'Attach assistant' : 'Detach assistant');
  $('#assistant-detach').title = t(next.assistantDetached ? 'Attach assistant to browser' : 'Detach assistant into a separate window');
  $('#sidebar-toggle').title = t(next.sidebarOpen ? 'Hide assistant (Ctrl+Shift+A)' : 'Show assistant (Ctrl+Shift+A)');
}

window.nabsun.onWindowState((next) => {
  renderWindowLabels(next);
  if (!assistantWindow) renderRibbon(next);
  document.documentElement.classList.toggle('window-maximized', !!next.maximized);
  state = next;
  document.documentElement.classList.toggle('assistant-attached', !next.assistantDetached && next.sidebarOpen);
  $('#sidebar-resizer').style.right = `${next.sidebarWidth}px`;
  window.__activeTabId = next.activeTabId;
  document.body.classList.toggle('sidebar-closed', !assistantWindow && (next.assistantDetached || !next.sidebarOpen));
  document.body.classList.toggle('no-bookmarks-bar', !next.bookmarksBarVisible);
  if (!assistantWindow) $('#sidebar').style.width = `${next.sidebarWidth}px`;
  $('#sidebar-toggle').classList.toggle('on', next.sidebarOpen);
  $('#sidebar-toggle').setAttribute('aria-pressed', String(next.sidebarOpen));
  if (next.findOpen && findbar.hidden) openFind(false);
  if (!next.findOpen && !findbar.hidden) closeFind(false);
  renderTabs(next);
  renderToolbar(next);
});

window.nabsun.onSettingsChanged((next) => {
  settings = next;
  chat.setAgreementRequired(needsUsageAgreement(next));
  applyShellLanguage(next.interfaceLanguage);
  applyTheme(next.theme);
  applyVerbose(next.verbose);
  $('#workspace-close').hidden = false;
  if (assistantWindow) void chat.refreshSessionGrants();
});

/**
 * Puts the chosen theme on <html>, which is what the stylesheet keys off.
 *
 * "system" deliberately removes the attribute rather than setting it: the
 * palette's `prefers-color-scheme` rule only applies when neither explicit
 * value is present, so leaving a stale attribute would pin the theme.
 *
 * The setting existed from the start and nothing read it, so the browser was
 * dark whatever it said.
 */
function applyTheme(theme: Settings['theme']): void {
  const root = document.documentElement;
  root.dataset.appearance = settings?.appearance ?? 'classic';
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
  else delete root.dataset.theme;
}

/**
 * Verbosity is a class on the root, not a branch in the renderer.
 *
 * The reasoning and tool cards are still built and still in the DOM, so
 * turning this on reveals what has already happened rather than only applying
 * to the next turn - including a session restored from history.
 */
function applyVerbose(verbose: boolean): void {
  document.documentElement.classList.toggle('verbose', verbose);
  document.documentElement.classList.toggle('show-approval-messages', settings?.showApprovalMessages === true);
  const button = document.querySelector<HTMLButtonElement>('#approval-mode-button');
  if (button && settings) {
    const { chip } = APPROVAL_MODES[approvalMode(settings)];
    button.textContent = chip;
    translateUI(button);
    button.setAttribute('aria-label', `${t('Action approvals')}. ${t(chip)}. ${t('Open settings')}.`);
  }
}


window.nabsun.onCommand((command, arg) => {
  switch (command) {
    case 'focus-new-tab-address':
      if (assistantWindow || typeof arg !== 'string') break;
      if (newTabAddress.dataset.tabId !== arg) newTabAddress.value = '';
      newTabAddress.dataset.tabId = arg;
      addressTabId = arg;
      omnibox.hidden = true;
      newTabAddress.hidden = false;
      newTabAddress.focus();
      break;
    case 'workspace':
      if (assistantWindow) break;
      $('#workspace').hidden = arg === null;
      document.documentElement.classList.toggle('workspace-open', arg !== null);
      for (const name of ['settings', 'onboarding', 'workflows', 'activity']) {
        $(`#view-${name}`).classList.toggle('active', name === arg);
      }
      if (arg === 'settings') settingsRender = settingsView.render(false);
      if (arg === 'onboarding') {
        onboarding.render(settings ?? undefined);
        if (openOnboardingGuide) onboarding.openGuide();
        openOnboardingGuide = false;
      }
      if (arg === 'workflows') void workflowsView?.render();
      if (arg === 'activity') void activityView?.render();
      $('#workspace-close').hidden = false;
      if (arg !== null && !$('#workspace-close').hidden) $('#workspace-close').focus();
      break;
    case 'continue-workspace-chat':
      if (typeof arg === 'string' && !$<HTMLTextAreaElement>('#prompt').value.trim()) {
        void chat.open(arg).then(() => showView('chat'));
      }
      break;
    case 'prefill-prompt':
      showView('chat');
      chat.ask(String(arg ?? ''));
      break;
    case 'show-view':
      showView(arg as ViewName);
      break;
    case 'ask-ai':
      showView('chat');
      chat.ask(String(arg ?? ''), true);
      break;
    case 'open-settings':
      showView('settings');
      break;
    case 'open-bookmarks':
      showView('bookmarks');
      break;
    case 'open-passwords':
      showView('passwords');
      break;
    case 'focus-find':
      openFind();
      break;
    case 'ask-selection':
      showView('chat');
      chat.ask(String(arg ?? ''));
      break;
    case 'open-downloads':
      acknowledgeDownloads();
      showView('downloads');
      void window.nabsun.downloads.list().then(renderDownloads);
      break;
    case 'open-clear-data':
      // Ctrl+Shift+Delete. The controls live in Settings, so go there and put
      // them on screen rather than dropping the user at the top of the page.
      showView('settings');
      void revealSettingsWhenReady('browsing', 'clear-data-block');
      break;
    case 'reveal-clear-data':
      void revealSettingsWhenReady('browsing', 'clear-data-block');
      break;
    case 'reveal-settings':
      if (arg === 'approvals') {
        void revealSettingsWhenReady('assistant', 'approval-mode-settings', '[aria-pressed="true"]');
      } else if (arg === 'assistant-choice') {
        void revealSettingsWhenReady('model', 'assistant-choice-settings');
      } else if (arg === 'company-ai') {
        void revealSettingsWhenReady('model', 'company-ai-settings');
      } else if (arg === 'about') {
        void revealSettingsWhenReady('about', 'settings-about');
      } else if (arg === 'feedback') {
        void revealSettingsWhenReady('feedback', 'settings-feedback');
      } else if (arg === 'updates') {
        void revealSettingsWhenReady('updates', 'app-update-controls');
      }
      break;
  }
});

/**
 * Scrolls to an element that a view is still rendering.
 *
 * Settings renders asynchronously, so the target does not exist on the tick the
 * command arrives; a single rAF would miss it about half the time.
 */
async function revealSettingsWhenReady(category: string, id: string, focusSelector?: string, timeoutMs = 2000): Promise<void> {
  // A previously rendered Settings tree can still be in the DOM while the
  // fresh settings read is in flight. Wait for that repaint so the element we
  // focus is not immediately replaced by the new tree.
  await settingsRender;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const target = document.getElementById(id);
    if (target) {
      $('#settings-body').dispatchEvent(new CustomEvent('settings:reveal', { detail: category }));
      target.scrollIntoView({ block: category === 'model' ? 'start' : 'center', behavior: 'smooth' });
      if (focusSelector) target.querySelector<HTMLElement>(focusSelector)?.focus({ preventScroll: true });
      else target.focus({ preventScroll: true });
      return;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function boot() {
  wireToolbar();
  startUpdateChecks();
  wireFind();
  wireSidebarResize();
  wireSidebarButtons();
  wireShortcuts();
  wireDownloads();
  wireExtensions();

  $('#approval-mode-button').addEventListener('click', () => window.nabsun.window.openWorkspace('settings', 'approvals'));

  const finishStartup = async () => {
    settings = await window.nabsun.settings.get();
    chat.setAgreementRequired(needsUsageAgreement(settings));
    applyShellLanguage(settings.interfaceLanguage);
    applyTheme(settings.theme);
    applyVerbose(settings.verbose);
    if (assistantWindow) {
      if ($('#view-chat').classList.contains('assistant-starting')) {
        if (chat.currentSessionId) await chat.open(chat.currentSessionId);
        if ($('#view-chat').classList.contains('assistant-starting')) await chat.start();
      }
    } else window.nabsun.ready();
    if (!assistantWindow && needsSetupPrompt(settings)) showView('onboarding');
    // Optional browser data must not delay or prevent the first-use activities.
    try {
      await refreshBookmarks();
      await bookmarksView.refresh();
    } catch (error) { console.warn('Bookmarks could not be loaded.', error); }
  };

  if (assistantWindow) {
    const status = $('#assistant-startup-status');
    const retry = $<HTMLButtonElement>('#assistant-startup-retry');
    const startup = status.closest('.assistant-startup');
    const openAssistant = async () => {
      retry.hidden = true;
      startup?.classList.remove('is-failed');
      status.textContent = t('Opening the assistant…');
      try {
        await finishStartup();
      } catch (error) {
        console.warn('Could not open the assistant.', error);
        startup?.classList.add('is-failed');
        status.textContent = t('Could not open the assistant.');
        retry.hidden = false;
      }
    };
    retry.addEventListener('click', () => void openAssistant());
    await openAssistant();
  } else {
    await finishStartup();
  }
}

void boot();




