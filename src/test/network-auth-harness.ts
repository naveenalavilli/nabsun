import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { app, BrowserWindow, session } from 'electron';
import { NetworkAuth } from '../main/networkAuth';
import { defaultNetwork } from '../main/browserNetwork';
import { openPrivateWindow } from '../main/privateWindow';
import { SettingsStore } from '../main/store';
app.setPath(
  'userData',
  fs.mkdtempSync(path.join(os.tmpdir(), 'nabsun-network-auth-')),
);
async function main() {
  await app.whenReady();
  let received = 0;
  const server = http.createServer((req, res) => {
    const proxy = req.url?.startsWith('http://private-proxy.invalid/');
    if (
      (proxy ? req.headers['proxy-authorization'] : req.headers.authorization) !==
      'Basic ' + Buffer.from('fixture:fixture-secret').toString('base64')
    ) {
      res.writeHead(proxy ? 407 : 401, {
        [proxy ? 'Proxy-Authenticate' : 'WWW-Authenticate']: 'Basic realm="Fixture private portal"',
      });
      res.end('Sign in required');
      return;
    }
    received++;
    res.setHeader('Content-Type', 'text/html');
    res.end('<title>Private fixture</title><h1>Signed in</h1>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const ses = session.fromPartition('network-auth-fixture');
  new NetworkAuth(ses).install();
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      session: ses,
    },
  });
  let timer: NodeJS.Timeout | undefined;
  const submitPrompt = (privateProxy = false) =>
    new Promise<void>((resolve, reject) => {
      const started = Date.now();
      timer = setInterval(() => {
        const prompt = BrowserWindow.getAllWindows().find(
          (candidate) =>
            candidate !== window && candidate.getTitle() === 'Website sign-in',
        );
        if (prompt) {
          void prompt.webContents
            .executeJavaScript(
              `if(typeof document.querySelector('form')?.onsubmit!=='function')false;else{
                if (${privateProxy} && (!document.querySelector('#save').disabled || !document.querySelector('#destination').textContent.startsWith('Proxy:'))) throw Error('Private proxy prompt must not offer to save credentials');
                document.querySelector('#username').value='fixture';document.querySelector('#password').value='fixture-secret';document.querySelector('form').requestSubmit();true
              }`,
            )
            .then((ready) => {
              if (ready) {
                clearInterval(timer);
                resolve();
              }
            }, reject);
        } else if (Date.now() - started > 15000) {
          clearInterval(timer);
          reject(Error('Native sign-in dialog did not open'));
        }
      }, 30);
    });
  try {
    const port = (server.address() as { port: number }).port;
    const loading = window.loadURL(`http://127.0.0.1:${port}`);
    await submitPrompt();
    await loading;
    assert.equal(
      await window.webContents.executeJavaScript(
        'document.querySelector("h1").textContent',
      ),
      'Signed in',
    );
    assert.ok(received >= 1);
    assert.equal(BrowserWindow.getAllWindows().length, 1);
    console.log(
      'PASS HTTP Basic challenge opens a separate native-owned credential dialog; explicit user submission loads the protected fixture and closes the dialog',
    );
    const settings = new SettingsStore().get();
    const privateWindow = await openPrivateWindow(() => ({
      ...settings, browserNetwork: { ...defaultNetwork, mode: 'manual', proxy: `127.0.0.1:${port}` },
    }));
    assert.ok(privateWindow);
    try {
      const tab = privateWindow.tabs.active!;
      await privateWindow.tabs.waitForSettled(tab);
      const contents = tab.wc;
      const privateLoad = contents.loadURL('http://private-proxy.invalid/');
      await submitPrompt(true);
      await privateLoad;
      assert.equal(await contents.executeJavaScript('document.querySelector("h1")?.textContent'), 'Signed in');
      assert.ok(received >= 2);
      assert.equal(fs.existsSync(path.join(app.getPath('userData'), 'network-auth.json')), false);
      console.log('PASS a private window can authenticate to a proxy without saving credentials');
    } finally {
      privateWindow.window.destroy();
    }
  } finally {
    if (timer) clearInterval(timer);
    for (const candidate of BrowserWindow.getAllWindows()) candidate.destroy();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
main().then(
  () => app.exit(0),
  (error) => {
    console.error(error);
    app.exit(1);
  },
);
