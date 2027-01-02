// Noninteractive capability probe in a real tab. Never creates or requests a credential.
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

async function probe(bundle) {
  if (process.platform !== 'darwin') throw Error('Run this probe on macOS.');
  const root = path.resolve(__dirname, '..');
  const executable = bundle ? path.resolve(bundle, 'Contents/MacOS/Nabsun')
    : path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
  fs.accessSync(executable, fs.constants.X_OK);
  const token = '/' + randomUUID();
  const { promise, resolve, reject } = Promise.withResolvers();
  const server = http.createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    if (request.method === 'GET' && request.url === token) {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(`<!doctype html><title>Nabsun passkey check</title><p>Checking platform authenticator availability…</p>
        <script>
          (async () => {
            let status = 'error';
            try {
              if (isSecureContext && window.PublicKeyCredential) {
                status = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable() ? 'available' : 'unavailable';
              }
            } finally {
              await fetch(location.pathname + '/' + status, {method:'POST'});
            }
          })();
        </script>`);
      return;
    }
    for (const result of ['available', 'unavailable', 'error']) {
      if (request.method === 'POST' && request.url === token + '/' + result) {
        response.writeHead(204).end();
        resolve(result);
        return;
      }
    }
    response.writeHead(404).end();
  });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nabsun-passkey-check-'));
  let child, timer;
  try {
    fs.writeFileSync(path.join(profile, '.migrated-from-smartbrowser'), '');
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = 'http://127.0.0.1:' + server.address().port + token;
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    child = spawn(executable, [...(bundle ? [] : [root]), '--user-data-dir=' + profile, url], { env, stdio: 'ignore' });
    child.once('error', reject);
    child.once('exit', () => reject(Error('Nabsun exited before the capability check finished.')));
    timer = setTimeout(() => reject(Error('Platform authenticator check timed out.')), 30000);
    const result = await promise;
    console.log('Platform authenticator ' + result);
    if (result !== 'available') process.exitCode = 1;
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
    if (child?.pid && child.exitCode === null && !child.signalCode) {
      const exited = once(child, 'exit');
      child.kill();
      const stop = setTimeout(() => child.kill('SIGKILL'), 5000);
      await exited;
      clearTimeout(stop);
    }
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

probe(process.argv[2]).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
