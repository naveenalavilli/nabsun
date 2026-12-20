import type { UpdateStatus } from '../../shared/updates';

let status: UpdateStatus = { state: 'idle', currentVersion: '' };
let availableVersion = '';
let checking = false;
let downloading = false;
let downloadError = false;
let started = false;

function paint() {
  const toolbar = document.querySelector<HTMLButtonElement>('#update-btn');
  if (toolbar) {
    toolbar.hidden = !availableVersion;
    toolbar.disabled = downloading;
    toolbar.title = `Download Nabsun ${availableVersion}`;
    toolbar.setAttribute('aria-label', downloading ? 'Starting the update download…' : toolbar.title);
    const label = toolbar.querySelector('#update-label');
    if (label) label.textContent = downloading ? 'Starting download…' : 'Update available';
    const version = toolbar.querySelector('#update-version');
    if (version) version.textContent = availableVersion ? `v${availableVersion}` : '';
  }
  document.querySelectorAll<HTMLElement>('[data-update-status]').forEach(node => {
    const prefix = status.currentVersion ? `Nabsun ${status.currentVersion}. ` : '';
    node.textContent = prefix + (downloadError ? 'Could not start the update download. Check your connection and try again.'
      : downloading ? 'Starting the update download…'
      : checking ? 'Checking for updates…'
      : status.state === 'available' ? `Version ${availableVersion} is available.`
      : status.state === 'current' ? 'You’re up to date.'
      : status.state === 'unsupported' ? `Version ${status.latestVersion} is available. There is no installer for this computer.`
      : status.state === 'error' ? 'Could not check for updates. Check your connection and retry in a minute.'
      : 'Check for the latest release.');
  });
  document.querySelectorAll<HTMLButtonElement>('[data-update-check]').forEach(button => { button.disabled = checking; });
  document.querySelectorAll<HTMLButtonElement>('[data-update-download]').forEach(button => {
    button.hidden = !availableVersion;
    button.disabled = downloading;
    button.textContent = downloading ? 'Starting download…' : 'Download update';
  });
}

export async function checkForUpdates(manual = false) {
  if (checking) return;
  checking = true;
  downloadError = false;
  paint();
  try {
    status = await window.nabsun.updates.check(manual);
    if (status.state === 'available') availableVersion = status.latestVersion!;
    else if (status.state === 'current' || status.state === 'unsupported') availableVersion = '';
  } catch {
    status = { ...status, state: 'error' };
  } finally { checking = false; paint(); }
}

export async function downloadUpdate() {
  if (!availableVersion || downloading) return;
  downloading = true;
  downloadError = false;
  paint();
  try {
    await window.nabsun.updates.download();
    document.querySelector<HTMLButtonElement>('#downloads-btn')?.click();
  } catch {
    downloadError = true;
    window.nabsun.window.openWorkspace('settings', 'updates');
  } finally {
    downloading = false;
    paint();
  }
}

export function updatesSection(): HTMLElement {
  const section = document.createElement('fieldset');
  section.id = 'app-update-controls';
  const legend = document.createElement('legend');
  legend.textContent = 'App updates';
  const message = document.createElement('p');
  message.dataset.updateStatus = '';
  message.setAttribute('role', 'status');
  const check = document.createElement('button');
  check.className = 'ghost';
  check.dataset.updateCheck = '';
  check.textContent = 'Check for updates';
  check.addEventListener('click', () => { void checkForUpdates(true); });
  const download = document.createElement('button');
  download.className = 'primary';
  download.dataset.updateDownload = '';
  download.textContent = 'Download update';
  download.addEventListener('click', () => { void downloadUpdate(); });
  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = 'Nabsun checks for updates at startup and once a day. When a download finishes, choose Open installer in Downloads.';
  section.append(legend, message, check, download, hint);
  // Settings mounts this synchronously; refresh all mounted copies without retaining detached views.
  queueMicrotask(paint);
  return section;
}

export function startUpdateChecks() {
  if (started) return;
  started = true;
  document.querySelector('#update-btn')?.addEventListener('click', () => { void downloadUpdate(); });
  void checkForUpdates();
  window.setInterval(() => { void checkForUpdates(); }, 24 * 60 * 60_000);
}
