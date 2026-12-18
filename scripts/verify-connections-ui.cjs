const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const { build } = require('esbuild');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nabsun-connect-ui-'));
app.setPath('userData', profile);

async function main() {
  const bundle = await build({
    entryPoints: [path.join(__dirname, '../src/renderer/shell/extensions.ts')],
    bundle: true, write: false, format: 'iife', globalName: 'ConnectionUI', platform: 'browser',
  });
  await app.whenReady();
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  try {
    await win.loadURL('data:text/html,<div id="assistants-body"></div><div id="extensions-body"></div>');
    const results = await win.webContents.executeJavaScript(`(async () => {
      ${bundle.outputFiles[0].text}
      const results = [];
      const check = (name, ok) => { if (!ok) throw Error(name); results.push(name); };
      const listeners = [], tabs = [], calls = [];
      let connected = false, active = false, changed = 0;
      let tabOptions;
      window.nabsun = {
        accounts: {
          onEvent: cb => { listeners.push(cb); return () => {}; },
          status: async id => ({ provider: id, supported: true, connected: id === 'codex-cli' && connected, detail: '' }),
          connect: (id, mode) => calls.push({id,mode}),
          cancel: id => listeners.forEach(cb => cb({provider:id,done:true,ok:false,message:'Connection cancelled.'})),
          disconnect: async () => { connected = false; return {ok:true}; },
        },
        agentExtensions: { list: async () => ['codex-cli','claude-cli','copilot-cli'].map(id => ({
          id, name:id==='codex-cli'?'Codex':id==='claude-cli'?'Claude Code':'GitHub Copilot', publisher:id==='codex-cli'?'OpenAI':id==='claude-cli'?'Anthropic':'GitHub',
          kind:'cli', installed:connected, active:id==='codex-cli'&&active, summary:'Connect your account', capabilities:[],
        })) },
        extensions: { onChanged: () => {}, list: async () => [] },
        tabs: { create: async (url, options) => { tabOptions = options; return tabs.push(url); } },
      };
      let practiceStarts = 0;
      const view = new ConnectionUI.AssistantsView(() => changed++, undefined, undefined, async () => { practiceStarts++; });
      const browserView = new ConnectionUI.ExtensionsView();
      await view.render(); await view.render(); await browserView.render();
      const assistantsBody = document.querySelector('#assistants-body');
      const extensionsBody = document.querySelector('#extensions-body');
      const button = text => [...assistantsBody.querySelectorAll('button')].find(b => b.textContent === text);
      const browserButton = text => [...extensionsBody.querySelectorAll('button')].find(b => b.textContent === text);
      check('browser extensions are a separate surface with no assistant catalogue', extensionsBody.textContent.includes('Load unpacked extension') && !extensionsBody.textContent.includes('Codex') && !extensionsBody.textContent.includes('Claude'));
      const normalExtensionList = window.nabsun.extensions.list;
      window.nabsun.extensions.list = async () => { throw Error('Fixture extension failure'); };
      await browserView.render();
      check('browser extension load failure is local and retryable', !!browserButton('Try again') && !!button('Sign in with ChatGPT'));
      window.nabsun.extensions.list = normalExtensionList;
      browserButton('Try again').click(); await new Promise(r => setTimeout(r, 20));
      check('browser extension retry restores its own controls', !!browserButton('Load unpacked extension…'));
      check('account buttons use familiar sign-in names', button('Sign in with ChatGPT') && button('Sign in with Claude'));
      check('account cards omit documentation links', !button('Documentation'));
      check('setup does not show npm commands', !document.body.textContent.includes('npm'));
      check('repaint registers only one account listener', listeners.length === 1);
      button('Sign in with ChatGPT').click();
      check('Connect starts browser login', calls.length === 1 && calls[0].mode === 'browser');
      check('pending connection disables repeat clicks', button('Connecting...').disabled && button('Cancel'));
      const send = event => listeners.forEach(cb => cb({provider:'codex-cli',...event}));
      send({url:'https://auth.openai.com/oauth/authorize?state=fixture',message:'Finish sign-in'});
      await view.render();
      send({url:'https://auth.openai.com/oauth/authorize?state=fixture'});
      check('repaint and duplicate events open only one tab', tabs.length === 1);
      check('sign-in progress survives reopening panel', button('Open sign-in page') && button('Cancel'));
      button('Cancel').click();
      await new Promise(r => setTimeout(r, 20));
      check('cancel restores Connect', !!button('Sign in with ChatGPT'));
      button('Sign in with ChatGPT').click(); send({done:true,ok:false,error:'Fixture failure'});
      await new Promise(r => setTimeout(r, 20));
      check('failure shows Retry and keeps error visible', button('Retry connection') && document.body.textContent.includes('Fixture failure'));
      button('Retry connection').click(); connected = true; active = true; send({done:true,ok:true,message:'Connected and ready to use.'});
      await new Promise(r => setTimeout(r, 20));
      check('verified connection refreshes provider and offers sign-out', changed === 1 && button('Sign out') && !button('Sign in with ChatGPT'));
      check('successful sign-in names the connected account and offers practice', assistantsBody.textContent.includes('ChatGPT connected') && button('Try your first task'));
      button('Try your first task').click();
      await new Promise(r => setTimeout(r, 20));
      check('practice starts only after the user clicks', practiceStarts === 1);
      button('Sign out').click();
      check('sign-out does not offer a nonfunctional Cancel button', button('Signing out...')?.disabled && !button('Cancel'));
      await new Promise(r => setTimeout(r, 20));
      check('sign-out restores Connect', !!button('Sign in with ChatGPT'));
      connected = true; await view.render();
      check('external reconnection replaces stale Signed out text', !document.body.textContent.includes('Signed out'));
      connected = false; active = false;
      const normalStatus = window.nabsun.accounts.status;
      let releaseStatus;
      window.nabsun.accounts.status = id => id === 'codex-cli'
        ? new Promise(resolve => { releaseStatus = resolve; }) : normalStatus(id);
      assistantsBody.textContent = '';
      const slow = view.render();
      await new Promise(r => setTimeout(r, 20));
      check('slow Codex status does not hide the other assistant', !!button('Sign in with Claude'));
      releaseStatus({ provider:'codex-cli', supported:true, connected:false, detail:'Not connected' });
      await slow;
      window.nabsun.accounts.status = async () => { throw Error('Fixture status failure'); };
      await view.render();
      check('failed account status leaves Connect usable and reports the problem', button('Sign in with ChatGPT') && document.body.textContent.includes('Could not check this account'));
      window.nabsun.accounts.status = normalStatus;
      await view.render();
      let refuseTab = true;
      window.nabsun.tabs.create = async (url, options) => { if(refuseTab) throw Error('Fixture tab failure'); tabOptions = options; tabs.push(url); };
      button('Sign in with ChatGPT').click();
      send({url:'https://auth.openai.com/oauth/authorize?state=retry'});
      await new Promise(r => setTimeout(r, 20));
      check('failed sign-in tab offers recovery instead of an unhandled rejection', button('Open sign-in page') && document.body.textContent.includes('Could not open sign-in'));
      refuseTab = false; button('Open sign-in page').click();
      await new Promise(r => setTimeout(r, 20));
      check('opening sign-in successfully clears the tab error', !document.body.textContent.includes('Could not open sign-in'));
      button('Cancel').click(); await new Promise(r => setTimeout(r, 20));
      const normalList = window.nabsun.agentExtensions.list;
      window.nabsun.agentExtensions.list = async () => { throw Error('Fixture catalogue failure'); };
      await view.render();
      check('catalogue failure offers a retry', !!button('Try again'));
      window.nabsun.agentExtensions.list = normalList;
      button('Try again').click(); await new Promise(r => setTimeout(r, 20));
      check('catalogue retry restores assistant cards', !!button('Sign in with Claude'));
      const beforeCopilot = tabs.length;
      button('Sign in with GitHub Copilot').click();
      check('GitHub Copilot starts account sign-in', calls.at(-1).id === 'copilot-cli');
      listeners.forEach(cb => cb({provider:'copilot-cli',url:'https://github.com/login/device',code:'TEST-CODE'}));
      check('GitHub code stays visible until the user opens sign-in', tabs.length === beforeCopilot && button('Copy code') && assistantsBody.textContent.includes('TEST-CODE'));
      const githubLink = assistantsBody.querySelector('.assistants-github-link');
      check('GitHub sign-in link is visible with the code', githubLink?.getClientRects().length && githubLink.href === 'https://github.com/login/device');
      githubLink.click();
      await new Promise(r => setTimeout(r, 20));
      check('GitHub sign-in opens the device verification page in the background', tabs.at(-1) === githubLink.href && tabOptions?.background === true);
      check('GitHub code remains available after opening the tab', button('Copy code') && assistantsBody.textContent.includes('TEST-CODE') && assistantsBody.textContent.includes('switch to the GitHub tab'));
      button('Cancel').click();
      await new Promise(r => setTimeout(r, 20));
      const beforeClaude = tabs.length;
      button('Sign in with Claude').click();
      listeners.forEach(cb => cb({provider:'claude-cli',url:'https://claude.ai/oauth/authorize?state=fixture'}));
      check('Claude leaves the native browser launch alone and offers a Nabsun tab', tabs.length === beforeClaude && button('Open in Nabsun'));
      button('Open in Nabsun').click();
      check('Claude sign-in can be opened in Nabsun explicitly', tabs.length === beforeClaude + 1);
      listeners.forEach(cb => cb({provider:'claude-cli',done:true,ok:false}));
      await new Promise(r => setTimeout(r, 20));
      const repair = [...assistantsBody.querySelectorAll('.assistant-connection-card')].find(card => card.textContent.includes('Claude account'));
      const repairButton = [...repair.querySelectorAll('button')].find(b => b.textContent === 'Repair or update');
      check('native repair is available without a terminal command', !!repairButton);
      repairButton.click();
      check('repair uses the dedicated update flow and disables duplicate clicks', calls.at(-1).mode === 'repair' && button('Connecting...').disabled);
      listeners.forEach(cb => cb({provider:'claude-cli',done:true,ok:false,error:'Fixture update failure'}));
      await new Promise(r => setTimeout(r, 20));
      check('failed repair remains retryable', button('Retry connection') && button('Repair or update'));
      return results;
    })()`);
    for (const result of results) console.log('PASS ' + result);
    console.log('Connection UI checks passed: ' + results.length);
  } finally { win.destroy(); }
}
main().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
