/**
 * Exercises the embedded model end to end: spawn llama.cpp, load the bundled
 * weights, and get a real tool call back through the provider.
 *
 * This is the check that would have caught "it builds, ships, and answers
 * nothing useful". A local model is only worth defaulting to if it can drive
 * the browser's tools, so that is what is asserted — not merely that a server
 * starts and returns prose.
 *
 * It runs real inference on CPU. A fresh clone can skip missing weights.
 * Release CI fetches both models and requires them to pass.
 *
 *   node dist/test/local-harness.js
 */
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:http';
import { estimateTokens, fitToContext as fitForTest, shapeRequest } from '../main/ai/agent';
import { LocalProvider, bundledPaths, normalizeLocalOutput, stopLocalEngine } from '../main/ai/providers/local';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { systemPrompt } from '../main/ai/prompt';
import { DEFAULT_SETTINGS } from '../main/store';
import { browserTools } from '../main/ai/tools/browser';
import type { Tool } from '../main/ai/tools/types';
import { tabTools, webTools, memoryTools } from '../main/ai/tools/workspace';
import type { StreamEvent, StreamRequest } from '../main/ai/provider';
import type { ToolSpec } from '../shared/types';
import { LOCAL_MODELS } from '../shared/localModel';

/** A Tool is a ToolSpec plus its handler; the provider only needs the spec. */
const toSpec = (t: Tool): ToolSpec => ({
  name: t.name,
  description: t.description,
  inputSchema: t.inputSchema,
  risk: t.risk,
  source: t.source,
});

let failures = 0;
function check(name: string, ok: boolean, detail?: string) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      ${detail}`}`);
  if (!ok) failures++;
}
function skip(name: string, why: string) {
  console.log(`SKIP  ${name}\n      ${why}`);
}

const TOOLS: ToolSpec[] = [
  {
    name: 'tab_open',
    description: 'Open a URL in a new browser tab.',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: 'The URL to open' } },
      required: ['url'],
      additionalProperties: false,
    },
    risk: 'write',
    source: 'tabs',
  },
];

async function verifyBrowserTool(provider: LocalProvider, model: string) {
  const events: StreamEvent[] = [];
  let modelChangeBlocked = false;
  for await (const event of provider.stream({
    model,
    system: 'You operate a web browser. Use the tools you are given.',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Open https://example.com in a new tab. Use the tool.' }] }],
    tools: TOOLS,
    maxTokens: 256,
    thinking: false,
    signal: AbortSignal.timeout(180_000),
    conversationKey: 'local-check',
  })) {
    events.push(event);
    if (events.length === 1) {
      await assert.rejects(provider.changeModel(async () => {
        assert.fail('An active local request allowed a model change');
      }), error => {
        modelChangeBlocked = error instanceof Error && /Wait for the current Local AI task/.test(error.message);
        return modelChangeBlocked;
      });
    }
  }
  const calls = events.filter(event => event.type === 'tool_use');
  const input = calls.find(call => call.name === 'tab_open')?.input;
  const url = input && typeof input === 'object' && 'url' in input && typeof input.url === 'string'
    ? URL.parse(input.url) : null;
  check(`${model} prevents changing models during a direct request`, modelChangeBlocked);
  check(`${model} calls the browser tool with the requested URL`,
    url?.href === new URL('https://example.com').href,
    JSON.stringify(calls.length ? calls : events));
  check(`${model} reports prompt processing before the browser action`,
    events.some(event => event.type === 'prompt_progress' && event.percent > 0));
  check(`${model} ends the tool turn with a stop event`, events.at(-1)?.type === 'stop');
}

async function waitFor<T>(read: () => T | undefined | null, timeout: number): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = read();
    if (value) return value;
    await delay(20);
  }
  throw new Error('Timed out waiting for the local engine fixture.');
}

async function verifyReplyWatchdog() {
  const received = new Set<string>();
  const requestsWithProgress = new Set<string>();
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const { model, return_progress } = JSON.parse(body) as { model: string; return_progress?: boolean };
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.flushHeaders();
    received.add(model);
    if (return_progress) requestsWithProgress.add(model);
    if (model !== 'ongoing reply' && model !== 'stalled prefill') return;

    const sendProgress = (processed: number) => response.write('data: ' + JSON.stringify({
      choices: [{ delta: {} }], prompt_progress: { processed, total: 8 },
    }) + '\n\n');
    sendProgress(1);
    let processed = 1;
    const timer = setInterval(() => {
      if (model === 'ongoing reply') processed++;
      sendProgress(processed);
      if (processed === 8) {
        response.end('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Yes' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
      }
    }, 500);
    response.once('close', () => clearInterval(timer));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const provider = new LocalProvider(() => ({ serverPath: '', modelPath: '' }), () => DEFAULT_SETTINGS.localModel, 3_000);
  Reflect.set(provider, 'port', (server.address() as { port: number }).port);
  Reflect.set(provider, 'server', new EventEmitter());
  const prepare = mock.method(provider, 'prepare', async () => {});
  const stopped = mock.method(provider, 'stop', () => {
    Reflect.set(provider, 'server', null);
    Reflect.set(provider, 'stalledServer', null);
  });
  const release = provider.holdConfiguration();
  const request: StreamRequest = {
    model: 'no response', messages: [{ role: 'user', content: [{ type: 'text', text: 'Test' }] }],
    system: '', tools: [], maxTokens: 8, thinking: false, signal: AbortSignal.timeout(15_000),
  };
  const collect = async (req: StreamRequest) => {
    const events: StreamEvent[] = [];
    for await (const event of provider.stream(req)) events.push(event);
    return events;
  };
  try {
    const expiry = assert.rejects(collect(request), /Local AI stopped responding/).then(() => {
      assert.ok(received.has(request.model), 'the request reached the server before its reply stalled');
      assert.equal(stopped.mock.callCount(), 0, 'a stalled reply must not shut down another request');
    });
    const duplicate = assert.rejects(collect({ ...request, model: 'stalled prefill' }), /Local AI stopped responding/);
    const [, , ongoing] = await Promise.all([expiry, duplicate, collect({ ...request, model: 'ongoing reply' })]);
    assert.ok(requestsWithProgress.has('ongoing reply'), 'the engine is asked to report prompt progress');
    assert.deepEqual(ongoing.filter(event => event.type === 'prompt_progress').map(event => event.percent),
      [12, 25, 37, 50, 62, 75, 87, 100]);
    assert.deepEqual(ongoing.at(-1), { type: 'stop', reason: 'end_turn' });
    assert.equal(stopped.mock.callCount(), 0, 'a held configuration must remain available until released');
    release();
    assert.equal(stopped.mock.callCount(), 1, 'the stalled engine is recycled once all work finishes');

    const controller = new AbortController();
    const pending = assert.rejects(collect({ ...request, model: 'cancelled reply', signal: controller.signal }), /User pressed Stop/);
    await Promise.all([pending, waitFor(() => received.has('cancelled reply'), 2_000).then(() => {
      controller.abort(new Error('User pressed Stop'));
    })]);
    console.log('PASS Local AI reports prompt progress, aborts silent or stuck streams, and preserves other work and cancellation');
  } finally {
    release();
    prepare.mock.restore();
    stopped.mock.restore();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

async function verifyEngineStop() {
  if (process.platform === 'win32') {
    const signals: string[] = [];
    const child = Object.assign(new EventEmitter(), {
      exitCode: null, signalCode: null,
      kill(signal: string) { signals.push(signal); },
    });
    stopLocalEngine(child as unknown as ChildProcess, 25);
    await delay(75);
    assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
    child.emit('exit');
    signals.length = 0;
    stopLocalEngine(child as unknown as ChildProcess, 25);
    child.emit('exit');
    await delay(75);
    assert.deepEqual(signals, ['SIGTERM']);
  } else {
    const child = spawn(process.execPath, ['-e', `
      process.on('SIGTERM', () => {});
      setInterval(() => {}, 60_000);
      process.stdout.write('ready');
    `], { stdio: ['ignore', 'pipe', 'ignore'] });
    try {
      await once(child.stdout!, 'data', { signal: AbortSignal.timeout(10_000) });
      const exited = once(child, 'exit', { signal: AbortSignal.timeout(10_000) });
      stopLocalEngine(child, 50);
      assert.deepEqual(await exited, [null, 'SIGKILL']);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  }
  console.log('PASS engine shutdown escalates when SIGTERM is ignored');
}

async function verifyWarmup(provider: LocalProvider) {
  const child = () => Reflect.get(provider, 'server') as ChildProcess | null;
  const callbacks: Array<() => void> = [];
  const schedule = globalThis.setTimeout;
  const timers = mock.method(globalThis, 'setTimeout', (callback: () => void, timeout?: number, ...args: unknown[]) => {
    if (timeout === 45_000) callbacks.push(callback);
    return schedule(callback, timeout, ...args);
  });
  try {
    provider.warmUp();
    const abandonedStartup = Reflect.get(provider, 'starting');
    provider.stop();
    provider.warmUp();
    assert.notEqual(Reflect.get(provider, 'starting'), abandonedStartup, 'typing immediately replaces an aborted startup');
    assert.equal(callbacks.length, 0, 'loading the model does not count as idle');
    const first = await waitFor(() => callbacks[0], 120_000);
    const firstChild = await waitFor(child, 5_000);
    provider.warmUp();
    assert.equal(callbacks.length, 2, 'continued typing refreshes the warm server');
    first();
    assert.equal(child(), firstChild, 'a superseded timer must not stop the engine');

    const expired = once(firstChild, 'exit', { signal: AbortSignal.timeout(10_000) });
    firstChild.kill();
    await expired;
    provider.warmUp();
    await waitFor(() => callbacks[2], 120_000);
    const replacement = await waitFor(child, 5_000);
    callbacks[1]();
    assert.equal(child(), replacement, 'an exited engine must not leave a timer that stops its replacement');
    await provider.prepare(AbortSignal.timeout(10_000));
    callbacks[2]();
    assert.equal(child(), replacement, 'the first real request takes ownership from the warm-up timer');
    console.log('PASS warm-up waits for readiness, stays ready during typing, and ignores old timers');
  } finally {
    timers.mock.restore();
  }
}

async function verifyFailedWarmup(paths: ReturnType<typeof bundledPaths>) {
  const provider = new LocalProvider(() => paths, () => ({ contextSize: 8192, threads: 0 }));
  const engine = provider as unknown as { start(): Promise<void> };
  const start = mock.method(engine, 'start', async () => { throw Error('Fixture engine failure'); });
  try {
    provider.warmUp();
    await assert.rejects(Reflect.get(provider, 'starting').promise, /Fixture engine failure/);
    provider.warmUp();
    assert.equal(start.mock.callCount(), 1, 'typing does not keep restarting a failed engine');
    await assert.rejects(provider.prepare(AbortSignal.timeout(2_000)), /Fixture engine failure/);
    assert.equal(start.mock.callCount(), 2, 'a submitted turn can retry and surface the real error');
    provider.shutdown();
    provider.warmUp();
    await assert.rejects(provider.prepare(AbortSignal.timeout(2_000)), /Local AI is still closing/);
    assert.equal(start.mock.callCount(), 2, 'quitting prevents queued warm-up and request starts');
  } finally { start.mock.restore(); }
}

async function verifyStartupSignalExit(provider: LocalProvider) {
  // Hold the health check while terminating this harness's engine so the
  // failure occurs during startup, even with weights cached in memory.
  const fetchHealth = mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  try {
    const signal = AbortSignal.timeout(10_000);
    await Promise.all([
      assert.rejects(provider.prepare(signal), /engine exited during startup/),
      waitFor(() => Reflect.get(provider, 'server') as ChildProcess | null, 5_000).then(child => child.kill('SIGTERM')),
    ]);
    console.log('PASS a signal-killed engine fails startup promptly');
  } finally {
    fetchHealth.mock.restore();
  }
}

async function main() {
  await verifyEngineStop();
  await verifyReplyWatchdog();
  async function* mockOutput(...events: StreamEvent[]) { yield* events; }
  const stop = { type: 'stop', reason: 'end_turn' } as const;
  const textSent: string[] = [];
  await assert.rejects(async () => {
    const malformed = mockOutput(
      { type: 'text', delta: '<tool_' },
      { type: 'text', delta: 'call>{"name":"tab_open","arguments":{}}</tool_call>' },
      stop,
    );
    for await (const event of normalizeLocalOutput(malformed, TOOLS)) {
      if (event.type === 'text') textSent.push(event.delta);
    }
  }, /Local AI could not finish answering/);
  assert.deepEqual(textSent, []);
  const normalReply = { type: 'text', delta: 'Here is the answer.' } as const;
  const toolMetadata = { type: 'text', delta: '{"status":"ready","tool_calls":[]}' } as const;
  const nestedExample = { type: 'text', delta: '{"examples":[{"name":"tab_open","arguments":{}}]}' } as const;
  const toolCallJson = { type: 'text', delta: '{"name":"tab_open","arguments":{}}' } as const;
  const toolCall = { type: 'tool_use', id: '1', name: 'tab_open', input: {} } as const;
  await assert.rejects(async () => {
    for await (const _event of normalizeLocalOutput(mockOutput(toolCallJson, stop), TOOLS)) {}
  }, /Local AI could not finish answering/);
  for (const expected of [[normalReply, stop], [toolMetadata, stop], [nestedExample, stop], [toolCall, stop]]) {
    const actual: StreamEvent[] = [];
    for await (const event of normalizeLocalOutput(mockOutput(...expected), TOOLS)) actual.push(event);
    assert.deepEqual(actual, expected);
  }
  const dataReply: StreamEvent[] = [];
  for await (const event of normalizeLocalOutput(mockOutput(toolCallJson, stop), [])) dataReply.push(event);
  assert.deepEqual(dataReply, [toolCallJson, stop]);
  console.log('PASS local replies reject raw tool syntax and preserve ordinary replies and structured tool calls');
  const repoRoot = path.join(__dirname, '..', '..');
  const paths = bundledPaths(null, repoRoot);

  // The shipped default, not a smaller one convenient for a test: the point of
  // this harness is whether the configuration users actually get works.
  const options = { contextSize: DEFAULT_SETTINGS.localModel.contextSize, threads: DEFAULT_SETTINGS.localModel.threads };
  const provider = new LocalProvider(() => paths, () => options);

  if (!provider.installed) {
    // A skip is right on a developer's machine and wrong in CI, where the
    // whole point is to exercise the shipped default. Setting this turns the
    // skip into a failure, so a run cannot go green having tested nothing.
    if (process.env.NABSUN_REQUIRE_LOCAL === '1') {
      check(
        'the embedded model is present (NABSUN_REQUIRE_LOCAL=1)',
        false,
        'weights absent; `npm run fetch:model` did not produce them',
      );
      process.exit(1);
    }
    skip('the embedded model answers', 'weights not present — run `npm run fetch:model`');
    return;
  }

  check('the bundled engine is found', provider.binaryPath !== null, String(provider.binaryPath));
  check('the bundled weights are found', provider.modelPath !== null, String(provider.modelPath));
  const releaseBeforeStartup = provider.holdConfiguration();
  options.contextSize /= 2;
  assert.equal(provider.pendingRestart.length, 0, 'a held configuration does not imply a running engine');
  releaseBeforeStartup();
  options.contextSize = DEFAULT_SETTINGS.localModel.contextSize;

  const models = await provider.listModels();
  check('the loaded model reports a name', models.length === 1, JSON.stringify(models));
  check(
    'vision is reported as unsupported, since this is a text model',
    provider.supportsVision() === false,
  );

  try {
    await verifyFailedWarmup(paths);
    await verifyStartupSignalExit(provider);
    await verifyWarmup(provider);
    const installedModel = paths.modelPath;
    paths.modelPath = `${installedModel}.not-installed`;
    const releaseBatch = provider.holdConfiguration();
    paths.modelPath = installedModel;
    try {
      await provider.prepare(AbortSignal.timeout(10_000));
      assert.equal(provider.pendingRestart.length, 0, 'a batch started during a download can use the installed model');
    } finally { releaseBatch(); }
    const started = Date.now();
    await verifyBrowserTool(provider, models[0]);
    console.log(`      warm Qwen tool turn took ${((Date.now() - started) / 1000).toFixed(1)}s on CPU`);
  } catch (err) {
    check('the local model produced a turn', false, err instanceof Error ? err.message : String(err));
    provider.stop();
    process.exit(1);
  }
  // The server is reused across turns; a second call must not restart it.
  const running = Reflect.get(provider, 'server');
  const release = provider.holdConfiguration();
  options.contextSize /= 2;
  await assert.rejects(provider.changeModel(async () => {}), /Wait for the current Local AI task/);
  for await (const _e of provider.stream({
    model: models[0] ?? '',
    system: 'Answer in one word.',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Say OK.' }] }],
    tools: [],
    maxTokens: 16,
    thinking: false,
    signal: new AbortController().signal,
    conversationKey: 'local-check',
  })) {
    void _e;
  }
  check(
    'a context edit between requests keeps the same engine and context for the active task',
    Boolean(running && Reflect.get(provider, 'server') === running && provider.contextTokens === DEFAULT_SETTINGS.localModel.contextSize),
  );
  release();
  options.contextSize = DEFAULT_SETTINGS.localModel.contextSize;

  // --- the default experience, not a one-tool smoke test --------------------
  // The full catalogue plus an ordinary page snapshot was rejected outright —
  // 8,920 tokens into an 8,192-token window — so the default backend failed on
  // the default action while a single-tool check passed. The agent now fits the
  // request to the window; this proves it against the real server.
  const bigPage = `Search results\n${'Result item with a reasonably long description line. '.repeat(240)}`;
  const everyTool: ToolSpec[] = [
    ...browserTools().map(toSpec),
    ...tabTools().map(toSpec),
    ...webTools().map(toSpec),
    ...memoryTools().map(toSpec),
  ];
  // Shaped as the agent shapes it. Building the request by hand measured
  // something the app never sends — and on this backend the full catalogue plus
  // the long prompt genuinely does not fit, which is why the agent trims both.
  const shaped = shapeRequest({
    contextTokens: provider.contextTokens,
    tools: everyTool,
    vision: false,
  });
  console.log(
    `      catalogue: ${everyTool.length} tools -> ${shaped.tools.length} sent, page: ${bigPage.length} chars`,
  );

  const fitted = fitForTest(
    [
      { role: 'user', content: [{ type: 'text', text: 'What is on this page?' }] },
      { role: 'user', content: [{ type: 'text', text: bigPage }] },
    ],
    shaped.system,
    shaped.tools,
    provider.contextTokens,
  );

  let rejected: string | null = null;
  try {
    for await (const _e of provider.stream({
      model: models[0] ?? '',
      system: shaped.system,
      messages: fitted.messages,
      tools: shaped.tools,
      maxTokens: fitted.maxOutputTokens,
      thinking: false,
      signal: new AbortController().signal,
      conversationKey: 'local-context',
    })) {
      void _e;
    }
  } catch (err) {
    rejected = err instanceof Error ? err.message : String(err);
  }
  check(
    'a large page fits the local context window once shaped for it',
    rejected === null,
    String(rejected),
  );

  // A page far beyond the window: this one has to be cut down rather than
  // rejected, because the user asked about the page in front of them.
  const hugePage = 'Result row with a long description that keeps going. '.repeat(1200);
  const trimmedFit = fitForTest(
    [{ role: 'user', content: [{ type: 'text', text: hugePage }] }],
    shaped.system,
    shaped.tools,
    provider.contextTokens,
  );
  const serialised = JSON.stringify(trimmedFit.messages);
  check(
    'an observation past the window is trimmed rather than dropped or rejected',
    serialised.includes('trimmed to fit'),
    `${hugePage.length} chars in, ${serialised.length} out`,
  );
  check(
    'and the trimmed request is actually under the limit',
    estimateTokens(serialised) < provider.contextTokens,
    `~${estimateTokens(serialised)} tokens vs ${provider.contextTokens}`,
  );

  // The other half of fitting. Trimming can always shrink a page, so the case
  // that must be refused is the one no trimming can help: a window too small
  // for the tool schemas and system prompt themselves. It has to say so, rather
  // than sending a request for the server to reject.
  let refusal: string | null = null;
  try {
    fitForTest(
      [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      systemPrompt(),
      everyTool,
      2048,
    );
  } catch (err) {
    refusal = err instanceof Error ? err.message : String(err);
  }
  check(
    'a window too small for the tools themselves is refused, with a way out',
    refusal !== null && /Context size|larger model/i.test(refusal),
    String(refusal),
  );

  const stoppedTurn = new AbortController();
  const releasePrevious = provider.holdConfiguration(stoppedTurn.signal);
  const previous = provider.stream({
    model: models[0], system: 'Answer in one word.',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Say OK.' }] }],
    tools: [], maxTokens: 16, thinking: false, signal: stoppedTurn.signal,
  });
  await previous.next();
  paths.modelPath = path.join(path.dirname(paths.modelPath), LOCAL_MODELS.granite.file);
  options.contextSize /= 2;
  stoppedTurn.abort();
  if (provider.installed) {
    check('changing the model file leaves a restart pending while the previous model is loaded',
      provider.pendingRestart.includes('model file'));
    const releaseNext = provider.holdConfiguration();
    const parallelism = mock.method(os, 'availableParallelism', () => 8);
    try {
      await verifyBrowserTool(provider, LOCAL_MODELS.granite.name);
      check('the next idle request applies the new model file and context',
        provider.pendingRestart.length === 0 && provider.contextTokens === options.contextSize);
      const engine = Reflect.get(provider, 'server') as ChildProcess;
      const batchIndex = engine.spawnargs.indexOf('--threads-batch');
      check('Granite tunes prompt processing on Windows and Linux without changing generation threads',
        !engine.spawnargs.includes('--threads') && (process.platform === 'win32' || process.platform === 'linux'
          ? batchIndex >= 0 && engine.spawnargs[batchIndex + 1] === '6' : batchIndex === -1));
    } catch (error) {
      check('IBM Granite produced a tool turn', false, String(error));
    } finally {
      parallelism.mock.restore();
      releaseNext();
    }
  } else if (process.env.NABSUN_REQUIRE_LOCAL === '1') {
    check('Granite weights are present', false, 'Run npm run fetch:model -- --all-models');
  } else {
    skip('Granite calls a browser tool', 'Run npm run fetch:model -- --all-models');
  }
  await previous.return(undefined);
  releasePrevious();
  const loadedEngine = Reflect.get(provider, 'server');
  await provider.changeModel(release => release(path.join(path.dirname(paths.modelPath), 'unloaded-managed-copy.gguf')));
  assert.equal(Reflect.get(provider, 'server'), loadedEngine, 'removal of an unused model keeps the loaded engine');
  const releaseActiveTask = provider.holdConfiguration();
  provider.updateSelection(false);
  assert.equal(Reflect.get(provider, 'server'), loadedEngine, 'changing assistants lets active tasks finish');
  releaseActiveTask();
  assert.equal(Reflect.get(provider, 'server'), null, 'switching assistants unloads the idle engine');
  console.log('PASS model removal preserves an unrelated engine and switching assistants unloads it when idle');
  await provider.changeModel(release => release());
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
  process.exit(failures ? 1 : 0);
}

void main();
