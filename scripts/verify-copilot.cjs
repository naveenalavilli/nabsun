const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app } = require('electron');
const { build } = require('esbuild');

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nabsun-copilot-test-'));
  app.setPath('userData', dir);
  await app.whenReady();
  const bundle = await build({
    entryPoints: [path.join(__dirname, '../src/main/ai/providers/copilot.ts')],
    write: false, bundle: true, platform: 'node', format: 'cjs',
    external: ['electron', '@microsoft/copilot-sdk'],
  });
  const fixture = { exports: {} };
  new Function('module', 'require', bundle.outputFiles[0].text)(fixture, require);
  const { CopilotProvider, copilotPrompt, copilotSessionOptions, copilotSignInFailure, createCopilotClient, isCopilotDeviceUrl } = fixture.exports;
  assert.match(copilotSignInFailure('tenant-denied'), /administrator/);
  assert.match(copilotSignInFailure('secure-storage-required'), /credential store/);
  assert.match(copilotSignInFailure('expired'), /new code/);
  assert.match(copilotSignInFailure('runtime'), /couldn’t start/);
  assert.ok(isCopilotDeviceUrl('https://github.com/login/device'));
  assert.ok(isCopilotDeviceUrl('https://company.ghe.com/login/device'));
  for (const url of ['http://github.com/login/device', 'https://company.ghe.com.example.com/login/device',
    'https://ghe.com/login/device', 'https://name@github.com/login/device', 'https://github.com/other']) {
    assert.equal(isCopilotDeviceUrl(url), false, url);
  }
  const image = { mediaType: 'image/png', data: 'fixture-screenshot-base64' };
  const prompt = copilotPrompt({ system: '', messages: [{ role: 'user', content: [
    { type: 'image', ...image },
    { type: 'tool_result', toolUseId: 'fixture', content: 'Page result', images: [image] },
  ] }] });
  assert.match(prompt, /Page result/);
  assert.doesNotMatch(prompt, /base64|images/);
  assert.throws(() => copilotPrompt({ system: 'x'.repeat(600_000), messages: [] }), /too large/);
  const provider = new CopilotProvider(dir, () => {});
  assert.equal((await provider.status()).connected, false);
  await assert.rejects(provider.stream({}).next(), /Not logged in/);

  const events = [];
  let completeSignIn;
  let codeReady;
  const ready = new Promise(resolve => { codeReady = resolve; });
  const signIn = new CopilotProvider(dir, event => {
    events.push(event);
    if (event.code) codeReady();
  });
  let cancels = 0;
  const completion = new Promise(resolve => { completeSignIn = resolve; });
  const fixtureSession = {
    on: () => () => {},
    abort: async () => {},
    rpc: { account: { setActive: async () => {} } },
    sendAndWait: async () => undefined,
    disconnect: async () => {},
  };
  signIn.client = Promise.resolve({
    rpc: { account: { authenticate: {
      begin: async () => ({ flowId: 'fixture' }),
      advance: async () => events.some(event => event.code) ? completion
        : { kind: 'device-code', verificationUri: 'https://company.ghe.com/login/device', userCode: 'TEST-CODE' },
      cancel: async () => { cancels++; },
    } } },
    createSession: async () => fixtureSession,
    deleteSession: async () => {},
  });
  const login = signIn.login();
  await ready;
  await signIn.login();
  assert.equal(events.filter(event => event.code === 'TEST-CODE').length, 2);
  completeSignIn({ kind: 'completed', account: { accountId: 'fixture-account', supportsInference: true } });
  await login;
  assert.equal(events.at(-1).ok, true);
  assert.equal(cancels, 0, 'completed sign-in must not be cancelled');
  const originalClient = await signIn.client;
  signIn.client = Promise.resolve({
    ...originalClient,
    createSession: async () => ({
      ...fixtureSession,
      rpc: {
        account: { setActive: async ({ accountId }) => assert.equal(accountId, 'fixture-account') },
        model: { list: async () => ({ list: [
          { id: 'allowed-model', name: 'Allowed Model' },
          { id: 'blocked-model', name: 'Blocked Model', policy: { state: 'disabled' } },
          { id: 'background-model', name: 'Background Model', utility: true },
        ] }) },
      },
    }),
  });
  assert.deepEqual(await signIn.modelChoices(), [{ id: 'allowed-model', name: 'Allowed Model' }]);
  let rolledBackAccount;
  signIn.client = Promise.resolve({
    rpc: { account: {
      logout: async ({ accountId }) => { rolledBackAccount = accountId; },
      authenticate: {
        ...originalClient.rpc.account.authenticate,
        advance: async () => {
          signIn.cancel();
          return { kind: 'completed', account: { accountId: 'replacement-account', supportsInference: true } };
        },
      },
    } },
  });
  await signIn.login();
  assert.equal(rolledBackAccount, 'replacement-account');
  assert.equal(fs.readFileSync(path.join(dir, 'nabsun-account'), 'utf8'), 'fixture-account');
  assert.equal(events.at(-1).message, 'Connection cancelled.');
  signIn.client = new Promise(() => {});
  assert.equal((await signIn.status()).connected, false, 'hung runtime must not block status');
  signIn.client = Promise.resolve(originalClient);
  const actionOnlyTurn = [];
  for await (const event of signIn.stream({
    model: '', system: '', tools: [], messages: [], signal: new AbortController().signal,
  })) actionOnlyTurn.push(event);
  assert.deepEqual(actionOnlyTurn, [{ type: 'stop', reason: 'end_turn' }]);
  let imageOptions;
  let vision = true;
  signIn.client = Promise.resolve({
    ...originalClient,
    createSession: async () => ({
      ...fixtureSession,
      rpc: { ...fixtureSession.rpc, model: {
        getCurrent: async () => ({ modelId: 'fixture-model' }),
        list: async () => ({ list: [{ id: 'fixture-model', capabilities: { supports: { vision } } }] }),
      } },
      sendAndWait: async options => { imageOptions = options; },
    }),
  });
  const imageRequest = {
    model: '', system: '', tools: [], messages: [{ role: 'user', content: [{ type: 'image', ...image }] }],
    signal: new AbortController().signal,
  };
  for await (const _event of signIn.stream(imageRequest)) { /* drain turn */ }
  assert.deepEqual(imageOptions.attachments, [{ type: 'blob', data: image.data, mimeType: image.mediaType }]);
  assert.doesNotMatch(imageOptions.prompt, /base64/);
  vision = false;
  imageOptions = undefined;
  await assert.rejects(signIn.stream(imageRequest).next(), /could not confirm image support/);
  assert.equal(imageOptions, undefined);
  let onMessage;
  let finishReply;
  const finalReply = { data: { messageId: 'final', content: 'Done.' } };
  signIn.client = Promise.resolve({
    ...originalClient,
    createSession: async () => ({
      ...fixtureSession,
      on: (name, listener) => {
        if (name === 'assistant.message') onMessage = listener;
        return () => {};
      },
      sendAndWait: () => new Promise(resolve => {
        finishReply = resolve;
        onMessage({ data: { messageId: 'first', content: 'I’ll check the page.' } });
      }),
    }),
  });
  const reply = signIn.stream({ model: '', system: '', tools: [], messages: [], signal: new AbortController().signal });
  assert.deepEqual((await reply.next()).value, { type: 'text', delta: 'I’ll check the page.' });
  onMessage(finalReply);
  finishReply(finalReply);
  assert.deepEqual((await reply.next()).value, { type: 'text', delta: '\n\nDone.' });
  assert.deepEqual((await reply.next()).value, { type: 'stop', reason: 'end_turn' });
  assert.equal((await reply.next()).done, true);
  const sdkError = new Error('SDK operation was cancelled');
  for (const during of ['create', 'send']) {
    const stop = new AbortController();
    const rejectAfterStop = async () => {
      stop.abort();
      throw sdkError;
    };
    signIn.client = Promise.resolve({
      createSession: during === 'create' ? rejectAfterStop
        : async () => ({ ...fixtureSession, sendAndWait: rejectAfterStop }),
      deleteSession: async () => {},
    });
    await assert.rejects(signIn.stream({
      model: '', system: '', tools: [], messages: [], signal: stop.signal,
    }).next(), error => during === 'create' ? error === sdkError : error === stop.signal.reason);
  }
  console.log('PASS sign-in replay, completed auth, empty replies, cancellation, enterprise URL checks and prompt sanitizing');

  const packaged = process.argv.find(arg => arg.startsWith('--packaged='));
  let client;
  if (packaged) {
    const archive = path.join(path.resolve(packaged.slice('--packaged='.length)), 'app.asar');
    assert.ok(fs.existsSync(archive), 'packaged app.asar exists');
    client = await createCopilotClient(dir, path.dirname(archive));
  } else {
    client = await createCopilotClient(dir);
  }
  const controller = new AbortController();
  const calls = [];
  try {
    const session = await client.createSession(copilotSessionOptions(dir, {
      model: '', system: 'Test only', signal: controller.signal,
      tools: [{name:'ask_user', description:'A test tool', inputSchema:{type:'object'}}],
      callHostTool: async (name, input) => { calls.push({name, input}); return 'fixture result'; },
    }));
    await session.rpc.tools.initializeAndValidate();
    const metadata = await session.rpc.tools.getCurrentMetadata();
    assert.deepEqual(metadata.tools.map(tool => tool.name), ['ask_user']);
    const result = await session.rpc.tools.execute({ name:'ask_user', arguments:{ value:42 } });
    assert.match(JSON.stringify(result), /fixture result/);
    assert.deepEqual(calls, [{ name:'ask_user', input:{ value:42 } }]);
    await session.disconnect();
    await client.deleteSession(session.sessionId);
    console.log(`PASS ${packaged ? 'Packaged' : 'Development'} Copilot runtime exposes only Nabsun tools and calls the host adapter`);
  } finally { await client.stop(); }
}
main().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
