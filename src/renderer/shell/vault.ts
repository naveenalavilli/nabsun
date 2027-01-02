import { formatCount, t } from './i18n';
import { passwordImportSummary } from './passwordImportSummary';
import type { Bookmark, PasswordPrompt, SavedLogin } from '../../shared/types';
import type { UiNotice } from '../../shared/ipc';

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;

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

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/* ------------------------------------------------------------ bookmarks -- */

/**
 * The bookmarks bar and the bookmarks manager. Both render from one list, so a
 * change in either shows up in the other without a reload.
 */
export class BookmarksView {
  private bar = $('#bookmarks-bar');
  private body = $('#bookmarks-body');
  private items: Bookmark[] = [];
  private importPending = false;
  private importMessage = '';
  /** Opens the manager view. Supplied by the shell, which owns view switching. */
  private openManager: () => void = () => {};

  constructor(openManager?: () => void) {
    if (openManager) this.openManager = openManager;
    window.nabsun.data.onBookmarksChanged((items) => {
      this.items = items;
      this.renderBar();
      if (this.body.offsetParent !== null) this.renderManager();
    });

    $('#bm-bar-toggle').addEventListener('click', () => window.nabsun.data.toggleBookmarksBar());
  }

  async refresh(): Promise<void> {
    this.items = await window.nabsun.data.bookmarks();
    this.renderBar();
  }

  async render(): Promise<void> {
    await this.refresh();
    this.renderManager();
  }

  /** The strip under the toolbar. Only bookmarks flagged for the bar appear. */
  renderBar() {
    this.bar.textContent = '';
    const onBar = this.items.filter((b) => b.onBar !== false);

    // The only visible way into the manager. The window is frameless, so the
    // menu holding "Bookmarks" is never drawn, and the ☆ in the toolbar saves
    // rather than opens. Rendered before the bookmarks so it is there even
    // when nothing is bookmarked yet — which is exactly when someone goes
    // looking for where bookmarks live.
    const manage = el('button', {
      className: 'bm-manage',
      title: t('Manage bookmarks') + ' (Ctrl+Shift+O)',
      textContent: '★ ' + t('All bookmarks'),
    });
    manage.addEventListener('click', () => this.openManager());
    this.bar.append(manage);

    for (const bm of onBar) {
      const btn = el('button', { className: 'bm-item', title: `${bm.title}\n${bm.url}` });
      btn.append(
        el('span', { className: 'bm-favicon', textContent: hostOf(bm.url).charAt(0).toUpperCase() }),
        el('span', { className: 'bm-label', textContent: bm.title }),
      );
      btn.addEventListener('click', () => {
        const id = window.__activeTabId;
        if (id) window.nabsun.tabs.navigate(id, bm.url);
        else void window.nabsun.tabs.create(bm.url);
      });
      // Middle-click opens in a background tab, as everywhere else.
      btn.addEventListener('auxclick', (e) => {
        if (e.button === 1) void window.nabsun.tabs.create(bm.url, { background: true });
      });
      this.bar.append(btn);
    }
  }

  private renderManager() {
    this.body.textContent = '';
    const importButton = el('button', { className: 'ghost', textContent: t('Import bookmarks'), disabled: this.importPending });
    const status = el('p', { className: 'hint', role: 'status', textContent: this.importMessage });
    importButton.addEventListener('click', async () => {
      this.importPending = true;
      importButton.disabled = true;
      this.importMessage = '';
      status.textContent = '';
      try {
        const count = await window.nabsun.data.importBookmarks();
        if (count !== null) this.importMessage = count ? t('Bookmarks imported: {count}').replace('{count}', formatCount(count)) : t('No new bookmarks found.');
      } catch {
        this.importMessage = t('Could not import bookmarks. Choose a browser HTML export up to 10 MB.');
      } finally {
        this.importPending = false;
        this.renderManager();
      }
    });
    const exportButton = el('button', { className: 'ghost', textContent: t('Export bookmarks'), disabled: !this.items.length });
    exportButton.addEventListener('click', async () => {
      exportButton.disabled = true;
      this.importMessage = '';
      status.textContent = '';
      try {
        if (await window.nabsun.data.exportBookmarks()) this.importMessage = t('Bookmarks exported.');
      } catch {
        this.importMessage = t('Could not export bookmarks. Try again.');
      } finally {
        this.renderManager();
      }
    });
    this.body.append(el('div', { className: 'download-folder-actions' }, [importButton, exportButton]), status);
    if (!this.items.length) {
      this.body.append(
        el('div', { className: 'muted', textContent: t('No bookmarks yet.') }),
      );
      return;
    }

    // Grouped by folder, so folders are visible without a tree widget.
    const folders = new Map<string, Bookmark[]>();
    for (const bm of this.items) {
      const key = bm.folder || 'Bookmarks';
      if (!folders.has(key)) folders.set(key, []);
      folders.get(key)!.push(bm);
    }

    for (const [folder, list] of [...folders].sort((a, b) => a[0].localeCompare(b[0]))) {
      this.body.append(el('div', { className: 'bm-folder', textContent: folder }));
      for (const bm of list) this.body.append(this.row(bm));
    }
  }

  private row(bm: Bookmark): HTMLElement {
    const row = el('div', { className: 'bm-row' });
    const text = el('div', { className: 't' }, [
      el('div', { className: 't-title', textContent: bm.title }),
      el('div', { className: 't-url', textContent: bm.url }),
    ]);

    const acts = el('div', { className: 'acts' });

    const open = el('button', { textContent: t('Open') });
    open.addEventListener('click', () => void window.nabsun.tabs.create(bm.url));

    const rename = el('button', { textContent: t('Rename') });
    rename.addEventListener('click', async () => {
      const title = prompt(t('Bookmark name'), bm.title);
      if (title === null) return;
      this.items = await window.nabsun.data.updateBookmark(bm.id, { title });
      this.renderManager();
      this.renderBar();
    });

    const move = el('button', { textContent: t('Folder') });
    move.addEventListener('click', async () => {
      const folder = prompt(t('Folder name'), bm.folder || 'Bookmarks');
      if (folder === null) return;
      this.items = await window.nabsun.data.updateBookmark(bm.id, { folder: folder || 'Bookmarks' });
      this.renderManager();
    });

    const onBar = el('button', { textContent: bm.onBar === false ? t('Add to bar') : t('Hide from bar') });
    onBar.addEventListener('click', async () => {
      this.items = await window.nabsun.data.updateBookmark(bm.id, { onBar: bm.onBar === false });
      this.renderManager();
      this.renderBar();
    });

    const remove = el('button', { textContent: t('Delete') });
    remove.addEventListener('click', async () => {
      await window.nabsun.data.removeBookmark(bm.id);
      await this.render();
    });

    acts.append(open, rename, move, onBar, remove);
    row.append(text, acts);
    return row;
  }
}

/* ------------------------------------------------------------ passwords -- */

/**
 * Saved passwords: the "save this?" bar under the toolbar, and the manager.
 *
 * A password is only ever sent to this renderer when the user explicitly asks
 * to see one — the list itself carries metadata only.
 */
export class PasswordsView {
  private body = $('#passwords-body');
  private bar = $('#password-bar');
  private items: SavedLogin[] = [];
  /**
   * True while the bar is showing an error rather than a prompt.
   *
   * The two share one bar, and the events arrive in the order notice → clear
   * prompt, so without this the clear silently erased the error.
   */
  private noticeShowing = false;

  constructor() {
    window.nabsun.passwords.onPrompt((prompt) => this.showPrompt(prompt));

    $('#pw-save').addEventListener('click', () => {
      window.nabsun.passwords.confirmSave();
      this.hidePrompt();
      void this.refresh();
    });
    $('#pw-never').addEventListener('click', () => {
      window.nabsun.passwords.dismissPrompt();
      this.hidePrompt();
    });

    // A save that refused to write must be visible. Nothing consumed this
    // channel before, so the browser reported the refusal to no one and the
    // user was left believing their password had been stored.
    window.nabsun.onNotice((notice) => this.showNotice(notice));
  }

  /** Reuses the password bar to state an outcome, with nothing to answer. */
  private showNotice(notice: UiNotice) {
    $('#pw-message').textContent = notice.message;
    $('#pw-save').hidden = true;
    $('#pw-never').textContent = t('Dismiss');
    this.bar.dataset.kind = notice.kind;
    this.bar.hidden = false;
    // An error stays until the user dismisses it. The main process sends the
    // notice and then clears the prompt, and that second event used to hide the
    // bar the notice had just been written into — so a password that failed to
    // save reported nothing at all.
    this.noticeShowing = notice.kind === 'error';
  }

  private showPrompt(prompt: PasswordPrompt | null) {
    if (!prompt) {
      // Dismissing the prompt is not dismissing an error about it.
      if (!this.noticeShowing) this.hidePrompt();
      return;
    }
    this.noticeShowing = false;
    // Restore the prompt's own controls, in case a notice borrowed the bar.
    $('#pw-save').hidden = false;
    $('#pw-never').textContent = t('Not now');
    delete this.bar.dataset.kind;

    const site = hostOf(prompt.origin);
    const account = prompt.username
      ? t('{user} on {site}').replace(/\{(user|site)\}/g, (_, key) => key === 'user' ? prompt.username : site)
      : site;
    $('#pw-message').textContent = t(prompt.isUpdate
      ? 'Update the saved password for {account}?'
      : 'Save the password for {account}?').replace('{account}', () => account);
    this.bar.hidden = false;
  }

  private hidePrompt() {
    this.bar.hidden = true;
    // Whatever the bar was showing is gone, including an error.
    this.noticeShowing = false;
  }

  async refresh(): Promise<void> {
    this.items = await window.nabsun.passwords.list();
  }

  clear(): void {
    this.body.replaceChildren();
  }

  async render(message = ''): Promise<void> {
    await this.refresh();
    this.body.textContent = '';

    const note = el('div', {
      className: 'hint',
      textContent:
        t('Encrypted with your operating system keychain. Autofill only ever matches the exact origin a password was saved for.'),
    });
    const status = el('p', { className: 'hint', role: 'status', textContent: message });
    const add = el('button', { type: 'button', className: 'primary', textContent: t('Add password') });
    const importCsv = el('button', { type: 'button', className: 'ghost', textContent: t('Import CSV') });
    const exportCsv = el('button', { type: 'button', className: 'ghost', textContent: t('Export CSV'), disabled: !this.items.length });
    add.addEventListener('click', () => this.editLogin());
    importCsv.addEventListener('click', async () => {
      importCsv.disabled = true;
      try {
        const result = await window.nabsun.passwords.importCsv();
        if (result) {
          const { lines, note } = passwordImportSummary(result);
          await this.render([...lines, note].join(' · '));
        }
      } catch {
        status.textContent = t('Could not import passwords. Check secure storage and choose a browser CSV up to 5 MB.');
      } finally {
        importCsv.disabled = false;
      }
    });
    exportCsv.addEventListener('click', async () => {
      exportCsv.disabled = true;
      try {
        if (await window.nabsun.passwords.exportCsv()) status.textContent = t('Password CSV exported.');
      } catch {
        status.textContent = t('Could not export passwords. Try a new file name and folder.');
      } finally {
        exportCsv.disabled = false;
      }
    });
    this.body.append(note, el('div', { className: 'download-folder-actions' }, [add, importCsv, exportCsv]), status);

    if (!this.items.length) {
      this.body.append(
        el('div', { className: 'muted', textContent: t('No saved passwords yet.') }),
      );
      return;
    }

    for (const login of this.items) this.body.append(this.row(login));

    const clear = el('button', { className: 'ghost', textContent: t('Delete all saved passwords') });
    let armed = false;
    clear.addEventListener('click', async () => {
      if (!armed) {
        armed = true;
        clear.textContent = t('Click again to confirm');
        clear.className = 'danger';
        setTimeout(() => {
          armed = false;
          clear.textContent = t('Delete all saved passwords');
          clear.className = 'ghost';
        }, 4000);
        return;
      }
      await window.nabsun.data.clear({
        history: false,
        bookmarks: false,
        passwords: true,
        cookies: false,
        cache: false,
      });
      await this.render();
    });
    const footer = el('div', { className: 'inline' }, [clear]);
    footer.style.marginTop = '14px';
    this.body.append(footer);
  }

  private editLogin(login?: SavedLogin) {
    this.body.querySelector('.password-editor')?.remove();
    const editor = el('form', { className: 'password-editor' });
    const origin = el('input', { type: 'url', required: true, maxLength: 2048, value: login?.origin ?? '', placeholder: 'https://example.com' });
    const username = el('input', { type: 'text', maxLength: 1024, value: login?.username ?? '', autocomplete: 'off' });
    const password = el('input', { type: 'password', required: !login, maxLength: 4096, autocomplete: 'new-password' });
    const save = el('button', { type: 'submit', className: 'primary', textContent: t('Save password') });
    const cancel = el('button', { type: 'button', className: 'ghost', textContent: t('Cancel') });
    const generate = el('button', { type: 'button', className: 'ghost', textContent: t('Generate password') });
    const status = el('p', { className: 'hint', role: 'status' });
    generate.addEventListener('click', async () => {
      try {
        password.value = await window.nabsun.passwords.generate();
        status.textContent = t('Password generated. Save it or replace it with your own.');
      } catch {
        status.textContent = t('Could not generate a password. Try again.');
      }
    });
    cancel.addEventListener('click', () => { password.value = ''; editor.remove(); });
    editor.addEventListener('submit', async event => {
      event.preventDefault();
      save.disabled = true;
      try {
        await window.nabsun.passwords.edit({ origin: origin.value.trim(), username: username.value, password: password.value }, login?.id);
        password.value = '';
        await this.render(t('Password saved.'));
      } catch {
        status.textContent = t('Could not save the password. Check the address and whether this login already exists.');
      } finally {
        save.disabled = false;
      }
    });
    editor.append(
      el('label', {}, [t('Website address'), origin]),
      el('label', {}, [t('Username'), username]),
      el('label', {}, [login ? t('New password (leave blank to keep the current one)') : t('Password'), password]),
      el('div', { className: 'download-folder-actions' }, [generate, save, cancel]), status,
    );
    this.body.prepend(editor);
    origin.focus();
    editor.scrollIntoView({ block: 'nearest' });
  }

  private row(login: SavedLogin): HTMLElement {
    const row = el('div', { className: 'pw-row' });
    const secret = el('span', { className: 'pw-secret', textContent: '••••••••' });

    const text = el('div', { className: 't' }, [
      el('div', { className: 't-title', textContent: hostOf(login.origin) }),
      el('div', { className: 't-sub', textContent: login.username || t('(no username)') }),
    ]);

    const acts = el('div', { className: 'acts' });

    let shown = false;
    const show = el('button', { textContent: t('Show') });
    show.addEventListener('click', async () => {
      if (shown) {
        secret.textContent = '••••••••';
        show.textContent = t('Show');
        shown = false;
        return;
      }
      const value = await window.nabsun.passwords.reveal(login.id);
      secret.textContent = value ?? t('(could not decrypt)');
      show.textContent = t('Hide');
      shown = true;
    });

    const copy = el('button', { textContent: t('Copy') });
    copy.addEventListener('click', async () => {
      const value = await window.nabsun.passwords.reveal(login.id);
      if (value) await navigator.clipboard.writeText(value);
      copy.textContent = t('Copied');
      setTimeout(() => (copy.textContent = t('Copy')), 1500);
    });

    const remove = el('button', { textContent: t('Delete') });
    remove.addEventListener('click', async () => {
      this.items = await window.nabsun.passwords.remove(login.id);
      await this.render();
    });

    const edit = el('button', { textContent: t('Edit') });
    edit.addEventListener('click', () => this.editLogin(login));
    const check = el('button', { textContent: t('Check breach') });
    const checkStatus = el('span', { className: 'hint', role: 'status' });
    check.addEventListener('click', async () => {
      check.disabled = true;
      checkStatus.textContent = '';
      try {
        const exposed = await window.nabsun.passwords.checkBreach(login.id);
        if (exposed !== null) checkStatus.textContent = exposed
          ? t('Found in known breaches. Change this password wherever you used it.')
          : t('No match in the breach database.');
      } catch {
        checkStatus.textContent = t('Could not check this password. Try again.');
      } finally {
        check.disabled = false;
      }
    });
    acts.append(show, copy, edit, check, remove, checkStatus);
    row.append(text, secret, acts);
    return row;
  }
}

declare global {
  interface Window {
    /** Set by the shell so bar clicks can navigate the current tab. */
    __activeTabId: string | null;
  }
}
