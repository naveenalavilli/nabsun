const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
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
  const choicePath = path.join(manager.directory, 'selected-model.json');
  fs.writeFileSync(choicePath, JSON.stringify('granite'));
  const restored = new LocalModelDownload(root, session.defaultSession, () => null);
  assert.equal(restored.status().state, 'ready');
  assert.equal(restored.status().source, 'managed');
  assert.equal(restored.providerModelPath(), restored.modelPath);
  assert.equal(restored.status().modelId, 'qwen');
  assert.equal(JSON.parse(fs.readFileSync(choicePath, 'utf8')), 'qwen', 'an installed fallback survives later restarts');
  const qwenPath = restored.modelPath;
  await restored.select('granite', release);
  assert.equal(restored.providerModelPath(), qwenPath, 'the working model remains usable before the replacement download');
  assert.equal(restored.status().fallbackModelName, modelPin.name);
  assert.equal(fs.existsSync(qwenPath), true);
  assert.equal(releases, 1);
  await restored.select('qwen');
  releases = 0;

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

  const selectionsRoot = path.join(root, 'selection');
  const choices = new LocalModelDownload(selectionsRoot, session.defaultSession, () => null);
  await assert.rejects(() => choices.select('https://example.com/model'), /available Local AI model/);
  const granite = await choices.select('granite');
  assert.equal(granite.totalBytes, granitePin.bytes);
  assert.equal(granite.displayName, granitePin.name);
  assert.equal(choices.providerModelPath().endsWith(`${granitePin.file}.not-installed`), true);
  await assert.rejects(() => choices.download('qwen'), /selected Local AI model/);
  assert.equal(new LocalModelDownload(selectionsRoot, session.defaultSession, () => null).status().modelId, 'granite');
  const granitePartial = choices.partialPath;
  fs.writeFileSync(granitePartial, 'partially downloaded Granite');
  const pendingChoice = path.join(choices.directory, 'selected-model.json.tmp');
  fs.mkdirSync(pendingChoice);
  const statusUpdates = [];
  choices.on('status', next => statusUpdates.push(next));
  await assert.rejects(() => choices.select('qwen'), /Could not save your model choice/);
  assert.equal(fs.existsSync(granitePartial), true);
  assert.equal(statusUpdates.at(-1).modelId, 'granite');
  assert.equal(statusUpdates.at(-1).selectionLocked, false);
  fs.rmdirSync(pendingChoice);
  await choices.select('qwen');
  assert.equal(fs.existsSync(granitePartial), true);
  assert.equal(choices.status().hasPartialDownload, true);
  assert.equal(choices.status().downloadedBytes, 0);
  await choices.select('granite');
  assert.ok(choices.status().downloadedBytes > 0);
  fs.writeFileSync(choices.modelPath, '');
  fs.truncateSync(choices.modelPath, granitePin.bytes);
  fs.writeFileSync(`${choices.modelPath}.verified.json`, JSON.stringify({
    file: granitePin.file, bytes: granitePin.bytes, sha256: granitePin.sha256, revision: granitePin.revision,
  }));
  const bundledFile = path.join(root, 'included-granite.gguf');
  fs.writeFileSync(bundledFile, 'included Granite');
  const installed = new LocalModelDownload(selectionsRoot, session.defaultSession,
    id => id === 'granite' ? { path: bundledFile, source: 'bundled' } : null);
  assert.equal(installed.status().source, 'bundled');
  assert.equal(installed.status().hasManagedDownload, true);
  await installed.select('qwen');
  assert.equal(installed.providerModelPath(), bundledFile);
  await installed.select('granite');
  const oldPartial = path.join(installed.directory, `${modelPin.file}.partial`);
  fs.writeFileSync(oldPartial, 'left behind by an older release');
  let allowRemoval;
  const removal = installed.remove(modelPath => {
    assert.equal(modelPath, installed.modelPath, 'the engine only needs to release the downloaded copy');
    return new Promise(resolve => { allowRemoval = resolve; });
  });
  assert.equal(installed.readyModelPath(), '');
  assert.equal(fs.existsSync(installed.modelPath), true, 'weights remain until the engine has released them');
  await assert.rejects(() => installed.select('qwen'), /current download/);
  allowRemoval();
  await removal;
  assert.equal(installed.status().source, 'bundled');
  assert.equal(installed.status().selectionLocked, false);
  assert.equal(fs.existsSync(bundledFile), true, 'removing downloaded weights leaves the included model alone');
  assert.equal((await installed.select('qwen')).state, 'available');
  assert.equal(fs.existsSync(path.join(installed.directory, granitePin.file)), false);
  assert.equal(fs.existsSync(oldPartial), false);

  let downloadedUrl;
  const selecting = new LocalModelDownload(path.join(root, 'model-in-flight'), session.defaultSession,
    () => null, 2_000, async (_session, _headers, _signal, _progress, url) => {
      downloadedUrl = url;
      return Object.assign(Readable.from([]), { statusCode: 403, headers: {} });
    });
  const previousPartial = selecting.partialPath;
  fs.writeFileSync(previousPartial, 'previous model');
  await selecting.select('granite');
  assert.equal(fs.existsSync(previousPartial), true);
  const transfer = selecting.download('granite');
  await assert.rejects(() => selecting.select('qwen'), /current download/);
  assert.equal((await transfer).modelId, 'granite');
  assert.equal(fs.existsSync(previousPartial), false);
  assert.equal(downloadedUrl, `https://huggingface.co/${granitePin.repo}/resolve/${granitePin.revision}/${granitePin.file}`);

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
      builder.onLoad({ filter: /[\\/](localModel|graniteModel)\.json$/ }, args => ({
        loader: 'json',
        contents: JSON.stringify({ ...(args.path.endsWith('graniteModel.json') ? granitePin : modelPin), bytes: weights.length, sha256: createHash('sha256').update(weights).digest('hex') }),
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
  assert.equal((await replacement.download()).state, 'ready');
  const workingPath = replacement.providerModelPath();
  await replacement.select('granite');
  for (const mode of ['disk-full', 'corrupt', 'stalled']) {
    replacementMode = mode;
    const pending = replacement.download();
    assert.equal(replacement.providerModelPath(), workingPath, 'old model remains available during replacement');
    if (mode === 'stalled') replacement.cancel();
    assert.notEqual((await pending).state, 'ready');
    assert.deepEqual(fs.readFileSync(workingPath), weights, 'failed or cancelled replacement preserves working bytes');
    assert.equal(replacement.providerModelPath(), workingPath);
    assert.equal(new SmallDownload(replacementRoot, session.defaultSession, () => null).providerModelPath(), workingPath);
  }
  replacementMode = 'success';
  assert.equal((await replacement.download()).state, 'ready');
  assert.notEqual(replacement.providerModelPath(), workingPath, 'verified replacement becomes active');
  assert.deepEqual(fs.readFileSync(workingPath), weights, 'previous download remains available for switching back');
  await replacement.select('qwen');
  assert.equal(replacement.providerModelPath(), workingPath);
  console.log('PASS replacement downloads preserve a usable model through disk errors, invalid bytes, cancellation, restart and successful switching');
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
  const lockedLeftover = path.join(interrupted.directory, `${granitePin.file}.partial`);
  fs.writeFileSync(lockedLeftover, 'leftover');
  const rm = fs.promises.rm;
  fs.promises.rm = async (filename, options) => {
    if (filename === lockedLeftover) throw Object.assign(new Error('File held by another process'), { code: 'EPERM' });
    return rm(filename, options);
  };
  try {
    assert.equal((await interrupted.download()).state, 'ready', 'a locked leftover for another model does not block the chosen download');
  } finally { fs.promises.rm = rm; }
  assert.equal(fs.existsSync(lockedLeftover), true);
  assert.equal(networkCalls, 0);
  const orphan = path.join(interrupted.directory, granitePin.file);
  fs.writeFileSync(orphan, 'orphaned other model');
  const discarding = interrupted.discardPartial();
  assert.equal(interrupted.providerModelPath(), interrupted.modelPath, 'discard never hides the verified model');
  await assert.rejects(() => interrupted.remove(), /Wait for the current model change/);
  await discarding;
  assert.equal(fs.existsSync(orphan), false);
  assert.equal(interrupted.status().state, 'ready');
  console.log('PASS selection preserves partials, custom paths keep transfers visible, and interrupted commits recover without a new transfer');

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
