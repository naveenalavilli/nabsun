import { app, dialog } from 'electron';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { JsonStore } from './store';

const endpoint = 'https://nabsun.com/api/feedback';
const reasons = ['crashed', 'oom', 'abnormal-exit'] as const;
type Reason = typeof reasons[number];
const minute = 60_000;
const day = 24 * 60 * minute;
const maxAge = 7 * day;
const reportIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const allowedPlatforms = ['win32', 'darwin', 'linux'];

interface PendingCrash {
  reportId: string;
  reason: Reason;
  recordedAt: number;
  diagnostics: { version: string; platform: string };
}

function isReason(value: string): value is Reason {
  return reasons.some(reason => reason === value);
}

async function acknowledged(response: Response): Promise<boolean> {
  const reader = response.body?.getReader();
  if (!reader) return false;
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode())?.ok === true;
      bytes += value.byteLength;
      if (bytes > 1024) {
        void reader.cancel().catch(() => {});
        return false;
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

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

export class CrashReportQueue {
  private readonly store = new JsonStore<{ pending: PendingCrash[]; nextAttemptAt: number }>('crash-report-queue.json', {
    pending: [], nextAttemptAt: 0,
  });
  private readonly now: () => number;
  private readonly request: typeof fetch;
  private timer?: ReturnType<typeof setTimeout>;
  private sending?: AbortController;
  private lastRecorded = -Infinity;
  private stopped = false;

  constructor(options: { now?: () => number; request?: typeof fetch } = {}) {
    this.now = options.now ?? Date.now;
    this.request = options.request ?? fetch;
  }

  record(reason: string) {
    if (this.stopped || !isReason(reason) || !consentEnabled() || !allowedPlatforms.includes(process.platform)) return;
    const recordedAt = this.now();
    if (recordedAt - this.lastRecorded < minute) return;
    const pending = this.pending(recordedAt);
    if (pending.length >= 20) return;
    const version = app.getVersion();
    if (!/^[\w.+-]{1,64}$/.test(version)) return;
    this.store.commit({
      pending: [...pending, { reportId: randomUUID(), reason, recordedAt, diagnostics: { version, platform: process.platform } }],
      nextAttemptAt: this.nextAttemptAt(),
    });
    this.lastRecorded = recordedAt;
    this.schedule();
  }

  refreshConsent() {
    if (consentEnabled()) this.schedule();
    else this.discard();
  }

  stop() {
    this.stopped = true;
    this.clearTimer();
    this.sending?.abort();
  }

  discard() {
    this.clearTimer();
    this.sending?.abort();
    this.lastRecorded = -Infinity;
    const { pending, nextAttemptAt } = this.store.get();
    if (pending?.length || nextAttemptAt) this.store.commit({ pending: [], nextAttemptAt: 0 });
  }

  async flush() {
    if (this.stopped || this.sending || !consentEnabled()) return;
    const now = this.now();
    const pending = this.pending(now);
    if (pending.length !== this.store.get().pending?.length) {
      this.store.commit({ pending, nextAttemptAt: this.nextAttemptAt() });
    }
    if (!pending.length) return;
    if (this.nextAttemptAt() > now) { this.schedule(); return; }
    const [report] = pending;
    const controller = new AbortController();
    this.sending = controller;
    const retryAt = now + 15 * minute;
    // Reserve the next attempt on disk before sending, including across a restart.
    try {
      this.store.commit({ pending, nextAttemptAt: retryAt });
      let accepted = false;
      let permanentlyRejected = false;
      let quotaLimited = false;
      try {
        const response = await this.request(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'omit',
          redirect: 'error',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]),
          body: JSON.stringify({
            category: 'crash',
            reportId: report.reportId,
            reason: report.reason,
            diagnostics: { version: report.diagnostics.version, platform: report.diagnostics.platform },
          }),
        });
        if (response.ok) accepted = await acknowledged(response);
        else {
          quotaLimited = response.status === 429;
          permanentlyRejected = [400, 413, 415].includes(response.status);
          void response.body?.cancel().catch(() => {});
        }
      } catch {
        // Transient connection errors and inconclusive acknowledgments remain queued.
      }
      if (controller.signal.aborted || !consentEnabled()) return;
      const remaining = this.pending(this.now());
      if (accepted || permanentlyRejected) {
        this.store.commit({ pending: remaining.filter(item => item.reportId !== report.reportId), nextAttemptAt: now + minute });
      } else if (quotaLimited) {
        this.store.commit({ pending: remaining, nextAttemptAt: Math.max(retryAt, Math.floor(now / day + 1) * day) });
      }
    } finally {
      this.sending = undefined;
      this.schedule();
    }
  }

  private pending(now: number): PendingCrash[] {
    const { pending } = this.store.get();
    if (!Array.isArray(pending)) return [];
    return pending.filter(item => item && typeof item.reportId === 'string' && reportIdPattern.test(item.reportId) &&
      isReason(item.reason) && Number.isFinite(item.recordedAt) && item.recordedAt > now - maxAge &&
      typeof item.diagnostics?.version === 'string' && /^[\w.+-]{1,64}$/.test(item.diagnostics.version) &&
      allowedPlatforms.includes(item.diagnostics?.platform)).slice(0, 20);
  }

  private nextAttemptAt() {
    const { nextAttemptAt } = this.store.get();
    return Number.isFinite(nextAttemptAt) && nextAttemptAt <= this.now() + day ? nextAttemptAt : 0;
  }

  private schedule() {
    this.clearTimer();
    if (this.stopped || this.sending || !consentEnabled()) return;
    const now = this.now();
    const pending = this.pending(now);
    if (!pending.length && !this.store.get().pending?.length) return;
    const wakeAt = pending.length
      ? Math.min(this.nextAttemptAt(), Math.min(...pending.map(item => item.recordedAt + maxAge)))
      : now;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush().catch(() => {
        // A profile write failure must neither crash the browser nor spin the retry loop.
        if (!this.stopped && consentEnabled()) {
          this.clearTimer();
          this.timer = setTimeout(() => this.schedule(), minute);
          this.timer.unref();
        }
      });
    }, Math.max(0, wakeAt - now));
    this.timer.unref();
  }

  private clearTimer() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}

let queue: CrashReportQueue | undefined;

export async function toggleCrashReporting(): Promise<void> {
  const enabled = consentEnabled();
  const { response } = await dialog.showMessageBox({
    type: 'question',
    title: 'Automatic crash reports',
    message: enabled ? 'Turn off automatic crash reports?' : 'Send automatic crash reports?',
    detail: 'Reports include the Nabsun version, operating system, and renderer crash reason. They do not include memory dumps, URLs, files, or chat content. Unsent reports are kept on this device for up to seven days and removed when you turn reporting off.',
    buttons: ['Cancel', enabled ? 'Turn off' : 'Turn on'],
    defaultId: 0,
    cancelId: 0,
  });
  if (response !== 1) return;
  try {
    if (enabled) fs.rmSync(consentFile(), { force: true });
    else {
      queue?.discard();
      fs.mkdirSync(path.dirname(consentFile()), { recursive: true });
      fs.writeFileSync(consentFile(), 'enabled', { mode: 0o600 });
    }
  } catch {
    dialog.showErrorBox('Automatic crash reports', 'Could not save your preference.');
    return;
  }
  try {
    queue?.refreshConsent();
  } catch {
    dialog.showErrorBox('Automatic crash reports', enabled
      ? 'Crash reporting is off. Nabsun could not remove unsent reports from this device.'
      : 'Crash reporting is on. Nabsun could not start checking for unsent reports.');
  }
}

export function installCrashReporting(): void {
  if (queue) return;
  queue = new CrashReportQueue();
  try {
    queue.refreshConsent();
  } catch {
    // The profile can be unavailable, and reporting must never stop startup.
  }
  app.once('before-quit', () => queue?.stop());
  app.on('render-process-gone', (_event, _contents, details) => {
    try {
      queue?.record(details.reason);
    } catch {
      // A failed report cannot take down the remaining renderer windows.
    }
  });
}
