import { csvWarning, passwordImportSummary } from './passwordImportSummary';
import { browserImportCategories, type BrowserImportProfile } from '../../shared/browserImport';
import { formatCount, t, translateUI } from './i18n';

const labels = { bookmarks: 'Bookmarks and favorites', history: 'Browsing history', tabs: 'Open tabs' };

export function openBrowserImport() {
  const existing = document.querySelector<HTMLDialogElement>('#browser-import');
  if (existing?.open) return;
  existing?.remove();
  const dialog = document.createElement('dialog');
  dialog.id = 'browser-import';
  dialog.dir = document.querySelector<HTMLElement>('#workspace')?.dir || 'auto';
  dialog.setAttribute('aria-labelledby', 'import-title');
  dialog.innerHTML = `
    <div class="import-header"><strong>Import from another browser</strong>
      <button class="ghost" id="import-close" aria-label="Close">×</button></div>
    <h2 id="import-title" tabindex="-1"></h2>
    <fieldset>
      <div id="import-home">
        <p id="import-intro"></p>
        <div id="import-sources" role="radiogroup" aria-label="Browser profile"></div>
        <div id="import-options" hidden>
          <div id="import-choices"></div>
          <p id="import-tabs-note" hidden>Quit the other browser before importing open tabs.</p>
          <button class="primary" id="import-start">Import selected items</button>
        </div>
        <button class="ghost import-route" id="import-passwords">Saved passwords</button>
        <details id="import-more">
          <summary>Other ways to import</summary>
          <button class="ghost import-route" id="import-html">Import bookmarks</button>
          <button class="ghost import-route" id="import-folder">Choose a profile folder…</button>
        </details>
      </div>
      <div id="import-guide" hidden>
        <ol><li id="import-first"></li><li id="import-second"></li></ol>
        <p id="import-warning" hidden></p>
        <button class="primary" id="import-passwords-csv">Choose CSV file…</button>
        <button class="primary" id="import-bookmarks-html">Choose HTML file…</button>
      </div>
      <div id="import-results" hidden>
        <div id="import-counts"></div>
        <p id="import-destination"></p>
        <button class="ghost import-route" id="import-next">Saved passwords</button>
        <button class="primary" id="import-done">Done</button>
      </div>
      <button class="ghost" id="import-back" hidden>Back</button>
    </fieldset>
    <p role="status" id="import-status"></p>`;
  translateUI(dialog);
  const get = (id: string) => dialog.querySelector<HTMLElement>('#import-' + id)!;
  const controls = dialog.querySelector('fieldset')!;
  const title = get('title');
  const status = get('status');
  const start = get('start') as HTMLButtonElement;
  const more = dialog.querySelector('details')!;
  let sources: BrowserImportProfile[] = [];
  let selected: BrowserImportProfile | undefined;
  let manual = false;
  let previous: 'home' | 'results' = 'home';

  function show(page: 'home' | 'guide' | 'results', heading: string) {
    for (const name of ['home', 'guide', 'results']) get(name).hidden = page !== name;
    get('back').hidden = page === 'home' && !manual;
    status.textContent = '';
    title.textContent = t(heading);
    dialog.scrollTop = 0;
    title.focus({ preventScroll: true });
  }

  const choices = browserImportCategories.map(category => {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = category !== 'tabs';
    input.value = category;
    const label = document.createElement('label');
    label.append(input, t(labels[category]));
    get('choices').append(label);
    input.onchange = update;
    return { input, category };
  });

  function update() {
    start.disabled = (!manual && !selected) || !choices.some(c => c.input.checked);
    start.textContent = t(manual ? 'Choose a profile folder…' : 'Import selected items');
    get('tabs-note').hidden = !choices.some(c => c.category === 'tabs' && c.input.checked);
  }

  function home() {
    show('home', manual || sources.length === 1 ? 'What would you like to bring over?' :
      sources.length ? 'Which browser do you use?' : 'Bring your bookmarks and passwords');
    get('intro').textContent = t(manual || sources.length ? 'Your original data stays in your other browser.' :
      'We couldn’t find a browser here. You can still bring your data over using a file.');
    get('sources').hidden = manual || !sources.length;
    get('options').hidden = !manual && !sources.length;
    get('passwords').hidden = more.hidden = manual;
    more.open = !sources.length;
    update();
  }

  let browserLines: string[] = [];

  function browserResults(lines: string[], bookmarks: number, tabs: number) {
    browserLines = [...lines];
    if (bookmarks) browserLines.push(t('Find your bookmarks in Imported bookmarks.'));
    if (tabs) browserLines.push(t('Find your tabs in Saved workspaces.'));
    results(browserLines, '', true);
  }

  function results(lines: string[], note: string, offerPasswords: boolean) {
    get('counts').replaceChildren(...lines.map(line => {
      const row = document.createElement('div');
      row.textContent = line;
      return row;
    }));
    get('destination').hidden = !note;
    get('destination').textContent = note;
    get('next').hidden = !offerPasswords;
    show('results', 'Import summary');
  }

  async function run(action: () => Promise<void>, error: string) {
    controls.disabled = true;
    const close = get('close') as HTMLButtonElement;
    close.disabled = true;
    status.textContent = t('Importing browser data…');
    try {
      await action();
    } catch {
      status.textContent = t(error);
    } finally {
      close.disabled = false;
      controls.disabled = false;
      if (status.textContent === t('Importing browser data…')) status.textContent = '';
    }
  }

  start.onclick = () => run(async () => {
    const categories = choices.filter(c => c.input.checked).map(c => c.category);
    const result = await window.nabsun.data.importBrowserProfile(manual ? null : selected!.id, categories);
    if (!result) return;
    const lines: string[] = [];
    const messages = { bookmarks: 'Bookmarks imported: {count}', history: 'History entries imported: {count}', tabs: 'Tabs saved to workspaces: {count}' };
    for (const key of categories) {
      if (!result[key] && (result.unavailable.includes(key) || result.failed.includes(key))) continue;
      lines.push(t(messages[key]).replace('{count}', formatCount(result[key])));
    }
    if (!result.bookmarks && !result.history && !result.tabs) lines.push(t('No new items were imported.'));
    const listCategories = (items: typeof result.unavailable) =>
      new Intl.ListFormat(document.documentElement.lang || 'en').format(items.map(item => t(labels[item])));
    if (result.unavailable.length) lines.push(t('Unavailable in this profile: {items}').replace('{items}', listCategories(result.unavailable)));
    if (result.failed.length) lines.push(t('Could not import {items}. Close the other browser and try again.').replace('{items}', listCategories(result.failed)));
    if (result.tabsLimited) lines.push(t('Some tabs exceeded the workspace limit.'));
    browserResults(lines, result.bookmarks, result.tabs);
  }, 'Could not read this profile. Choose a Chromium or Firefox profile folder and try again.');

  function guide(passwords: boolean) {
    previous = get('results').hidden ? 'home' : 'results';
    show('guide', passwords ? 'Saved passwords' : 'Bookmarks and favorites');
    get('first').textContent = t(passwords ? 'In your other browser, open the password manager and choose Export passwords.' :
      'In your other browser, open Bookmarks or Favorites and choose Export bookmarks.');
    get('second').textContent = t('Save the file, then choose it below.');
    get('warning').hidden = !passwords;
    get('warning').textContent = t(csvWarning);
    get('passwords-csv').hidden = !passwords;
    get('bookmarks-html').hidden = passwords;
  }

  get('passwords').onclick = get('next').onclick = () => guide(true);
  get('html').onclick = () => guide(false);
  get('folder').onclick = () => { manual = true; home(); };
  get('passwords-csv').onclick = () => run(async () => {
    const result = await window.nabsun.passwords.importCsv();
    if (!result) return;
    const { lines, note } = passwordImportSummary(result);
    results(previous === 'results' ? [...browserLines, ...lines] : lines, note, false);
  }, 'Could not import passwords. Check secure storage and choose a browser CSV up to 5 MB.');
  get('bookmarks-html').onclick = () => run(async () => {
    const count = await window.nabsun.data.importBookmarks();
    if (count !== null) browserResults([count ? t('Bookmarks imported: {count}').replace('{count}', formatCount(count))
      : t('No new items were imported.')], count, 0);
  }, 'Could not import bookmarks. Choose a browser HTML export up to 10 MB.');
  get('back').onclick = () => {
    if (!get('guide').hidden && previous === 'results') show('results', 'Import summary');
    else { manual = false; home(); }
  };
  get('done').onclick = get('close').onclick = () => {
    dialog.close();
    dialog.remove();
  };
  dialog.oncancel = event => { if (controls.disabled) event.preventDefault(); };
  dialog.onkeydown = event => { if (event.key === 'Escape') event.stopPropagation(); };
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  show('home', 'Looking for browser profiles…');
  controls.hidden = true;
  dialog.showModal();
  void window.nabsun.data.browserImportProfiles().then(found => {
    if (!dialog.open) return;
    sources = found;
    if (found.length === 1) selected = found[0];
    for (const profile of found) {
      const card = document.createElement('label');
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'import-source';
      radio.checked = profile === selected;
      radio.onchange = () => { selected = profile; update(); };
      const name = document.createElement('strong');
      name.textContent = profile.browser;
      const detail = document.createElement('span');
      detail.textContent = profile.name;
      card.append(radio, name, detail);
      get('sources').append(card);
    }
    home();
  }).catch(() => {
    if (!dialog.open) return;
    home();
    status.textContent = t('Could not find browser profiles. You can choose a folder.');
  }).finally(() => { controls.hidden = false; });
}
