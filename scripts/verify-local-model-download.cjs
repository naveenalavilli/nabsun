const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { app, session } = require('electron');
const { build } = require('esbuild');
const modelPin = require('../src/shared/localModel.json');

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
  let releases = 0;
  const release = async () => { releases++; };
  fs.writeFileSync(custom, 'custom');
  existing = { path: custom, source: 'custom' };
  assert.equal(manager.status().source, 'custom');
  await assert.rejects(() => manager.remove(release), /no downloaded model to remove/);
  assert.equal(releases, 0);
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
  assert.equal(restored.status().displayName, 'IBM Granite 4.1 3B');

  const configured = new LocalModelDownload(root, session.defaultSession, () => existing);
  existing = { path: path.join(root, 'missing.gguf'), source: 'custom' };
  assert.equal(configured.status().state, 'failed');
  assert.equal(configured.status().source, 'custom');
  assert.equal(configured.status().selectionLocked, true);
  assert.match(configured.status().error, /custom model file is missing/);
  await assert.rejects(() => configured.remove(release), /no downloaded model to remove/);
  assert.equal(releases, 0);
  existing = null;
  assert.equal(configured.status().source, 'managed');

  fs.writeFileSync(`${manager.modelPath}.verified.json`, '{}');
  const unverified = new LocalModelDownload(root, session.defaultSession, () => null);
  assert.equal(unverified.status().state, 'available');
  assert.equal(unverified.providerModelPath().endsWith('.not-installed'), true);
  fs.truncateSync(manager.modelPath, 14);
  assert.equal(unverified.status().downloadedBytes, 0, 'an incomplete unreceipted final file cannot be resumed');
  assert.equal(unverified.status().hasPartialDownload, true, 'the unusable file is still discardable');

  const graniteRoot = path.join(root, 'granite');
  const choices = new LocalModelDownload(graniteRoot, session.defaultSession, () => null);
  const granite = choices.status();
  assert.equal(granite.totalBytes, modelPin.bytes);
  assert.equal(granite.displayName, modelPin.name);
  assert.equal(choices.providerModelPath().endsWith(`${modelPin.file}.not-installed`), true);
  const granitePartial = choices.partialPath;
  fs.writeFileSync(granitePartial, 'partially downloaded Granite');
  assert.equal(choices.status().hasPartialDownload, true);
  assert.ok(choices.status().downloadedBytes > 0);
  fs.writeFileSync(choices.modelPath, '');
  fs.truncateSync(choices.modelPath, modelPin.bytes);
  fs.writeFileSync(`${choices.modelPath}.verified.json`, JSON.stringify({
    file: modelPin.file, bytes: modelPin.bytes, sha256: modelPin.sha256, revision: modelPin.revision,
  }));
  const bundledFile = path.join(root, 'included-granite.gguf');
  fs.writeFileSync(bundledFile, 'included Granite');
  const installed = new LocalModelDownload(graniteRoot, session.defaultSession,
    () => ({ path: bundledFile, source: 'bundled' }));
  assert.equal(installed.status().source, 'bundled');
  assert.equal(installed.status().hasManagedDownload, true);
  assert.equal(installed.providerModelPath(), bundledFile);
  const oldPartial = path.join(installed.directory, `${modelPin.file}.partial`);
  fs.writeFileSync(oldPartial, 'left behind by an older release');
  let allowRemoval;
  const removal = installed.remove(modelPath => {
    assert.equal(modelPath, installed.modelPath, 'the engine only needs to release the downloaded copy');
    return new Promise(resolve => { allowRemoval = resolve; });
  });
  assert.equal(installed.readyModelPath(), '');
  assert.equal(fs.existsSync(installed.modelPath), true, 'weights remain until the engine has released them');
  await assert.rejects(() => installed.download(), /Local AI model/);
  allowRemoval();
  await removal;
  assert.equal(installed.status().source, 'bundled');
  assert.equal(installed.status().selectionLocked, false);
  assert.equal(fs.existsSync(bundledFile), true, 'removing downloaded weights leaves the included model alone');
  assert.equal(fs.existsSync(path.join(installed.directory, modelPin.file)), false);
  assert.equal(fs.existsSync(oldPartial), false);

  let downloadedUrl;
  const selecting = new LocalModelDownload(path.join(root, 'model-in-flight'), session.defaultSession,
    () => null, 2_000, async (_session, _headers, _signal, _progress, url) => {
      downloadedUrl = url;
      return Object.assign(Readable.from([]), { statusCode: 403, headers: {} });
    });
  const transfer = selecting.download();
  assert.equal(selecting.download(), transfer);
  assert.equal((await transfer).state, 'failed');
  assert.equal(downloadedUrl, `https://huggingface.co/${modelPin.repo}/resolve/${modelPin.revision}/${modelPin.file}`);

  const withCustom = new LocalModelDownload(path.join(root, 'custom-during-transfer'), session.defaultSession, () => existing,
    2_000, async () => Object.assign(new Readable({ read() {} }), { statusCode: 200, headers: {} }));
  const cancelled = withCustom.download();
  existing = { path: custom, source: 'custom' };
  assert.equal(withCustom.status().state, 'downloading');
  await assert.rejects(() => withCustom.discardPartial(), /Cancel the model download/);
  withCustom.cancel();
  assert.equal((await cancelled).source, 'custom');
  existing = null;

  // Use tiny, digest-checked weights so the commit ordering and resume
  // path can be exercised without allocating another gigabyte in CI.
  const weights = Buffer.from('local model commit fixture');
  const smallBundle = await build({
    entryPoints: [path.join(__dirname, '../src/main/localModelDownload.ts')],
    bundle: true, write: false, platform: 'node', format: 'cjs', external: ['electron'],
    plugins: [{ name: 'fixture-model-pin', setup(builder) {
      builder.onLoad({ filter: /[\\/]localModel\.json$/ }, () => ({
        loader: 'json',
        contents: JSON.stringify({ ...modelPin, bytes: weights.length, sha256: createHash('sha256').update(weights).digest('hex') }),
      }));
    } }],
  });
  const smallModule = path.join(root, 'small-download.cjs');
  fs.writeFileSync(smallModule, smallBundle.outputFiles[0].contents);
  const SmallDownload = require(smallModule).LocalModelDownload;
  let replacementMode = 'success';
  const replacementRoot = path.join(root, 'replacement');
  const replacement = new SmallDownload(replacementRoot, session.defaultSession, () => null,
    2_000, async () => {
      if (replacementMode === 'disk-full') throw Object.assign(new Error('ENOSPC'), {code:'ENOSPC'});
      const body = replacementMode === 'stalled' ? new Readable({read(){}})
        : Readable.from([replacementMode === 'corrupt' ? Buffer.alloc(weights.length) : weights]);
      return Object.assign(body, {statusCode:200, headers:{}});
    });
  for (const mode of ['disk-full', 'corrupt', 'stalled']) {
    replacementMode = mode;
    const pending = replacement.download();
    assert.ok(replacement.providerModelPath().endsWith('.not-installed'));
    if (mode === 'stalled') replacement.cancel();
    assert.notEqual((await pending).state, 'ready');
    assert.ok(new SmallDownload(replacementRoot, session.defaultSession, () => null).providerModelPath().endsWith('.not-installed'));
  }
  replacementMode = 'success';
  assert.equal((await replacement.download()).state, 'ready');
  assert.deepEqual(fs.readFileSync(replacement.providerModelPath()), weights);
  console.log('PASS only verified Granite downloads become available after retry');
  let networkCalls = 0;
  const interrupted = new SmallDownload(path.join(root, 'interrupted-commit'), session.defaultSession, () => null,
    2_000, async () => { networkCalls++; throw Error('Full local bytes should be reused'); });
  fs.writeFileSync(interrupted.modelPath, weights);
  assert.equal(interrupted.status().hasPartialDownload, true);
  const rename = fs.promises.rename;
  let receiptWrittenFirst = false;
  fs.promises.rename = async (from, to) => {
    if (from === interrupted.partialPath && to === interrupted.modelPath) {
      receiptWrittenFirst = fs.existsSync(`${interrupted.modelPath}.verified.json`);
      throw Error('Interrupted before publishing model file');
    }
    return rename(from, to);
  };
  try {
    assert.equal((await interrupted.download()).state, 'failed');
  } finally { fs.promises.rename = rename; }
  assert.equal(receiptWrittenFirst, true);
  assert.ok(interrupted.providerModelPath().endsWith('.not-installed'));
  assert.equal((await interrupted.download()).state, 'ready');
  assert.equal(networkCalls, 0);
  fs.writeFileSync(interrupted.partialPath, 'leftover');
  const discarding = interrupted.discardPartial();
  assert.equal(interrupted.providerModelPath(), interrupted.modelPath, 'discard never hides the verified model');
  await assert.rejects(() => interrupted.remove(), /Wait for the current model change/);
  await discarding;
  assert.equal(fs.existsSync(interrupted.partialPath), false);
  assert.equal(interrupted.status().state, 'ready');
  console.log('PASS custom paths keep transfers visible, and interrupted commits recover without a new transfer');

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

  const ranges = [];
  const badRange = new LocalModelDownload(path.join(root, 'bad-range'), session.defaultSession, () => null,
    2_000, async (_session, headers) => {
      ranges.push(headers.Range);
      return headers.Range
        ? Object.assign(Readable.from([]), { statusCode: 206, headers: { 'content-range': `bytes 2-9/${modelPin.bytes}` } })
        : Object.assign(Readable.from([]), { statusCode: 403, headers: {} });
    });
  fs.writeFileSync(badRange.partialPath, 'resume');
  const invalid = await badRange.download();
  assert.equal(invalid.failure?.code, 'validation');
  assert.equal(invalid.downloadedBytes, 0);
  assert.equal(fs.existsSync(badRange.partialPath), false);
  await badRange.download();
  assert.deepEqual(ranges, ['bytes=6-', undefined]);
  console.log('PASS an invalid resume range discards the unusable partial and retry starts from zero');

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
