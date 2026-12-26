const { app, BrowserWindow } = require('electron');
const { build } = require('esbuild');
const assert = require('node:assert/strict');

async function main() {
  const mainBundle = await build({ entryPoints: ['src/main/updates.ts'], bundle: true, write: false, platform: 'node', format: 'cjs' });
  const mod = { exports: {} };
  new Function('module', 'exports', mainBundle.outputFiles[0].text)(mod, mod.exports);
  const { UpdateChecker, isNewerRelease } = mod.exports;
  assert.equal(isNewerRelease('v0.1.10', '0.1.9'), true);
  assert.equal(isNewerRelease('v1.0.0', '0.9.99'), true);
  assert.equal(isNewerRelease('v0.1.8', '0.1.8'), false);
  assert.equal(isNewerRelease('v0.1.7', '0.1.8'), false);
  assert.equal(isNewerRelease('v0.1.8', '0.1.8-beta.1'), true);
  assert.equal(isNewerRelease('v0.1.8+build.1', '0.1.8'), false);
  assert.equal(isNewerRelease('v0.1.8', '0.1.8+build-test'), false);
  for (const tag of ['v0.2.0-beta.1', 'bad', 'v01.2.3', 'v99999999999999999999.0.0']) {
    assert.throws(() => isNewerRelease(tag, '0.1.8'));
  }
  const asset = filename => ({
    name: filename, browser_download_url: `https://github.com/naveenalavilli/nabsun/releases/download/v0.2.0/${filename}`,
    size: 100, state: 'uploaded',
  });
  const windows = asset('Nabsun-0.2.0-x64-setup.exe');
  const mac = asset('Nabsun-0.2.0-arm64.dmg');
  const intelMac = asset('Nabsun-0.2.0-x64.dmg');
  const release = { tag_name: 'v0.2.0', draft: false, prerelease: false, assets: [mac, intelMac, asset('Nabsun-0.2.0-portable.exe'), windows] };
  const windowsTarget = { platform: 'win32', arch: 'x64' };
  let calls = 0, now = 0;
  const checker = new UpdateChecker('0.1.8', async (url, options) => {
    calls++;
    assert.equal(url, 'https://api.github.com/repos/naveenalavilli/nabsun/releases/latest');
    assert.equal(options.redirect, 'error');
    return { ok: true, json: async () => release };
  }, () => now, 10000, windowsTarget);
  const [first, second] = await Promise.all([checker.check(), checker.check()]);
  assert.equal(first.state, 'available'); assert.deepEqual(first, second); assert.equal(calls, 1);
  assert.deepEqual(checker.availableInstaller, { url: windows.browser_download_url, filename: windows.name });
  const targetCheck = (platform, arch, assets = release.assets) => new UpdateChecker(
    '0.1.8', async () => ({ ok: true, json: async () => ({ ...release, assets }) }), Date.now, 10000, { platform, arch });
  const macChecker = targetCheck('darwin', 'arm64');
  assert.equal((await macChecker.check()).state, 'available');
  assert.equal(macChecker.availableInstaller.url, mac.browser_download_url);
  const intelChecker = targetCheck('darwin', 'x64');
  assert.equal((await intelChecker.check()).state, 'available');
  assert.equal(intelChecker.availableInstaller.url, intelMac.browser_download_url);
  const previousAppImage = process.env.APPIMAGE;
  try {
    for (const [appImage, suffix] of [['', 'linux-amd64.deb'], ['/opt/Nabsun.AppImage', 'linux-x86_64.AppImage']]) {
      process.env.APPIMAGE = appImage;
      const linux = asset(`Nabsun-0.2.0-${suffix}`);
      const checker = targetCheck('linux', 'x64', [linux]);
      assert.equal((await checker.check()).state, 'available');
      assert.equal(checker.availableInstaller.url, linux.browser_download_url);
      assert.equal((await targetCheck('linux', 'x64', []).check()).state, 'error');
    }
  } finally {
    if (previousAppImage === undefined) delete process.env.APPIMAGE;
    else process.env.APPIMAGE = previousAppImage;
  }
  for (const [platform, arch] of [['darwin', 'ia32'], ['linux', 'arm64']]) {
    const target = targetCheck(platform, arch);
    assert.equal((await target.check()).state, 'unsupported');
    assert.equal(target.availableInstaller, undefined);
  }
  for (const assets of [[mac], [{ ...windows, state: 'new' }], [{ ...windows, size: 0 }],
    [{ ...windows, browser_download_url: 'https://example.com/' + windows.name }],
    [{ ...windows, browser_download_url: windows.browser_download_url.replace('v0.2.0', 'v0.1.9') }]]) {
    const target = targetCheck('win32', 'x64', assets);
    assert.equal((await target.check()).state, 'error');
    assert.equal(target.availableInstaller, undefined);
  }
  await checker.check(); assert.equal(calls, 1);
  await checker.check(true); assert.equal(calls, 1);
  now = 30001; await checker.check(true); assert.equal(calls, 2);
  now = 3600001; await checker.check(); assert.equal(calls, 2);
  now = 3630002; await checker.check(); assert.equal(calls, 3);
  for (const payload of [{ ...release, draft: true }, { ...release, prerelease: true }, {}, null, { ...release, tag_name: '<bad>' }]) {
    assert.equal((await new UpdateChecker('0.1.8', async () => ({ ok: true, json: async () => payload })).check()).state, 'error');
  }
  for (const request of [async () => { throw Error('offline'); }, async () => ({ ok: false }), async () => ({ ok: true, json: async () => { throw Error('bad JSON'); } })]) {
    assert.equal((await new UpdateChecker('0.1.8', request).check()).state, 'error');
  }
  now = 0; let offline = true;
  const retry = new UpdateChecker('0.1.8', async () => {
    if (offline) throw Error('offline');
    return { ok: true, json: async () => release };
  }, () => now, 10000, windowsTarget);
  assert.equal((await retry.check()).state, 'error');
  offline = false; now = 30001; assert.equal((await retry.check()).state, 'available');
  const timeout = new UpdateChecker('0.1.8', async (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }), Date.now, 20);
  assert.equal((await timeout.check()).state, 'error');
  console.log('PASS stable versions, validation, coalescing, cache, failures, retry and timeout');
  const updaterBundle = await build({
    entryPoints: ['src/main/automaticUpdates.ts'], bundle: true, write: false,
    platform: 'node', format: 'cjs', external: ['electron', 'electron-updater'],
  });
  const updaterModule = { exports: {} };
  new Function('module', 'exports', 'require', updaterBundle.outputFiles[0].text)(updaterModule, updaterModule.exports, require);
  const { validUpdateFeed, expectedUpdateAssets } = updaterModule.exports;
  const feed = { provider: 'github', owner: 'naveenalavilli', repo: 'nabsun' };
  assert.equal(validUpdateFeed(feed, 'win32'), false);
  assert.equal(validUpdateFeed({ ...feed, publisherName: ['Nabsun'] }, 'win32'), true);
  assert.equal(validUpdateFeed({ ...feed, publisherName: [' '] }, 'win32'), false);
  assert.equal(validUpdateFeed(feed, 'darwin'), true);
  for (const untrusted of [{ ...feed, host: 'example.test' }, { ...feed, token: 'fixture' }, { ...feed, repo: 'other' }]) {
    assert.equal(validUpdateFeed(untrusted, 'darwin'), false);
  }
  assert.deepEqual(expectedUpdateAssets('1.0.17-rc.1', 'win32'), []);
  assert.deepEqual(expectedUpdateAssets('1.0.17', 'darwin'), ['Nabsun-1.0.17-arm64.zip', 'Nabsun-1.0.17-x64.zip']);
  console.log('PASS automatic updates require a stable version, the fixed feed, and a Windows signing publisher');

  const ui = await build({ entryPoints: ['src/renderer/shell/updates.ts'], bundle: true, write: false, format: 'iife', globalName: 'Updates' });
  const settingsUi = await build({
    stdin: { contents: 'export { SettingsView } from "./settings"; export { applyInterfaceLanguage, translateUI } from "./i18n";',
      resolveDir: 'src/renderer/shell' },
    bundle: true, write: false, format: 'iife', globalName: 'SettingsUi',
  });
  await app.whenReady();
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  try {
    await win.loadURL('data:text/html,<button id="update-btn" hidden>Update available</button><button id="downloads-btn">Downloads</button><main></main>');
    const results = await win.webContents.executeJavaScript(`(async () => {
      ${ui.outputFiles[0].text}
      const checks = [], check = (name, ok) => { if (!ok) throw Error(name); checks.push(name); };
      const tick = () => new Promise(r => setTimeout(r, 0));
      let reply = { state: 'current', currentVersion: '0.1.8' }, requested = 0, failDownload = false, settingsOpened = false, downloadsOpened = 0;
      let manualCheck = false;
      let publishAutomatic, restarts = 0;
      window.nabsun = {
        updates: { check: async manual => { manualCheck = manual; return reply; }, download: async () => { if (failDownload) throw Error('offline'); requested++; },
          onAutomaticChanged: callback => { publishAutomatic = callback; return () => {}; },
          automaticStatus: async () => ({ state: 'manual' }), restart: async () => { restarts++; } },
        window: { openWorkspace: (name, target) => { settingsOpened = name === 'settings' && target === 'updates'; } },
        localModel: { onStatus: () => () => {} },
      };
      document.querySelector('#downloads-btn').onclick = () => { downloadsOpened++; };
      document.querySelector('main').append(Updates.updatesSection());
      Updates.startUpdateChecks(); await tick();
      const text = () => document.querySelector('[data-update-status]').textContent;
      check('current version is visible, notification hidden', text().includes('0.1.8') && text().includes('up to date') && document.querySelector('#update-btn').hidden);
      reply = { state: 'available', currentVersion: '0.1.8', latestVersion: '0.2.0' };
      document.querySelector('[data-update-check]').click(); await tick();
      check('manual check requests fresh release metadata', manualCheck === true);
      check('manual check shows toolbar notification and download action', !document.querySelector('#update-btn').hidden && !document.querySelector('[data-update-download]').hidden && text().includes('0.2.0'));
      document.querySelector('#update-btn').click();
      document.querySelector('[data-update-download]').click(); await tick();
      check('starting a download blocks duplicate clicks and opens Downloads', requested === 1 && downloadsOpened === 1);
      document.querySelector('[data-update-download]').click(); await tick();
      check('Settings also starts the download inside Nabsun', requested === 2 && downloadsOpened === 2);
      publishAutomatic({ state: 'downloading', version: '0.2.0' });
      check('background downloads display progress without enabling restart', text().includes('background') && document.querySelector('#update-btn').disabled);
      publishAutomatic({ state: 'ready', version: '0.2.0' });
      document.querySelector('#update-btn').click(); await tick();
      check('ready updates offer restart and keep the installer fallback', restarts === 1 && !document.querySelector('[data-update-download]').hidden);
      publishAutomatic({ state: 'manual' });
      reply = { state: 'error', currentVersion: '0.1.8' };
      await Updates.checkForUpdates();
      check('failure allows retry and preserves known update', text().includes('Could not check') && !document.querySelector('[data-update-check]').disabled && !document.querySelector('#update-btn').hidden);
      failDownload = true; document.querySelector('#update-btn').click(); await tick();
      check('download failure is visible in App updates', settingsOpened && text().includes('Could not start the update download'));
      reply = { state: 'current', currentVersion: '0.2.0' };
      await Updates.checkForUpdates();
      check('successful retry clears error and stale notification', text().includes('up to date') && document.querySelector('#update-btn').hidden);
      document.querySelector('main').replaceChildren(Updates.updatesSection()); await tick();
      check('reopening settings retains update state', text().includes('0.2.0'));
      return checks;
    })()`);
    results.forEach(name => console.log('PASS ' + name));
    await win.webContents.executeJavaScript(`(async () => {
      ${settingsUi.outputFiles[0].text}
      const root = document.createElement('div'); root.id = 'settings-body'; document.body.append(root);
      window.nabsun.settings = { set: async () => { throw Error('Disk write failed'); } };
      const view = new SettingsUi.SettingsView(() => { throw Error('Failed save notified success'); });
      view.settings = { theme: 'light', appearance: 'classic' };
      const pending = [];
      view.integrationsSection = () => new Promise(resolve => pending.push(resolve));
      view.advancedSection = async () => { const n = document.createElement('div'); n.className = 'test-advanced'; return n; };
      for (const method of ['modelSection', 'behaviourSection', 'browsingSection']) view[method] = () => document.createElement('div');
      view.paint();
      await view.patch({ theme: 'dark' });
      for (const resolve of pending.reverse()) { const n = document.createElement('div'); n.className = 'test-integration'; resolve(n); }
      await new Promise(r => setTimeout(r, 0));
      if (root.querySelectorAll('.test-integration').length !== 1 || root.querySelectorAll('.test-advanced').length !== 1) throw Error('Stale settings sections appended');
      if (!root.querySelector('[role=alert]')?.textContent.includes('Could not save') || view.settings.theme !== 'light') throw Error('Settings save failure was hidden');
      view.modelSection = () => {
        const section = document.createElement('div');
        const input = document.createElement('input');
        input.id = 'fixture-key';
        input.type = 'password';
        section.append(input);
        return section;
      };
      view.credentials = [{ id:'local', kind:'local', hasCredentials:true, models:[] }];
      view.settings.provider = 'local';
      view.paint();
      document.querySelector('[aria-controls=settings-model]').click();
      const draft = document.querySelector('#fixture-key');
      draft.focus();
      draft.value = 'unsaved fixture key';
      draft.dispatchEvent(new Event('input', { bubbles:true }));
      view.credentialsCheckFailed = true;
      view.refreshAssistantDetails();
      if (document.activeElement !== draft || draft.value !== 'unsaved fixture key') throw Error('Credential refresh lost the focused draft');
      if (!root.querySelector('#settings-overview [role=status]')?.textContent.includes('Could not check')) throw Error('Failed credential check showed a stale readiness result');
    })()`);
    console.log('PASS settings preserves drafts and reports failed credential refreshes');
    await win.webContents.executeJavaScript(`(async () => {
      ${settingsUi.outputFiles[0].text}
      const view = new SettingsUi.SettingsView(() => {});
      let finishCredentials;
      window.nabsun.settings.get = async () => ({ provider: 'local' });
      window.nabsun.settings.credentialStatus = () => new Promise(resolve => { finishCredentials = resolve; });
      window.nabsun.localModel.status = async () => ({ state: 'ready' });
      let painted = false;
      let refreshes = 0;
      view.paint = () => { painted = true; };
      view.refreshAssistantDetails = () => { refreshes += 1; };
      await view.render(false);
      if (!painted || !finishCredentials || view.credentials !== null) throw Error('Settings waited for the credential probe');
      const refreshesBeforeCredentials = refreshes;
      finishCredentials([]);
      await new Promise(resolve => setTimeout(resolve, 0));
      if (!Array.isArray(view.credentials) || refreshes <= refreshesBeforeCredentials) throw Error('Settings did not refresh after the probe finished');
    })()`);
    console.log('PASS Settings renders before assistant credentials finish loading');
    await win.webContents.executeJavaScript(`(async () => {
      ${settingsUi.outputFiles[0].text}
      const root = document.querySelector('#settings-body');
      const view = new SettingsUi.SettingsView(() => {});
      view.credentials = [{ id: 'local', kind: 'local', label: 'Built-in assistant', hasCredentials: true }];
      view.settings = { provider: 'local', models: { local:'Qwen3-1.7B-Q4_K_M' }, localModel: { serverPath: '', modelPath: '', contextSize: 8192, threads: 0 } };
      const panel = view.modelSection(view.settings);
      root.replaceChildren(panel);
      const summary = panel.querySelector('.assistant-selection-summary');
      if (summary.textContent.includes('Qwen')) throw Error('Settings displayed a stale model while checking the selection');
      const advanced = panel.querySelector('.settings-advanced');
      if (!advanced || advanced.open || advanced.querySelectorAll('input').length !== 5 ||
          !advanced.querySelector('input[placeholder="Optional mmproj GGUF path"]')) throw Error('Advanced local controls must include the optional vision projector and stay collapsed');
      advanced.querySelector('summary').click();
      if (!advanced.open) throw Error('Advanced controls cannot be opened');
      const input = advanced.querySelector('input');
      input.focus();
      input.value = 'unsaved path';
      const update = (state, downloadedBytes, extra = {}) => view.updateLocalModelStatus({ state, downloadedBytes, totalBytes: 100, ...extra });
      update('downloading', 10);
      const progress = panel.querySelector('progress');
      const cancel = panel.querySelector('.local-model-settings button');
      if (!panel.querySelector('.local-model-picker').textContent.includes('Cancel the download to switch models.')) throw Error('The download lock is unexplained');
      for (let percent = 11; percent < 100; percent++) update('downloading', percent);
      if (progress.value !== 99 || panel.querySelector('progress') !== progress ||
          panel.querySelector('.local-model-settings button') !== cancel || document.activeElement !== input ||
          input.value !== 'unsaved path' || !advanced.open) throw Error('Download progress replaced controls or lost the draft');
      update('verifying', 100);
      if (panel.querySelector('progress') !== progress || progress.value !== 100) throw Error('Verifying replaced the progress bar');
      update('failed', 99, { error: 'Fixture failure' });
      if (panel.querySelector('progress') || !panel.textContent.includes('Fixture failure') ||
          !panel.querySelector('.local-model-settings button').textContent.includes('Resume')) throw Error('A failed download cannot be resumed');
      const discard = [...panel.querySelectorAll('button')].find(button => button.textContent === 'Discard partial download');
      if (!discard || discard.hidden) throw Error('A partial download cannot be discarded');
      window.nabsun.localModel.discardPartial = async () => ({ state:'available', downloadedBytes:0, totalBytes:100, hasPartialDownload:false });
      discard.click();
      await new Promise(resolve => setTimeout(resolve, 0));
      if (!discard.hidden) throw Error('The discard control is still present after cleanup');
      update('ready', 100, { source: 'managed', modelId: 'granite', displayName: 'IBM Granite 4.1 3B' });
      if (!panel.querySelector('.local-model-settings button').textContent.includes('Remove')) throw Error('Downloaded model cannot be removed');
      if (!summary.textContent.includes('IBM Granite 4.1 3B') || summary.textContent.includes('Qwen')) throw Error('Settings kept the previous model name');
      const remove = panel.querySelector('.local-model-settings button');
      let removals = 0;
      window.nabsun.localModel.remove = async () => { removals++; };
      remove.focus();
      remove.click();
      if (!remove.textContent.includes('Confirm')) throw Error('Model removal skipped confirmation');
      remove.dispatchEvent(new FocusEvent('blur'));
      remove.click();
      if (removals || !remove.textContent.includes('Confirm')) throw Error('An old removal confirmation survived after focus left');
      remove.dispatchEvent(new FocusEvent('blur'));
      update('ready', 100, { source:'bundled', hasManagedDownload:true, selectionLocked:true, displayName:'Qwen3 1.7B' });
      if (!panel.querySelector('.local-model-settings button')?.textContent.includes('Remove')) throw Error('A bundled model hid removal for the downloaded copy');
      update('failed', 0, { source:'custom', selectionLocked:true, displayName:'Custom model' });
      if (panel.querySelector('.local-model-settings button') || !panel.textContent.includes('Custom model file missing') ||
          panel.textContent.includes('Ready to download')) throw Error('Missing custom file exposed an invalid model action');
      update('available', 0, { modelId:'qwen' });
      window.nabsun.localModel.download = async () => { throw Error('Fixture'); };
      const download = panel.querySelector('.local-model-settings button');
      download.click(); await new Promise(resolve => setTimeout(resolve, 0));
      if (download.disabled || !panel.textContent.includes('Could not start the Local AI download')) throw Error('A rejected download was silent or unretryable');
      const picker = panel.querySelector('.local-model-picker select');
      window.nabsun.localModel.select = async () => { throw Error('Wait for the current Local AI task to finish.'); };
      picker.value = 'granite';
      picker.dispatchEvent(new Event('change'));
      await new Promise(resolve => setTimeout(resolve, 0));
      update('available', 0, { modelId:'qwen' });
      const choiceError = panel.querySelector('.local-model-choice-error');
      if (!choiceError.textContent.includes('Wait for the current Local AI task')) throw Error('A status event dismissed the picker error');
      window.nabsun.localModel.select = async id => ({ state:'available', modelId:id, downloadedBytes:0, totalBytes:100 });
      picker.focus();
      picker.value = 'granite';
      picker.dispatchEvent(new Event('change'));
      await new Promise(resolve => setTimeout(resolve, 0));
      if (document.activeElement !== picker || picker.value !== 'granite' || choiceError.textContent) throw Error('Changing the model lost keyboard focus or kept an old error');

      const current = structuredClone(view.settings);
      window.nabsun.settings.set = async patch => {
        await new Promise(resolve => setTimeout(resolve, 0));
        Object.assign(current, patch);
        return structuredClone(current);
      };
      window.nabsun.localModel.status = async () => ({ state:'available', modelId:'granite', downloadedBytes:0, totalBytes:100 });
      const [context, threads] = advanced.querySelectorAll('input[type=number]');
      for (const [field, value] of [[context, '4096'], [threads, '4'], [input, 'custom.gguf']]) {
        field.value = value;
        field.dispatchEvent(new Event('change'));
      }
      await view.localModelSaves;
      if (current.localModel.contextSize !== 4096 || current.localModel.threads !== 4 || current.localModel.modelPath !== 'custom.gguf')
        throw Error('Advancing to another Local AI field overwrote an earlier change');

      SettingsUi.applyInterfaceLanguage('es');
      SettingsUi.translateUI(root);
      update('available', 0, { modelId:'qwen', hasPartialDownload:true });
      window.nabsun.localModel.select = async () => { throw Error('Wait for the current Local AI task to finish.'); };
      picker.value = 'granite';
      picker.dispatchEvent(new Event('change'));
      await new Promise(resolve => setTimeout(resolve, 0));
      update('ready', 100, { source:'managed', selectionLocked:true, hasPartialDownload:true, modelId:'qwen' });
      const modelHint = panel.querySelector('.local-model-picker .hint');
      if ([discard.textContent, remove.textContent, modelHint.textContent, choiceError.textContent].some(copy => !copy) ||
          remove.textContent === 'Remove downloaded model' || discard.textContent === 'Discard partial download' ||
          modelHint.textContent === 'Switch models without removing this download. Downloaded models stay available until you remove them.' || choiceError.textContent === 'Wait for the current Local AI task to finish.')
        throw Error('Local AI controls did not translate to Spanish');
      SettingsUi.applyInterfaceLanguage('en');
      SettingsUi.translateUI(root);
      if (discard.textContent !== 'Discard partial download' || remove.textContent !== 'Remove downloaded model' ||
          modelHint.textContent !== 'Switch models without removing this download. Downloaded models stay available until you remove them.' || choiceError.textContent !== 'Wait for the current Local AI task to finish.')
        throw Error('Local AI controls kept the previous language');
    })()`);
    console.log('PASS advanced local settings remain available behind a closed disclosure');
    console.log('PASS local download updates preserve controls, focus, and an unsaved draft across progress and status changes');
    console.log('PASS Local AI settings recover from refused downloads and missing custom paths, and retain model-picker focus');
    console.log('PASS Local AI advanced edits preserve earlier saves and model controls retranslate in place');
  } finally { win.destroy(); }
}
main().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
