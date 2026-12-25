const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { app, BrowserWindow } = require('electron');
const { build } = require('esbuild');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'nabsun-welcome-test-')));

async function main() {
  const bundles = await Promise.all(['model-picker', 'onboarding'].map(name => build({
    entryPoints: [path.join(__dirname, '../src/renderer/shell', name + '.ts')],
    bundle: true, write: false, format: 'iife', globalName: name === 'onboarding' ? 'Welcome' : 'Models', platform: 'browser',
  })));
  await app.whenReady();
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  try {
    await win.loadURL('data:text/html,<main></main>');
    const results = await win.webContents.executeJavaScript(`(async () => {
      ${bundles.map(b => b.outputFiles[0].text).join('\n')}
      const results = [];
      const rendererErrors = [];
      window.addEventListener('error', event => rendererErrors.push(event.message));
      const check = (name, ok) => { if (!ok) throw Error(name); results.push(name); };
      const tick = () => new Promise(r => setTimeout(r, 20));
      let settings = { interfaceLanguage: 'en', provider: 'codex-cli', models: { 'codex-cli': '', 'claude-cli': 'opus', local: 'local-model' }, onboardingCompleted: false };
      let fail = false, finished, modelChanged = () => {}, downloadCalls = 0, cancelCalls = 0;
      let failModelCheck = true, failDownloadRequest = false;
      const bundledQwen = { state:'ready', source:'bundled', modelId:'qwen', downloadedBytes:1282439264, totalBytes:1282439264, displayName:'Qwen3 1.7B' };
      let modelStatus = bundledQwen;
      window.nabsun = { settings: {
        get: async () => structuredClone(settings),
        set: async patch => { if (fail) throw Error('Fixture'); settings = { ...settings, ...patch }; return structuredClone(settings); }
      }, localModel: {
        status: async () => { if (failModelCheck) throw Error('Fixture'); return structuredClone(modelStatus); },
        onStatus: callback => { modelChanged = callback; return () => {}; },
        select: async modelId => {
          modelStatus = {state:'available', downloadedBytes:0, modelId, displayName:'IBM Granite 4.1 3B', totalBytes:2099501664};
          modelChanged(structuredClone(modelStatus));
          return structuredClone(modelStatus);
        },
        download: async () => {
          if (failDownloadRequest) throw Error('Fixture');
          downloadCalls++; modelStatus = {...modelStatus,state:'downloading',source:undefined,downloadedBytes:320000000};
          modelChanged(structuredClone(modelStatus)); return structuredClone(modelStatus);
        },
        cancel: () => { cancelCalls++; },
        remove: async () => modelStatus,
        discardPartial: async () => {
          modelStatus = {...modelStatus, state:'available', downloadedBytes:0, hasPartialDownload:false, error:undefined, failure:undefined};
          modelChanged(structuredClone(modelStatus));
          return modelStatus;
        },
      }};
      const main = document.querySelector('main');
      const mount = () => main.replaceChildren(Models.modelPicker(structuredClone(settings), () => {}));
      const choose = value => { const select = main.querySelector('select'); select.value = value; select.dispatchEvent(new Event('change')); };
      mount();
      check('CLI default is selected initially', main.querySelector('select').value === '');
      choose('gpt-6-luna'); await tick();
      check('Codex choice saves without changing Claude', settings.models['codex-cli'] === 'gpt-6-luna' && settings.models['claude-cli'] === 'opus');
      mount(); check('saved selection survives remount', main.querySelector('select').value === 'gpt-6-luna');
      choose('__custom__');
      check('custom model entry receives focus', document.activeElement === main.querySelector('input'));
      main.querySelector('input').value = 'my-model-id';
      main.querySelector('form').dispatchEvent(new Event('submit', {cancelable:true})); await tick();
      check('custom ID persists', settings.models['codex-cli'] === 'my-model-id');
      choose(''); await tick(); check('Default clears the override', settings.models['codex-cli'] === '');
      fail = true; choose('gpt-6-astra'); await tick();
      check('save failure restores selection and leaves retry usable', main.querySelector('select').value === '' && !main.querySelector('select').disabled && main.textContent.includes('Could not save'));
      fail = false; settings.provider = 'claude-cli'; mount();
      choose('sonnet'); await tick(); check('Claude alias saves independently', settings.models['claude-cli'] === 'sonnet' && settings.models['codex-cli'] === '');
      choose('__custom__'); main.querySelector('input').value = '--bad';
      main.querySelector('form').dispatchEvent(new Event('submit', {cancelable:true})); await tick();
      check('invalid custom ID does not change model', settings.models['claude-cli'] === 'sonnet');
      let modelListFails = true;
      window.nabsun.settings.copilotModels = async () => {
        if (modelListFails) throw Error('Fixture');
        return [{ id:'fixture-model', name:'Fixture Model' }];
      };
      settings.provider = 'copilot-cli';
      mount(); await tick();
      check('Copilot keeps its default and offers a retry when the catalog is unavailable',
        main.querySelector('select').value === '' && !main.querySelector('button').hidden && !main.querySelector('input'));
      modelListFails = false; main.querySelector('button').click(); await tick();
      check('Copilot lists model names from the account', main.querySelector('option[value="fixture-model"]').textContent === 'Fixture Model');
      choose('fixture-model'); await tick();
      check('Copilot saves the model ID independently', settings.models['copilot-cli'] === 'fixture-model' && settings.models['claude-cli'] === 'sonnet');
      settings.provider = 'claude-cli';
      const welcome = new Welcome.OnboardingView(main, (...args) => { finished = args; });
      welcome.render(); await tick();
      const chosenModel = () => main.querySelector('.local-model-choices input:checked')?.value;
      const modelOptions = () => [...main.querySelectorAll('.local-model-choices input')].map(input => input.value);
      const retryCheck = main.querySelector('[data-model-action=retry-status]');
      check('setup can retry a failed status check', retryCheck && !retryCheck.disabled && main.textContent.includes('Could not check the local model.'));
      failModelCheck = false; retryCheck.click(); await tick();
      check('setup shows both visible model choices when bundled Qwen is ready', modelOptions().join(',') === 'qwen,granite' && chosenModel() === 'qwen' &&
        main.querySelector('input[value=granite]').getClientRects().length > 0 && !main.querySelector('input[value=granite]').matches(':disabled'));
      main.querySelector('input[value=granite]').focus();
      main.querySelector('input[value=granite]').click(); await tick();
      check('bundled Qwen can switch to Granite without starting the download', chosenModel() === 'granite' && downloadCalls === 0 &&
        main.querySelector('[data-model-action=download]').textContent.includes('2.1 GB'));
      check('setup keeps focus on Granite after selection', document.activeElement === main.querySelector('input[value=granite]'));
      modelStatus = bundledQwen;
      modelChanged(structuredClone(modelStatus));
      check('first visit shows setup while the optional tour stays collapsed', !main.querySelector('.guide-tour').open);
      check('browse-only choice appears before the optional tour', !!(main.querySelector('[data-model-action=skip]').compareDocumentPosition(main.querySelector('.guide-tour')) & Node.DOCUMENT_POSITION_FOLLOWING));
      welcome.openGuide();
      const beforeTour = JSON.stringify(settings);
      main.querySelector('[data-guide-next]').click();
      check('Next opens one task panel with matching accessible tab state', !main.querySelector('#guide-panel-1').hidden && main.querySelector('#guide-panel-0').hidden && main.querySelector('#guide-tab-1').getAttribute('aria-selected') === 'true');
      check('before setup, examples can only be previewed', !!main.querySelector('[data-guide-setup]') && !main.querySelector('[data-action=example]'));
      main.querySelector('[data-guide-setup]').click();
      await tick();
      check('Back to setup closes the preview without finishing setup', !main.querySelector('.guide-tour').open && !finished);
      check('Back to setup restores the account and browsing choices', [...main.querySelectorAll('[data-model-action=codex-cli], [data-model-action=claude-cli], [data-model-action=skip]')].filter(button => button.getClientRects().length).length === 3);
      welcome.openGuide(); main.querySelector('#guide-tab-1').click();
      for (const button of main.querySelectorAll('[data-guide-example]')) {
        button.click();
        check('example ' + button.textContent + ' updates its draft and walkthrough', main.querySelectorAll('[data-guide-example][aria-pressed=true]').length === 1 && main.querySelector('#guide-prompt').textContent.length > 30 && main.querySelectorAll('#guide-task-steps li').length === 3);
      }
      main.querySelector('#guide-tab-1').dispatchEvent(new KeyboardEvent('keydown', { key:'End', bubbles:true }));
      check('keyboard End opens controls and moves tab focus', !main.querySelector('#guide-panel-2').hidden && document.activeElement.id === 'guide-tab-2');
      check('the final tour tab has no next button', main.querySelector('[data-guide-next]').hidden);
      main.querySelector('#guide-tab-2').dispatchEvent(new KeyboardEvent('keydown', { key:'ArrowRight', bubbles:true }));
      check('keyboard arrows wrap between guide sections', !main.querySelector('#guide-panel-0').hidden && document.activeElement.id === 'guide-tab-0');
      check('exploring the guide does not save settings or start a task', beforeTour === JSON.stringify(settings) && !finished);
      fail = true; main.querySelector('[data-model-action=local]').click(); await tick();
      check('setup failure remains retryable', !finished && !main.querySelector('button').disabled && main.textContent.includes('Could not save'));
      fail = false; main.querySelector('[data-model-action=local]').click(); await tick();
      check('local setup completes and prefills without sending', settings.onboardingCompleted && settings.setupConfirmationVersion === 1 && settings.provider === 'local' && finished[1] === 'chat' && !!finished[2]);
      welcome.render(); main.querySelector('[data-model-action=codex-cli]').click(); await tick();
      check('ChatGPT sign-in opens account settings with the requested account', finished[1] === 'settings' && finished[3] === 'codex-cli' && settings.provider === 'local');
      welcome.render(); main.querySelector('[data-model-action=claude-cli]').click(); await tick();
      check('Claude sign-in opens account settings with the requested account', finished[1] === 'settings' && finished[3] === 'claude-cli');
      welcome.render(); main.querySelector('[data-model-action=copilot-cli]').click(); await tick();
      check('GitHub Copilot sign-in opens account settings without switching early', finished[1] === 'settings' && finished[3] === 'copilot-cli' && settings.provider === 'local');
      welcome.render(); main.querySelector('[data-model-action=company-ai]').click(); await tick();
      check('company AI opens connection guidance without switching providers or starting sign-in', finished[1] === 'company-ai' && finished[3] === undefined && settings.provider === 'local');
      settings.provider = 'claude-cli'; welcome.render(); main.querySelector('[data-model-action=skip]').click(); await tick();
      check('browse-only choice preserves the assistant choice without opening chat', finished[1] === 'browse' && settings.provider === 'claude-cli');
      welcome.render(settings); welcome.openGuide(); main.querySelector('#guide-tab-1').click();
      main.querySelector('[data-guide-example="1"]').click();
      const examplePrompt = main.querySelector('#guide-prompt').textContent;
      main.querySelector('[data-action=example]').click(); await tick();
      check('trying an example preserves the assistant and passes only an editable draft', settings.provider === 'claude-cli' && finished[1] === 'chat' && finished[2] === examplePrompt);
      welcome.render(); check('reopening resets to the calm setup screen without resetting settings', !main.querySelector('.guide-tour').open && !main.querySelector('#guide-panel-0').hidden && settings.provider === 'claude-cli');

      finished = undefined;
      settings = {...settings, provider:'codex-cli', onboardingCompleted:true, setupConfirmationVersion:0};
      modelStatus = { state:'available', downloadedBytes:0, totalBytes:1282439264, displayName:'Qwen3 1.7B' };
      modelChanged(structuredClone(modelStatus)); welcome.render(settings);
      check('an existing profile gets a compact one-time confirmation instead of repeated onboarding', main.textContent.includes('ONE QUICK CONFIRMATION') && main.textContent.includes('currently using your ChatGPT account') && !main.querySelector('.guide-tabs') && main.querySelector('[data-model-action=keep]').textContent === 'Keep current setup');
      const beforeConfirmation = JSON.stringify({...settings, setupConfirmationVersion:undefined});
      main.querySelector('[data-model-action=keep]').click(); await tick();
      check('keeping the current setup records confirmation without changing the provider', settings.setupConfirmationVersion === 1 && settings.provider === 'codex-cli' && finished[1] === 'resume' && JSON.stringify({...settings, setupConfirmationVersion:undefined}) === beforeConfirmation);
      welcome.render(settings);
      check('a confirmed profile can reopen the regular guide without another confirmation', !!main.querySelector('.guide-tabs') && !main.textContent.includes('ONE QUICK CONFIRMATION'));

      finished = undefined; settings.onboardingCompleted = false;
      modelStatus = { state:'available', downloadedBytes:0, totalBytes:1282439264, displayName:'Qwen3 1.7B' };
      modelChanged(structuredClone(modelStatus)); welcome.render(settings);
      check('slim first run shows both sign-ins and the download size', main.querySelector('[data-model-action=codex-cli]').textContent === 'Sign in with ChatGPT' && main.querySelector('[data-model-action=claude-cli]').textContent === 'Sign in with Claude' && main.querySelector('[data-model-action=download]').textContent === 'Download AI for this computer (1.3 GB)');
      check('Local AI offers exactly one choice between Qwen and Granite', modelOptions().join(',') === 'qwen,granite' && main.querySelectorAll('.local-model-choices input:checked').length === 1);
      main.querySelector('.local-model-choices input[value=granite]').click();
      await tick();
      check('selecting Granite updates the download before it starts', chosenModel() === 'granite' && main.querySelector('[data-model-action=download]').textContent.includes('2.1 GB') && downloadCalls === 0);
      failDownloadRequest = true;
      main.querySelector('[data-model-action=download]').click(); await tick();
      check('a rejected download request is explained and can be retried',
        !main.querySelector('[data-model-action=download]').disabled &&
        main.querySelector('[data-model-download-status]').textContent.includes('Could not start the Local AI download'));
      failDownloadRequest = false;
      main.querySelector('[data-model-action=download]').click(); await tick();
      check('local download shows calm progress without completing onboarding', downloadCalls === 1 && main.querySelector('progress').value === 15 && !finished);
      const cancelDownload = main.querySelector('[data-model-action=cancel]');
      const browseDuringDownload = main.querySelector('[data-model-action=skip]');
      const accountDuringDownload = main.querySelector('[data-model-action=codex-cli]');
      cancelDownload.focus();
      cancelDownload.dispatchEvent(new MouseEvent('mousedown', {bubbles:true}));
      modelStatus = {...modelStatus, downloadedBytes:630000500}; modelChanged(structuredClone(modelStatus));
      check('progress preserves cancel, browse, and sign-in controls and focus', cancelDownload === main.querySelector('[data-model-action=cancel]') &&
        browseDuringDownload === main.querySelector('[data-model-action=skip]') && accountDuringDownload === main.querySelector('[data-model-action=codex-cli]') &&
        document.activeElement === cancelDownload && main.querySelector('progress').value === 30);
      cancelDownload.dispatchEvent(new MouseEvent('mouseup', {bubbles:true}));
      cancelDownload.click();
      check('model download can be cancelled without changing settings', cancelCalls === 1 && !settings.onboardingCompleted);
      const sentReports = [];
      window.nabsun.config = { submitFeedback: async report => { sentReports.push(report); } };
      modelStatus = { state:'failed', modelId:'qwen', downloadedBytes:320000000, totalBytes:1282439264, displayName:'Qwen3 1.7B', error:'The local AI model could not be downloaded. Check your connection and try again.', failure:{stage:'download',code:'stalled'} };
      modelChanged(structuredClone(modelStatus));
      check('failed model download is retryable and preserves its partial progress', main.textContent.includes('Try download again') && main.textContent.includes('could not be downloaded'));
      fail = true; main.querySelector('[data-model-action=skip]').click(); await tick(); fail = false;
      check('setup save failure preserves the download error', !finished &&
        main.querySelector('.welcome-status[role="alert"]').textContent === modelStatus.error &&
        main.querySelector('.welcome-status[role="status"]').textContent.includes('Could not save setup'));
      check('a download failure does not submit a report automatically', sentReports.length === 0);
      main.querySelector('[data-download-report]').click(); await tick();
      check('an explicit download report sends only the failure classification and basic diagnostics',
        sentReports.length === 1 && sentReports[0].message === 'Local AI download failed. Model: qwen. Stage: download. Error code: stalled.' &&
        sentReports[0].diagnostics && !sentReports[0].email && main.textContent.includes('Download report sent.'));
      main.querySelector('[data-model-action=discard-partial]').click(); await tick();
      check('setup can discard a partial without switching models', modelStatus.modelId === 'qwen' &&
        modelStatus.downloadedBytes === 0 && !main.querySelector('[data-model-action=discard-partial]'));
      const setPreferences = window.nabsun.settings.set;
      let finishSetup, saves = 0;
      window.nabsun.settings.set = patch => { saves++; return new Promise(resolve => { finishSetup = async () => resolve(await setPreferences(patch)); }); };
      main.querySelector('[data-model-action=skip]').click();
      modelStatus = {...bundledQwen, state:'downloading', downloadedBytes:200}; modelChanged(structuredClone(modelStatus));
      const secondChoice = main.querySelector('[data-model-action=codex-cli]');
      secondChoice.dispatchEvent(new MouseEvent('click', {bubbles:true}));
      check('a status change keeps setup locked until its single save completes', secondChoice.disabled && saves === 1);
      await finishSetup(); await tick();
      window.nabsun.settings.set = setPreferences;
      check('the original setup choice wins', finished?.[1] === 'browse');
      welcome.render();
      modelStatus = { state:'failed', downloadedBytes:0, totalBytes:1282439264, displayName:'Custom model', source:'custom', selectionLocked:true, error:'The custom model file is missing. Update or clear its path in Advanced settings for Local AI.' };
      modelChanged(structuredClone(modelStatus));
      const locked = main.querySelector('[data-model-action=download]');
      locked.click(); await tick();
      check('a missing custom file disables download and links to Assistant choice', locked.disabled && downloadCalls === 1 &&
        main.textContent.includes('The custom model file is missing.') && !!main.querySelector('[data-model-action=local-settings]'));
      const announcement = main.querySelector('[data-local-model-announcement]');
      modelStatus = {...bundledQwen, state:'verifying'};
      modelChanged(structuredClone(modelStatus));
      modelStatus = { ...bundledQwen, source:'managed', selectionLocked:true };
      modelChanged(structuredClone(modelStatus));
      check('download completion updates a persistent status for screen readers',
        announcement === main.querySelector('[data-local-model-announcement]') && announcement.getAttribute('role') === 'status' &&
        announcement.textContent === 'Local AI download is ready.');
      check('verified managed model becomes the existing start flow', main.textContent.includes('Start with local AI') && main.textContent.includes('downloaded and ready'));
      check('installed model shows Granite and points to the removal controls in Settings', modelOptions().includes('granite') &&
        main.querySelector('.local-model-choices input[value=granite]').matches(':disabled') && !!main.querySelector('[data-model-action=local-settings]'));
      check('the Settings shortcut makes the provider switch explicit', main.querySelector('[data-model-action=local-settings]').textContent.includes('Switch to Local AI'));
      main.querySelector('[data-model-action=local-settings]').click(); await tick();
      check('the Settings shortcut opens Local AI controls', finished?.[1] === 'settings' && settings.provider === 'local');

      settings = {...settings, onboardingCompleted:false, usageAgreementRequired:true, usageAgreementVersion:0};
      let exited = 0;
      window.nabsun.window = {close:()=>exited++};
      welcome.render(settings);
      check('new users receive an unchecked agreement before the tour', !!main.querySelector('#usage-agreement-heading') && !main.querySelector('#usage-agreement-check').checked && main.querySelector('#usage-agreement-continue').disabled && !main.querySelector('[data-model-action=local]'));
      main.querySelector('#usage-agreement-exit').click();
      check('agreement offers an exit without accepting', exited === 1 && settings.usageAgreementVersion === 0);
      const acknowledgement = main.querySelector('#usage-agreement-check');
      acknowledgement.checked = true; acknowledgement.dispatchEvent(new Event('change'));
      fail = true; main.querySelector('#usage-agreement-continue').click(); await tick();
      check('failed agreement save leaves the agreement visible and retryable', !!main.querySelector('#usage-agreement-heading') && !main.querySelector('#usage-agreement-continue').disabled && settings.usageAgreementVersion === 0);
      fail = false; main.querySelector('#usage-agreement-continue').click(); await tick();
      check('explicit acceptance saves its version and opens onboarding without completing setup', settings.usageAgreementVersion === 1 && settings.onboardingCompleted === false && !!main.querySelector('[data-model-action=local]'));
      welcome.render(settings);
      check('accepted agreement does not repeat when the guide is reopened', !main.querySelector('#usage-agreement-heading'));
      welcome.openGuide();
      main.id = 'workspace';
      const pickLanguage = async value => {
        const select = main.querySelector('.interface-language select');
        select.value = value;
        select.dispatchEvent(new Event('change'));
        await tick();
      };
      settings.usageAgreementVersion = 0;
      welcome.render(settings);
      await pickLanguage('ar');
      check('Arabic is saved before consent without accepting it', settings.interfaceLanguage === 'ar' && settings.usageAgreementVersion === 0);
      check('Arabic agreement translates and uses right-to-left layout', main.dir === 'rtl' && document.documentElement.lang === 'ar' && main.querySelector('#usage-agreement-heading').textContent === 'قبل استخدام المساعد');
      fail = true;
      await pickLanguage('es');
      check('language save errors leave the previous language in use', settings.interfaceLanguage === 'ar' && main.querySelector('select').value === 'ar');
      fail = false;
      await pickLanguage('es');
      check('Spanish switches the existing agreement back to left-to-right', main.dir === 'ltr' && main.querySelector('#usage-agreement-heading').textContent === 'Antes de usar el asistente');
      for (const [locale, heading] of [
        ['hi', 'सहायक इस्तेमाल करने से पहले'], ['ja', 'アシスタントを使う前に'],
        ['ko', '어시스턴트를 사용하기 전에'], ['zh-CN', '使用助手之前'],
      ]) {
        await pickLanguage(locale);
        check(locale + ' translates consent before accepting it', settings.interfaceLanguage === locale &&
          document.documentElement.lang === locale && main.dir === 'ltr' && settings.usageAgreementVersion === 0 &&
          main.querySelector('#usage-agreement-heading').textContent === heading);
      }
      await pickLanguage('es');
      settings.usageAgreementVersion = 1;
      welcome.render(settings);
      await tick();
      check('language survives remount and translates account and download choices', main.querySelector('select').value === 'es' && main.querySelector('[data-model-action=codex-cli]').textContent === 'Iniciar sesión con ChatGPT');
      await pickLanguage('en');
      check('switching back restores the English copy', main.querySelector('h1').textContent === 'Choose your assistant' && main.querySelector('[data-model-action=codex-cli]').textContent === 'Sign in with ChatGPT');
      check('guide remounts without renderer errors', rendererErrors.length === 0);
      return results;
    })()`);
    results.forEach(name => console.log('PASS ' + name));
    await win.webContents.insertCSS(fs.readFileSync(path.join(__dirname, '../src/renderer/shell/styles.css'), 'utf8'));
    const divider = await win.webContents.executeJavaScript(`(() => {
      const chrome = document.documentElement;
      chrome.classList.add('browser-window', 'assistant-attached');
      const resizer = document.createElement('div');
      resizer.id = 'sidebar-resizer';
      resizer.classList.add('dragging');
      document.body.append(resizer);
      const shownDuringBrowsing = getComputedStyle(resizer).display === 'block';
      chrome.classList.add('workspace-open');
      const hiddenDuringSetup = getComputedStyle(resizer).display === 'none';
      chrome.classList.remove('workspace-open', 'assistant-attached', 'browser-window');
      resizer.remove();
      return shownDuringBrowsing && hiddenDuringSetup;
    })()`);
    if (!divider) throw Error('Assistant divider must appear only while browsing');
    console.log('PASS assistant divider stays hidden over full-width setup');
    await win.webContents.executeJavaScript(`document.querySelector('main').className = 'welcome'; document.querySelector('main').style.height = '100vh';`);
    for (const locale of ['en', 'es', 'ar', 'hi', 'ja', 'ko', 'zh-CN']) {
      await win.webContents.executeJavaScript(`(async () => {
        const picker = document.querySelector('.interface-language select');
        picker.value = '${locale}';
        picker.dispatchEvent(new Event('change'));
        await new Promise(resolve => setTimeout(resolve, 20));
      })()`);
      for (const width of [320, 420, 900, 1280]) {
        win.setContentSize(width, 700);
        for (const theme of ['light', 'dark']) {
          await win.webContents.executeJavaScript(`document.documentElement.dataset.theme = '${theme}'`);
          const fits = await win.webContents.executeJavaScript(`(async () => {
            document.querySelector('#guide-tab-0').click();
            const root = document.querySelector('main');
            root.querySelector('.guide-tour').open = false;
            await new Promise(resolve => setTimeout(resolve, 20));
            root.querySelector('[data-model-action=skip]').scrollIntoView({ block: 'center' });
            const skip = root.querySelector('[data-model-action=skip]').getBoundingClientRect();
            return root.scrollWidth <= root.clientWidth && skip.bottom <= innerHeight && skip.top >= 0;
          })()`);
          if (!fits) throw Error('Welcome layout overflow: ' + locale + ' ' + width + ' ' + theme);
          console.log('PASS welcome fits and skip is reachable: ' + locale + ' ' + width + ' ' + theme);
          await win.webContents.executeJavaScript(`document.querySelector('.guide-tour').open = true; new Promise(resolve => setTimeout(resolve, 20))`);
          for (const step of [0,1,2]) {
            const fitsPanel = await win.webContents.executeJavaScript(`(() => {
              document.querySelector('[data-guide-step="${step}"]').click();
              const root = document.querySelector('main');
              const panels = [...document.querySelectorAll('.guide-panel')];
              const needsVerticalScroll = root.scrollHeight > root.clientHeight + 1;
              return { fits: root.scrollWidth <= root.clientWidth && panels.filter(panel => !panel.hidden).length === 1
                && (innerWidth < 900 || !needsVerticalScroll), scrollHeight: root.scrollHeight, height: root.clientHeight };
            })()`);
            if (!fitsPanel.fits) throw Error('Guide section overflow: ' + step + ' ' + locale + ' ' + width + ' ' + theme + ' ' + JSON.stringify(fitsPanel));
          }
          console.log('PASS all guide sections fit: ' + locale + ' ' + width + ' ' + theme);

        }
      }
    }
  } finally { win.destroy(); }
}
main().then(() => app.exit(0), err => { console.error(err); app.exit(1); });
