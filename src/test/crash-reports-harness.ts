import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, dialog } from 'electron';
import { CrashReportQueue, installCrashReporting, toggleCrashReporting } from '../main/crashReports';

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nabsun-crash-reports-'));
app.setPath('userData', profile);
const consent = path.join(profile, 'crash-report-consent');
const queueFile = path.join(profile, 'crash-report-queue.json');
const read = () => JSON.parse(fs.readFileSync(queueFile, 'utf8'));
const optIn = () => fs.writeFileSync(consent, 'enabled');
const optOut = () => fs.rmSync(consent, { force: true });
const minute = 60_000;
const day = 24 * 60 * minute;

async function main() {
  await app.whenReady();
  const received: Record<string, unknown>[] = [];
  let status = 503;
  let redirected = 0;
  let holdResponse = false;
  let oversizedAck = false;
  const server = http.createServer((req, res) => {
    if (req.url === '/redirected') {
      redirected++;
      res.end('');
      return;
    }
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', piece => { raw += piece; });
    req.on('end', () => {
      received.push(JSON.parse(raw));
      if (holdResponse) return;
      res.statusCode = status;
      res.setHeader('content-type', 'application/json');
      if (status === 302) res.setHeader('location', '/redirected');
      res.end(JSON.stringify({ ok: status === 200 || status === 201, ...(oversizedAck ? { padding: 'x'.repeat(8192) } : {}) }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const nativeFetch = globalThis.fetch;
  const request: typeof fetch = (endpoint, options) => {
    assert.equal(endpoint, 'https://nabsun.com/api/feedback');
    assert.equal(options?.redirect, 'error');
    assert.equal(options?.credentials, 'omit');
    return nativeFetch(`http://127.0.0.1:${address.port}/api/feedback`, options);
  };
  let clock = Date.UTC(2026, 11, 18, 8);
  const deps = { now: () => clock, request };
  let queue = new CrashReportQueue(deps);
  try {
    queue.record('crashed');
    await queue.flush();
    assert.equal(received.length, 0);
    assert.equal(fs.existsSync(queueFile), false);
    fs.writeFileSync(consent, 'invalid');
    queue.record('crashed');
    assert.equal(fs.existsSync(queueFile), false);
    optIn();
    for (const reason of ['clean-exit', 'killed', 'launch-failed', 'integrity-failure']) queue.record(reason);
    assert.equal(fs.existsSync(queueFile), false);
    queue.record('crashed');
    queue.record('oom');
    await Promise.all([queue.flush(), queue.flush()]);
    assert.equal(received.length, 1);
    assert.equal(read().pending.length, 1);
    const reportId = received[0].reportId;
    assert.match(String(reportId), /^[a-f0-9-]{36}$/);
    assert.deepEqual(received[0], {
      category: 'crash', reportId, reason: 'crashed',
      diagnostics: { version: app.getVersion(), platform: process.platform },
    });
    const next = read().nextAttemptAt;
    queue.stop();

    queue = new CrashReportQueue(deps);
    await queue.flush();
    assert.equal(received.length, 1);
    clock = next;
    status = 429;
    await queue.flush();
    assert.equal(received.at(-1)?.reportId, reportId);
    const afterQuota = read().nextAttemptAt;
    assert.equal(afterQuota, Date.UTC(2026, 11, 19));
    await queue.flush();
    assert.equal(received.length, 2);
    clock = afterQuota;
    status = 200;
    await queue.flush();
    assert.equal(received.length, 3);
    assert.equal(received.at(-1)?.reportId, reportId);
    assert.deepEqual(read().pending, []);
    console.log('PASS opt-in, reason filtering, minimal payload, throttling, durable retry, Firestore quota backoff, and delivery acknowledgment');

    clock += minute;
    status = 302;
    queue.record('oom');
    await queue.flush();
    assert.equal(redirected, 0);
    assert.equal(read().pending.length, 1);
    clock += 7 * day;
    await queue.flush();
    assert.deepEqual(read().pending, []);
    console.log('PASS unexpected redirects are refused and expired local reports are removed');

    clock += minute;
    holdResponse = true;
    queue.record('abnormal-exit');
    const inFlight = queue.flush();
    const requestDeadline = Date.now() + 5_000;
    while (received.at(-1)?.reason !== 'abnormal-exit' && Date.now() < requestDeadline) {
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    assert.equal(received.at(-1)?.reason, 'abnormal-exit');
    optOut();
    queue.refreshConsent();
    await inFlight;
    assert.deepEqual(read().pending, []);
    optIn();
    clock += minute;
    await queue.flush();
    assert.equal(received.filter(row => row.reason === 'abnormal-exit').length, 1);
    oversizedAck = true;
    holdResponse = false;
    status = 201;
    queue.record('crashed');
    await queue.flush();
    assert.equal(read().pending.length, 1, 'an oversized acknowledgment cannot confirm delivery');
    oversizedAck = false;
    queue.discard();
    for (let index = 0; index < 25; index++) {
      clock += minute;
      queue.record('crashed');
    }
    assert.equal(read().pending.length, 20);
    queue.discard();
    queue.stop();
    console.log('PASS revoking consent aborts delivery, re-enable does not restore old reports, and both the outbox and acknowledgment are bounded');

    holdResponse = false;
    status = 201;
    globalThis.fetch = request;
    installCrashReporting();
    installCrashReporting();
    const preload = path.join(profile, 'crash-fixture.cjs');
    fs.writeFileSync(preload, 'setTimeout(() => process.crash(), 300);');
    const win = new BrowserWindow({ show: false, webPreferences: { preload, sandbox: false, contextIsolation: true } });
    try {
      const gone = once(win.webContents, 'render-process-gone', { signal: AbortSignal.timeout(10_000) });
      await win.loadURL('data:text/html,<title>Isolated crash fixture</title>');
      const [, details] = await gone;
      assert.equal(details.reason, 'crashed');
      const deadline = Date.now() + 5_000;
      while (received.length < 7 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(received.length, 7);
      assert.equal(received.at(-1)?.reason, 'crashed');
      console.log('PASS a real isolated renderer crash reaches the delivery endpoint exactly once');
      while (read().pending.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(read().pending.length, 0);
      const blockedWrite = queueFile + '.tmp';
      const showMessage = dialog.showMessageBox;
      const showError = dialog.showErrorBox;
      let errorMessage = '';
      fs.mkdirSync(blockedWrite);
      try {
        dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
        dialog.showErrorBox = (_title, content) => { errorMessage = content; };
        await toggleCrashReporting();
        assert.equal(fs.existsSync(consent), false);
        assert.match(errorMessage, /Crash reporting is off/);
        await toggleCrashReporting();
        assert.equal(fs.existsSync(consent), false, 'cannot enable sending until the old queue is cleared');
      } finally {
        dialog.showMessageBox = showMessage;
        dialog.showErrorBox = showError;
        fs.rmdirSync(blockedWrite);
      }
      console.log('PASS failed outbox cleanup reports that consent was revoked and prevents sending old reports on re-enable');
    } finally {
      if (!win.isDestroyed()) win.destroy();
      globalThis.fetch = nativeFetch;
    }
  } finally {
    queue.stop();
    server.closeAllConnections();
    server.close();
  }
}

void main().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
