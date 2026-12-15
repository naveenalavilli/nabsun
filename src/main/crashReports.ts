import { app, dialog } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const endpoint = 'https://nabsun.com/api/feedback';
const reportableReasons = new Set(['crashed', 'oom', 'abnormal-exit']);
let lastAttempt = -Infinity;

function consentFile() {
  return path.join(app.getPath('userData'), 'crash-report-consent');
}

function consentEnabled(): boolean {
  try {
    return fs.readFileSync(consentFile(), 'utf8') === 'enabled';
  } catch {
    return false;
  }
}

export async function toggleCrashReporting(): Promise<void> {
  const enabled = consentEnabled();
  const { response } = await dialog.showMessageBox({
    type: 'question',
    title: 'Automatic crash reports',
    message: enabled ? 'Turn off automatic crash reports?' : 'Send automatic crash reports?',
    detail: 'Reports include the Nabsun version, operating system, and renderer crash reason. They do not include memory dumps, URLs, files, or chat content. You can change this choice in the Help menu.',
    buttons: ['Cancel', enabled ? 'Turn off' : 'Turn on'],
    defaultId: 0,
    cancelId: 0,
  });
  if (response !== 1) return;
  try {
    if (enabled) fs.rmSync(consentFile(), { force: true });
    else fs.writeFileSync(consentFile(), 'enabled', { mode: 0o600 });
  } catch {
    dialog.showErrorBox('Automatic crash reports', 'Could not save your preference.');
  }
}

export function installCrashReporting(): void {
  app.on('render-process-gone', (_event, _contents, details) => {
    const now = performance.now();
    if (!reportableReasons.has(details.reason) || now - lastAttempt < 60_000 || !consentEnabled()) return;
    lastAttempt = now;
    void fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
      body: JSON.stringify({
        category: 'crash',
        reason: details.reason,
        diagnostics: { version: app.getVersion(), platform: process.platform },
      }),
    }).then(response => response.body?.cancel()).catch(() => {});
  });
}
