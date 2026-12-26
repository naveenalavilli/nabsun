import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import OpenAI from 'openai';
import type { ProviderId } from '../../../shared/types';
import { LOCAL_MODEL, LOCAL_MODELS } from '../../../shared/localModel';
import type { Provider, StreamEvent, StreamRequest } from '../provider';
import { streamChatCompletions } from './openai';
import { stopWaiting } from '../interruption';

/** Where the local engine and weights live, whether bundled, managed, or custom. */
export interface LocalPaths {
  /** `llama-server` executable, or '' to fall back to the bundled location. */
  serverPath: string;
  /** `.gguf` weights; the caller resolves bundled or managed defaults. */
  modelPath: string;
  visionProjectorPath?: string;
}

export interface LocalOptions {
  /** Context window. Larger costs RAM; a page snapshot is the bulk of the input. */
  contextSize: number;
  /** 0 lets llama.cpp choose from the core count. */
  threads: number;
}

export const DEFAULT_LOCAL_OPTIONS: LocalOptions = { contextSize: 8192, threads: 0 };
const IDLE_WARMUP_MS = 45_000;
const ENGINE_STOP_GRACE_MS = 1_500;
const LOCAL_REPLY_IDLE_MS = 4 * 60_000;

/** Escalate only for this child, and cancel escalation once its process exits. */
export function stopLocalEngine(child: ChildProcess, graceMs = process.platform === 'win32' ? 0 : ENGINE_STOP_GRACE_MS): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (graceMs === 0) {
    child.kill('SIGKILL');
    return;
  }
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }, graceMs);
  timer.unref();
  const clear = () => {
    clearTimeout(timer);
    child.removeListener('exit', clear);
    child.removeListener('close', clear);
  };
  child.once('exit', clear);
  child.once('close', clear);
  child.kill('SIGTERM');
}

interface Startup {
  controller: AbortController;
  promise: Promise<void>;
  waiters: Set<RequestLifetime>;
  configuration: LocalConfiguration;
}

type LocalConfiguration = LocalPaths & LocalOptions;
type RequestLifetime = { signal?: AbortSignal };

function hasLiveRequests(requests: Iterable<RequestLifetime>): boolean {
  for (const request of requests) if (!request.signal?.aborted) return true;
  return false;
}

interface Warmup {
  key: string;
  timer?: NodeJS.Timeout;
}

/** The pinned default model filename; legacy builds may already bundle it. */
export const BUNDLED_MODEL_FILE = LOCAL_MODEL.file;

/**
 * Resolves the vendored engine and legacy bundled-model location.
 *
 * Packaged, they sit in `resources/vendor`, unpacked from the asar because a
 * child process cannot be spawned from inside an archive and llama.cpp memory
 * maps weights. Release builds now omit weights, but keeping this location
 * preserves older installations and source trees fetched with `npm run
 * fetch:model`.
 */
export function bundledPaths(resourcesPath: string | null, appRoot: string): LocalPaths {
  const vendor = resourcesPath
    ? path.join(resourcesPath, 'vendor')
    : path.join(appRoot, 'vendor');
  const exe = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  return {
    serverPath: path.join(vendor, 'llama', exe),
    modelPath: path.join(vendor, 'models', BUNDLED_MODEL_FILE),
  };
}

/**
 * Local AI: llama.cpp running in-process-adjacent, with no inference network.
 *
 * This is the default backend, and the reason is cost rather than capability.
 * Routing every trivial navigation step through a frontier model bills tokens
 * for "click the search box". The selectable local models can handle routine
 * tasks without sending the inference request to a third-party service.
 *
 * `llama-server` is spawned rather than linked: it speaks the OpenAI Chat
 * Completions wire format, tool calls included, so the entire adapter is the
 * shared streaming loop pointed at localhost. Linking a native addon would mean
 * an ABI-matched rebuild for every Electron bump, for no gain.
 *
 * The process starts while the user writes a draft or sends their first turn.
 * Subsequent requests reuse it so the model weights only need to load once.
 */
export class LocalProvider implements Provider {
  readonly id: ProviderId = 'local';
  readonly label = 'Local AI (on-device)';

  private server: ChildProcess | null = null;
  private stalledServer: ChildProcess | null = null;
  private serverClosed: Promise<void> | null = null;
  private port = 0;
  /**
   * Per-process bearer token for the loopback server.
   *
   * llama-server authenticates nothing by default, and `--no-webui` turns off
   * the UI, not the API. Without this, any other process on the machine — and
   * any origin whose request reaches it — can use the browser's inference
   * service, and a request carrying a foreign `Origin` was answered with that
   * origin reflected back. The token is regenerated per launch and never
   * leaves this process.
   */
  private readonly apiKey = randomBytes(24).toString('hex');
  private starting: Startup | null = null;
  private closing: { child: ChildProcess; done: Promise<void> } | null = null;
  private inFlight = new Set<RequestLifetime>();
  private changingModel = false;
  private shuttingDown = false;
  private selected = true;
  private holds = new Set<RequestLifetime>();
  private heldConfiguration: LocalConfiguration | null = null;
  private warmup: Warmup | null = null;
  private failedWarmupKey: string | null = null;
  /**
   * What the running process was actually started with.
   *
   * The configuration is read fresh on every access, so it is not a record of
   * what is in force — only this is.
   */
  private active: LocalConfiguration | null = null;
  constructor(
    private readonly getPaths: () => LocalPaths,
    private readonly getOptions: () => LocalOptions,
    private readonly replyIdleMs = LOCAL_REPLY_IDLE_MS,
  ) {}

  /**
   * The context the *running* server has, not the one currently configured.
   *
   * These diverge the moment someone edits the setting: the process is reused
   * and keeps whatever it was started with, so reading the configuration told
   * the agent it had 32,768 tokens while the server still enforced 8,192 — the
   * fitting logic would then build a request the server rejects, and could
   * restore the full tool catalogue on the strength of room that does not
   * exist. Before anything is running, the configured value is the honest
   * answer, because that is what the next start will use.
   */
  get contextTokens(): number {
    return this.active?.contextSize ?? this.requestConfiguration().contextSize;
  }

  /**
   * Settings that differ from what the running server was started with.
   *
   * The next task applies these changes once existing tasks finish.
   */
  get pendingRestart(): string[] {
    return this.configurationChanges(this.configured());
  }

  private configurationChanges(next: LocalConfiguration): string[] {
    const current = this.active;
    if (!current) return [];
    const changed: string[] = [];
    if (next.contextSize !== current.contextSize) changed.push('context size');
    if (next.threads !== current.threads) changed.push('threads');
    if (next.serverPath !== current.serverPath) changed.push('engine path');
    if (next.modelPath !== current.modelPath) changed.push('model file');
    if (next.visionProjectorPath !== current.visionProjectorPath) changed.push('image projector');
    return changed;
  }

  /** Both halves must be present; an engine with no weights is not usable. */
  get installed(): boolean {
    const { serverPath, modelPath } = this.resolved();
    return isFile(serverPath) && isFile(modelPath);
  }

  get binaryPath(): string | null {
    const { serverPath } = this.resolved();
    return serverPath && fs.existsSync(serverPath) ? serverPath : null;
  }

  get modelPath(): string | null {
    const { modelPath } = this.resolved();
    return modelPath && fs.existsSync(modelPath) ? modelPath : null;
  }

  private resolved(): LocalPaths {
    const paths = this.getPaths();
    return {
      ...paths,
      visionProjectorPath: paths.visionProjectorPath && isFile(paths.visionProjectorPath)
        ? paths.visionProjectorPath : undefined,
    };
  }

  private configured(): LocalConfiguration {
    const options = this.getOptions();
    return { ...this.resolved(), ...options, contextSize: Math.max(2048, options.contextSize) };
  }

  private requestConfiguration(): LocalConfiguration {
    return hasLiveRequests(this.holds) && this.heldConfiguration ? this.heldConfiguration : this.configured();
  }

  holdConfiguration(signal?: AbortSignal): () => void {
    signal?.throwIfAborted();
    if (this.shuttingDown) throw new Error('Local AI is still closing. Try again in a moment.');
    if (this.changingModel) throw new Error('Local AI is changing models. Try again in a moment.');
    if (!hasLiveRequests(this.holds) || !this.heldConfiguration) {
      const busy = hasLiveRequests(this.inFlight) || hasLiveRequests(this.starting?.waiters ?? []);
      const configuration = (busy ? this.active ?? this.starting?.configuration : undefined) ?? this.configured();
      // An idle batch may outlive the download that makes its model available.
      this.heldConfiguration = isFile(configuration.modelPath) ? configuration : null;
    }
    const hold = { signal };
    this.holds.add(hold);
    return () => {
      this.holds.delete(hold);
      if (!hasLiveRequests(this.holds)) this.heldConfiguration = null;
      this.unloadIfUnused();
    };
  }

  async listModels(): Promise<string[]> {
    // One model is loaded at a time; the name is cosmetic for a local server.
    const file = this.resolved().modelPath;
    return file ? [path.basename(file, '.gguf')] : [];
  }

  supportsVision(): boolean {
    const paths = this.active ?? this.requestConfiguration();
    return Boolean(paths.visionProjectorPath && isFile(paths.modelPath) && isFile(paths.visionProjectorPath));
  }

  async *stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
    // Let the first request apply pending settings before marking the server busy.
    const prepared = this.prepare(req.signal);
    const request = { signal: req.signal };
    this.inFlight.add(request);
    try {
      await prepared;
      req.signal.throwIfAborted();
      const client = new OpenAI({
        apiKey: this.apiKey,
        baseURL: `http://127.0.0.1:${this.port}/v1`,
        // A large page can take minutes to process on systems with slower CPUs.
        timeout: 900_000,
        maxRetries: 0,
      });
      const server = this.server;
      const stalled = new Error('Local AI stopped responding. Try a shorter request or choose a smaller model in Assistant choice.');
      const controller = new AbortController();
      const signal = AbortSignal.any([req.signal, controller.signal]);
      const timer = setTimeout(() => controller.abort(stalled), this.replyIdleMs);
      const events = normalizeLocalOutput(
        streamChatCompletions(client, { ...req, signal }, {
          onProgress: () => { if (!signal.aborted) timer.refresh(); },
        }),
        req.jsonSchema ? [] : req.tools,
      );
      try {
        for (;;) {
          const next = await stopWaiting(signal, () => events.next());
          signal.throwIfAborted();
          if (next.done) break;
          yield next.value;
        }
      } catch (error) {
        req.signal.throwIfAborted();
        if (controller.signal.reason === stalled) {
          if (this.server === server) this.stalledServer = server;
          throw stalled;
        }
        throw error;
      } finally {
        clearTimeout(timer);
        controller.abort();
        void events.return(undefined).catch(() => {});
      }
    } finally {
      this.inFlight.delete(request);
      this.unloadIfUnused();
    }
  }

  /** Load the chosen model while the user writes. Never run a model request here. */
  warmUp(): void {
    if (!this.selected || this.shuttingDown || this.changingModel ||
        hasLiveRequests(this.inFlight) || hasLiveRequests(this.holds)) return;
    if (this.warmup) {
      if (this.port) this.armWarmupTimeout(this.warmup);
      return;
    }
    if (this.server || (this.starting && !this.starting.controller.signal.aborted) || !this.installed) return;
    const key = this.warmupKey();
    if (key === this.failedWarmupKey) return;
    const warmup = { key };
    this.warmup = warmup;
    const startup = this.getStartup();
    void startup.promise.then(() => {
      if (this.warmup === warmup && this.port) this.armWarmupTimeout(warmup);
    }, () => {
      if (this.warmup === warmup) {
        if (!startup.controller.signal.aborted) this.failedWarmupKey = key;
        this.clearWarmup();
      }
    });
  }

  private armWarmupTimeout(warmup: Warmup): void {
    clearTimeout(warmup.timer);
    const timer = setTimeout(() => {
      if (this.warmup === warmup && warmup.timer === timer && !hasLiveRequests(this.inFlight)) this.stop();
    }, IDLE_WARMUP_MS);
    warmup.timer = timer;
    timer.unref();
  }

  updateSelection(useLocal: boolean): void {
    this.selected = useLocal;
    this.refreshWarmup();
    this.unloadIfUnused();
  }

  private refreshWarmup(): void {
    if (this.warmup && (!this.selected || this.warmup.key !== this.warmupKey())) this.stop();
  }

  private unloadIfUnused(): void {
    const stalled = this.stalledServer !== null && this.stalledServer === this.server;
    if ((!this.selected || stalled) && !hasLiveRequests(this.holds) && !hasLiveRequests(this.inFlight) &&
        !hasLiveRequests(this.starting?.waiters ?? [])) this.stop();
  }

  private warmupKey(): string { return JSON.stringify(this.requestConfiguration()); }

  private clearWarmup(): void {
    clearTimeout(this.warmup?.timer);
    this.warmup = null;
  }

  private getStartup(): Startup {
    if (this.starting && !this.starting.controller.signal.aborted) return this.starting;
    const controller = new AbortController();
    const configuration = this.requestConfiguration();
    const startup: Startup = { controller, configuration, waiters: new Set(), promise: this.start(controller.signal, configuration).finally(() => {
      if (this.starting === startup) this.starting = null;
    }) };
    this.starting = startup;
    return startup;
  }

  /** Share a cold start without letting one cancelled turn stop another. */
  async prepare(signal: AbortSignal, onStarting?: () => void): Promise<void> {
    signal.throwIfAborted();
    if (this.shuttingDown) throw new Error('Local AI is still closing. Try again in a moment.');
    if (this.changingModel) throw new Error('Local AI is changing models. Try again in a moment.');
    this.failedWarmupKey = null;
    this.refreshWarmup();
    this.clearWarmup();
    const configuration = this.requestConfiguration();
    if (hasLiveRequests(this.holds) && !this.heldConfiguration && isFile(configuration.modelPath)) {
      this.heldConfiguration = configuration;
    }
    if (this.server && !this.server.killed && this.port) {
      if (hasLiveRequests(this.inFlight) ||
          (this.stalledServer !== this.server && !this.configurationChanges(configuration).length)) return;
      this.closeServer();
    }
    if (this.starting && !hasLiveRequests(this.starting.waiters) &&
        JSON.stringify(this.starting.configuration) !== JSON.stringify(configuration)) this.stop();
    onStarting?.();
    const startup = this.getStartup();
    const waiter = { signal };
    startup.waiters.add(waiter);
    try {
      await stopWaiting(signal, () => startup.promise);
    } finally {
      startup.waiters.delete(waiter);
      if (signal.aborted && !hasLiveRequests(startup.waiters) && this.starting === startup) this.stop();
      this.unloadIfUnused();
    }
  }

  private async start(signal: AbortSignal, configuration: LocalConfiguration): Promise<void> {
    await this.waitForShutdown(signal);
    signal.throwIfAborted();
    const { serverPath, modelPath, visionProjectorPath, contextSize, threads } = configuration;

    // isFile(), not existsSync(): a directory passes an existence check and
    // then fails asynchronously inside spawn, where the error was reaching
    // uncaughtException instead of this function's caller.
    if (!serverPath || !isFile(serverPath)) {
      throw new Error(
        `The local inference engine is missing (looked in ${serverPath || 'the bundled location'}).\n\n` +
          'Run `npm run fetch:model` in the Nabsun source tree, or set a path to ' +
          'llama-server in Settings → Models.',
      );
    }
    if (!modelPath || !isFile(modelPath)) {
      throw new Error(
        `The local model file is missing (looked for ${modelPath || BUNDLED_MODEL_FILE}).\n\n` +
          'Download Local AI in Settings → Models, or point it at a .gguf file you already have. ' +
          'Source builds can also run `npm run fetch:model`.',
      );
    }

    const port = await freePort();
    signal?.throwIfAborted();
    const granite = path.basename(modelPath).toLowerCase() === LOCAL_MODELS.granite.file.toLowerCase();
    const args = [
      '--model', modelPath,
      // The engine reports prompt processing between batches. Keep Granite's
      // batches the same size as its default physical batch so long pages
      // report progress sooner on slow CPUs.
      ...(granite ? ['--batch-size', '512'] : []),
      ...(visionProjectorPath ? ['--mmproj', visionProjectorPath] : []),
      '--host', '127.0.0.1',
      '--port', String(port),
      '--ctx-size', String(contextSize),
      // Applies the model's own chat template, which is what turns tool
      // definitions into something the model was actually trained to emit.
      // Without it llama-server ignores the tools array entirely.
      '--jinja',
      // Keep routine browser actions responsive. This applies to each
      // supported model whose chat template offers a reasoning mode.
      '--reasoning', 'off',
      // Reuse the KV cache across turns: the system prompt and the page
      // snapshot are largely identical between steps of the same task.
      '--cache-reuse', '256',
      // Authentication is off by default, and `--no-webui` disables the UI, not
      // the API — so without this any local process can use the browser's
      // inference service.
      '--api-key', this.apiKey,
      // And no browser origin can, either. The default reflects whatever
      // Origin it is sent; there is exactly one legitimate caller here and it
      // is not a web page.
      '--cors-origins', 'localhost',
      // Nothing here should serve a UI; the API above is the only surface.
      '--no-webui',
    ];
    if (threads > 0) args.push('--threads', String(threads));
    else if (granite && (process.platform === 'win32' || process.platform === 'linux')) {
      const available = os.availableParallelism();
      // Prompt processing benefits from more threads on midrange CPUs. Keep
      // capacity for the browser and leave token generation on the engine default.
      if (available >= 6 && available <= 16) args.push('--threads-batch', String(available - 2));
    }

    let stderr = '';
    let child: ChildProcess;
    try {
      child = spawn(serverPath, args, {
        cwd: path.dirname(serverPath),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      // spawn throws synchronously for ENOENT/EINVAL rather than emitting.
      throw new Error(
        `Could not start the local model engine at ${serverPath}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    child.stdout?.resume();
    child.stderr?.on('data', (b: Buffer) => {
      // Bounded: llama.cpp is chatty, and this is only ever a failure message.
      stderr = `${stderr}${b.toString('utf8')}`.slice(-4000);
    });
    child.on('exit', (code) => {
      if (this.server === child) {
        // A startup rejection records the warm-up failure. An engine that
        // made it to ready can exit later, so remove its idle timer here.
        if (this.port) this.clearWarmup();
        this.server = null;
        this.serverClosed = null;
        this.port = 0;
        this.active = null;
      }
      if (code) console.error(`[local] llama-server exited with ${code}`);
    });

    // Not every spawn failure is synchronous. A path that exists but cannot be
    // executed fails through this event, and with no listener Node promotes it
    // to an uncaughtException that takes down the browser rather than failing
    // the turn. Recorded here and read by the startup wait below.
    let spawnError: Error | null = null;
    child.on('error', (err: Error) => {
      spawnError = err;
    });

    this.server = child;
    this.serverClosed = new Promise<void>(resolve => {
      const exited = () => {
        child.off('exit', exited);
        child.off('close', exited);
        resolve();
      };
      child.once('exit', exited);
      child.once('close', exited); // Also covers spawn failures.
    });

    try {
      await waitForHealth(port, 120_000,
        () => child.exitCode !== null || child.signalCode !== null || spawnError !== null, signal);
      signal?.throwIfAborted();
      if (this.server !== child || child.exitCode !== null || child.signalCode !== null) {
        throw new Error('The local model engine exited during startup.');
      }
    } catch (err) {
      if (this.server === child) this.closeServer();
      signal?.throwIfAborted();
      const cause = spawnError ? (spawnError as Error).message : null;
      const detail = stderr.trim().split('\n').slice(-6).join('\n');
      throw new Error(
        `The local model did not start: ${cause ?? (err instanceof Error ? err.message : String(err))}` +
          (detail ? `\n\n${detail}` : ''),
      );
    }

    this.port = port;
    // Recorded only once the server answers, so `contextTokens` never reports
    // a configuration that failed to start.
    this.active = configuration;
    console.log('[local] engine ready');
  }

  /** Block new requests during model changes, including direct batch-repair calls. */
  async changeModel<T>(change: (release: (modelPath?: string) => Promise<void>) => Promise<T>): Promise<T> {
    if (this.shuttingDown) throw new Error('Local AI is still closing. Try again in a moment.');
    if (this.changingModel || this.inFlight.size || hasLiveRequests(this.starting?.waiters ?? []) ||
        (this.heldConfiguration && hasLiveRequests(this.holds))) {
      throw new Error('Wait for the current Local AI task to finish.');
    }
    this.changingModel = true;
    try {
      return await change(async modelPath => {
        const loaded = this.active?.modelPath ?? this.starting?.configuration.modelPath;
        if (!modelPath || (loaded && path.relative(loaded, modelPath) === '')) this.stop();
        await this.waitForShutdown();
      });
    } finally {
      this.changingModel = false;
    }
  }

  private async waitForShutdown(signal?: AbortSignal): Promise<void> {
    const closing = this.closing?.done;
    if (!closing) return;
    const timeout = AbortSignal.timeout(10_000);
    try {
      await stopWaiting(signal ? AbortSignal.any([signal, timeout]) : timeout, () => closing);
    } catch (error) {
      signal?.throwIfAborted();
      if (!timeout.aborted) throw error;
      throw new Error('Local AI is still closing. Try again in a moment.');
    }
  }

  /** On shutdown or an approved change, allow the child to release its memory map. */
  stop(): void {
    this.clearWarmup();
    this.starting?.controller.abort();
    this.closeServer();
  }

  shutdown(): void {
    const alreadyClosing = this.closing;
    this.shuttingDown = true;
    this.stop();
    // The OS may close the app before the grace period during logout.
    if (alreadyClosing) stopLocalEngine(alreadyClosing.child, 0);
  }

  private closeServer(): void {
    const child = this.server;
    const result = this.serverClosed;
    this.server = null;
    this.stalledServer = null;
    this.serverClosed = null;
    this.port = 0;
    this.active = null;
    if (child && result) {
      const closing = { child, done: result };
      this.closing = closing;
      void result.then(() => { if (this.closing === closing) this.closing = null; });
      stopLocalEngine(child, this.shuttingDown ? 0 : undefined);
    }
  }
}

export async function* normalizeLocalOutput(
  events: AsyncIterable<StreamEvent>,
  tools: StreamRequest['tools'],
): AsyncGenerator<StreamEvent> {
  let buffered = '';
  let hasAnswer = false;
  let hasToolCall = false;
  for await (const event of events) {
    if (event.type === 'text' && !hasAnswer) {
      buffered += event.delta;
      const start = buffered.trimStart();
      // Some local models put tool syntax in content instead of tool_calls.
      // Hold a markup or JSON opening until we know what the model returned.
      if (!start || (tools.length && /^[{\[<`]/.test(start))) continue;
      hasAnswer = true;
      yield { type: 'text', delta: buffered };
      buffered = '';
      continue;
    }
    if (event.type === 'tool_use') hasToolCall = true;
    if (event.type === 'stop') {
      const rawToolCall = tools.length > 0 && looksLikeToolCall(buffered, tools);
      if (!hasToolCall && !hasAnswer && (!buffered.trim() || rawToolCall)) {
        throw new Error('Local AI could not finish answering. Try again with a shorter request.');
      }
      if (buffered.trim() && !rawToolCall) yield { type: 'text', delta: buffered };
    }
    yield event;
  }
}

function looksLikeToolCall(text: string, tools: StreamRequest['tools']): boolean {
  const body = text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
  if (/^(?:<tool_call(?:\s|>|$)|<function[=>]|\[TOOL_CALLS\])/i.test(body)) return true;
  if (!/^[{\[]/.test(body)) return false;
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { return false; }
  const root = parsed as Record<string, unknown> | null;
  const calls = root?.tool_calls ?? root?.tool_call ?? root?.function_call ?? root;
  return (Array.isArray(calls) ? calls : [calls]).some(call => {
    if (!call || typeof call !== 'object') return false;
    const fn = call.function ?? call;
    if (!fn || typeof fn !== 'object') return false;
    const name = fn.name ?? fn.tool;
    return tools.some(tool => tool.name === name) &&
      (Object.hasOwn(fn, 'arguments') || Object.hasOwn(fn, 'parameters') || Object.hasOwn(fn, 'input'));
  });
}

/**
 * Polls the server's health endpoint until it loads the model.
 *
 * A fixed sleep would either be too short on a cold disk or waste seconds on a
 * warm one. Loading multi-gigabyte weights on a slow disk can take a while.
 */
async function waitForHealth(
  port: number,
  timeoutMs: number,
  died: () => boolean,
  signal?: AbortSignal,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // Stop is not something to notice two minutes later. Loading a large model
    // on a slow disk can take most of this window, and the user pressing Stop
    // during it deserves to be obeyed.
    if (signal?.aborted) throw new Error('startup was cancelled');
    if (died()) throw new Error('the engine exited during startup');
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (res.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`it did not become ready within ${Math.round(timeoutMs / 1000)}s`);
}

/** A path that exists *and* is a regular file. A directory is neither. */
function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** An ephemeral port, so two windows or a stale process cannot collide. */
async function freePort(): Promise<number> {
  const { createServer } = await import('node:net');
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('no free port'))));
    });
  });
}

/**
 * Thread count to offer when the user wants one, leaving the UI some room.
 *
 * The old value — half the logical processors, capped at 8 — came from the
 * usual "physical cores, SMT does not help" advice, and measurement did not
 * agree. On a 12-thread i7-1255U, prompt processing went 49 tok/s at 6 threads
 * and 70 at 12; the received wisdom cost 43%. Modern hybrid laptop chips are
 * not the machines that advice was written for.
 *
 * Two short of every processor, so a long prompt does not make the browser
 * itself stutter. Note the shipped default is 0 — llama.cpp's own choice — and
 * this is only a suggestion for someone setting the field by hand.
 */
export function suggestedThreads(): number {
  return Math.max(2, Math.min(16, os.cpus().length - 2));
}
