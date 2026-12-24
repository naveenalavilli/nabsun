const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { app, session } = require('electron');
const { build } = require('esbuild');
const modelPin = require('../src/shared/localModel.json');
const granitePin = require('../src/shared/graniteModel.json');

async function main() {
  const packaging = fs.readFileSync(path.join(__dirname, '../electron-builder.yml'), 'utf8');
  assert.match(packaging, /!models\/\*\.gguf/, 'release packaging must exclude optional GGUF weights');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nabsun-model-download-'));
  app.setPath('userData', root);
  const bundle = await build({
    entryPoints: [path.join(__dirname, '../src/main/localModelDownload.ts')],
    bundle: true, write: false, platform: 'node', format: 'cjs', external: ['electron'],
  });
  const modulePath = path.join(root, 'local-model-download.cjs');
  fs.writeFileSync(modulePath, bundle.outputFiles[0].contents);
  const { LocalModelDownload, safeDownloadHost } = require(modulePath);
  await app.whenReady();

  assert.equal(safeDownloadHost('https://huggingface.co/model'), true);
  assert.equal(safeDownloadHost('https://cdn-lfs.huggingface.co/file'), true);
  assert.equal(safeDownloadHost('https://us.aws.cdn.hf.co/file?token=fixture'), true);
  assert.equal(safeDownloadHost('https://cas-bridge.xethub.hf.co/file?token=fixture'), true);
  for (const url of ['http://huggingface.co/model', 'https://huggingface.co.evil.test/model', 'https://cdn.hf.co.evil.test/file', 'https://user@huggingface.co/model', 'file:///tmp/model']) {
    assert.equal(safeDownloadHost(url), false, url);
  }

  let existing = null;
  const manager = new LocalModelDownload(root, session.defaultSession, () => existing);
  assert.equal(manager.status().state, 'available');
  fs.writeFileSync(manager.partialPath, 'partial verified only after completion');
  assert.equal(manager.status().downloadedBytes, 38);
  assert.equal(manager.providerModelPath().endsWith('.not-installed'), true);
  await manager.remove();
  assert.equal(fs.existsSync(manager.partialPath), false);

  const custom = path.join(root, 'custom.gguf');
  fs.writeFileSync(custom, 'custom');
  existing = { path: custom, source: 'custom' };
  assert.equal(manager.status().source, 'custom');
  await assert.rejects(() => manager.remove(), /bundled or custom/);
  existing = null;

  fs.mkdirSync(manager.directory, { recursive: true });
  fs.writeFileSync(manager.modelPath, '');
  fs.truncateSync(manager.modelPath, modelPin.bytes);
  fs.writeFileSync(`${manager.modelPath}.verified.json`, JSON.stringify({
    file: modelPin.file, bytes: modelPin.bytes,
    sha256: modelPin.sha256, revision: modelPin.revision,
  }));
  const restored = new LocalModelDownload(root, session.defaultSession, () => null);
  assert.equal(restored.status().state, 'ready');
  assert.equal(restored.status().source, 'managed');
  assert.equal(restored.providerModelPath(), restored.modelPath);
  assert.equal(restored.status().modelId, 'qwen');
  assert.throws(() => restored.select('granite'), /remove the downloaded model/);

  fs.writeFileSync(`${manager.modelPath}.verified.json`, '{}');
  const unverified = new LocalModelDownload(root, session.defaultSession, () => null);
  assert.equal(unverified.status().state, 'available');
  assert.equal(unverified.providerModelPath().endsWith('.not-installed'), true);

  const selectionsRoot = path.join(root, 'selection');
  const choices = new LocalModelDownload(selectionsRoot, session.defaultSession, () => null);
  assert.throws(() => choices.select('https://example.com/model'), /available Local AI model/);
  const granite = choices.select('granite');
  assert.equal(granite.totalBytes, granitePin.bytes);
  assert.equal(granite.displayName, granitePin.name);
  assert.equal(choices.providerModelPath().endsWith(`${granitePin.file}.not-installed`), true);
  await assert.rejects(() => choices.download('qwen'), /selected Local AI model/);
  assert.equal(new LocalModelDownload(selectionsRoot, session.defaultSession, () => null).status().modelId, 'granite');
  fs.writeFileSync(choices.modelPath, '');
  fs.truncateSync(choices.modelPath, granitePin.bytes);
  fs.writeFileSync(`${choices.modelPath}.verified.json`, JSON.stringify({
    file: granitePin.file, bytes: granitePin.bytes, sha256: granitePin.sha256, revision: granitePin.revision,
  }));
  const installed = new LocalModelDownload(selectionsRoot, session.defaultSession, () => null);
  assert.equal(installed.status().source, 'managed');
  assert.throws(() => installed.select('qwen'), /remove the downloaded model/);
  const removal = installed.remove();
  assert.equal(installed.readyModelPath(), '');
  assert.throws(() => installed.select('qwen'), /current download/);
  await removal;
  assert.equal(installed.select('qwen').state, 'available');
  assert.equal(fs.existsSync(path.join(installed.directory, granitePin.file)), false);

  let downloadedUrl;
  const selecting = new LocalModelDownload(path.join(root, 'model-in-flight'), session.defaultSession,
    () => null, 2_000, async (_session, _headers, _signal, _progress, url) => {
      downloadedUrl = url;
      return Object.assign(Readable.from([]), { statusCode: 403, headers: {} });
    });
  selecting.select('granite');
  const transfer = selecting.download('granite');
  assert.throws(() => selecting.select('qwen'), /current download/);
  assert.equal((await transfer).modelId, 'granite');
  assert.equal(downloadedUrl, `https://huggingface.co/${granitePin.repo}/resolve/${granitePin.revision}/${granitePin.file}`);

  const requests = [];
  const stalledRoot = path.join(root, 'stalled-transfer');
  // Leave time for the Windows CI runner to open the first file before
  // testing that an idle transfer times out with its partial bytes intact.
  const stalled = new LocalModelDownload(stalledRoot, session.defaultSession, () => null, 2_000, async (_session, headers) => {
    requests.push(headers);
    const body = requests.length > 1 ? Readable.from([]) : new Readable({
      read() {
        if (this.started) return;
        this.started = true;
        this.push(Buffer.from([1, 2, 3]));
      },
    });
    return Object.assign(body, { statusCode: requests.length > 1 ? 403 : 200, headers: {} });
  });
  const timedOut = await stalled.download();
  assert.equal(timedOut.state, 'failed');
  assert.match(timedOut.error, /stopped receiving data/);
  assert.equal(timedOut.downloadedBytes, 3);
  assert.ok(stalled.providerModelPath().endsWith('.not-installed'));
  const blocked = await stalled.download();
  assert.equal(requests[1].Range, 'bytes=3-');
  assert.match(blocked.error, /network proxy refused/);
  assert.equal(blocked.downloadedBytes, 3);
  await stalled.remove();
  console.log('PASS stalled transfer returns a retryable error, preserves partial bytes, and resumes at the correct offset');

  const fullDownload = process.argv.includes('--live-model-full');
  if (fullDownload || process.argv.includes('--live-model')) {
    const live = new LocalModelDownload(path.join(root, 'live-model'), session.defaultSession, () => null);
    if (!fullDownload) live.on('status', status => { if (status.downloadedBytes > 0) live.cancel(); });
    try {
      const result = await live.download();
      assert.notEqual(result.state, 'failed', `${result.error} Received ${result.downloadedBytes} bytes.`);
      assert.ok(result.downloadedBytes > 0, 'received model bytes through the real redirect');
      if (fullDownload) assert.equal(result.state, 'ready', 'real model passed size and checksum verification');
      console.log(fullDownload ? 'PASS setup downloader installs and verifies the complete Hugging Face model'
        : 'PASS setup downloader follows the real Hugging Face redirect and receives model bytes');
    } finally { await live.remove(); }
  }

  console.log('PASS optional model status, compatibility priority, verified receipt, safe fallback, removal and redirect allowlist');
  for (const file of [manager.modelPath, `${manager.modelPath}.verified.json`, custom, modulePath]) {
    fs.rmSync(file, { force: true });
  }
}

main().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
