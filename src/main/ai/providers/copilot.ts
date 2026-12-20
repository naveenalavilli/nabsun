import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { app } from 'electron';
import type { CopilotClient, CreateSessionOptions } from '@microsoft/copilot-sdk';
import type { AccountStatus } from '../../../shared/types';
import type { AccountRunEvent } from '../../integrations/cliAccounts';
import type { ModelBlock, Provider, StreamEvent, StreamRequest } from '../provider';
import { latestUserImages } from '../provider';

export function copilotSignInFailure(reason: string): string {
  switch (reason) {
    case 'runtime':
      return 'Nabsun couldn’t start GitHub Copilot on this computer. Restart Nabsun and try again, or choose another assistant.';
    case 'tenant-denied':
      return 'Your organization didn’t allow this GitHub Copilot sign-in. Ask your GitHub administrator whether it allows Copilot in other apps.';
    case 'github-verification-unavailable':
      return 'GitHub couldn’t verify your sign-in right now. Wait a moment and try again.';
    case 'storage-declined':
    case 'secure-storage-required':
      return 'Copilot needs secure credential storage to finish connecting. Make sure your system credential store is available, then try again.';
    case 'cancelled':
    case 'expired':
      return 'This GitHub sign-in ended before it was approved. Start again and approve the new code on GitHub.';
    case 'no-copilot-access':
      return 'GitHub sign-in finished, but this account didn’t provide Copilot access. Try the GitHub account you use for Copilot in VS Code.';
    default:
      return 'GitHub couldn’t finish connecting Copilot. Check the result on the GitHub approval page and try a new code.';
  }
}

export function isCopilotDeviceUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname;
    return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      (host === 'github.com' || /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+ghe\.com$/.test(host)) &&
      url.pathname === '/login/device';
  } catch {
    return false;
  }
}

const MAX_PROMPT_BYTES = 512 * 1024;

function sessionStartError(error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error);
  const reason = /not (?:logged in|authenticated)|authentication required|unauthorized|\b401\b|(?:token|credential).*(?:revoked|expired|invalid)/i.test(detail)
    ? 'sign-in'
    : /(?:unknown|invalid|unavailable|unsupported) model|model.*(?:not found|not available|not supported|access denied)/i.test(detail)
      ? 'model'
      : 'other';
  console.warn('[copilot] chat start failed:', reason);
  if (reason === 'sign-in') return new Error('GitHub Copilot: Not logged in.');
  if (reason === 'model') return new Error('GitHub Copilot could not use the selected model. Choose another model or use the default.');
  return new Error('GitHub Copilot could not start a chat. Try again or choose another assistant.');
}

export function copilotPrompt(req: Pick<StreamRequest, 'messages' | 'system'>): string {
  const prompt = JSON.stringify(req.messages.map(message => ({
    role: message.role,
    content: message.content.flatMap<ModelBlock>(block => {
      if (block.type === 'image' || block.type === 'thinking') return [];
      if (block.type === 'tool_result') {
        const { images: _images, ...textResult } = block;
        return [textResult];
      }
      return [block];
    }),
  })));
  if (Buffer.byteLength(req.system) + Buffer.byteLength(prompt) > MAX_PROMPT_BYTES) {
    throw new Error('This chat is too large for GitHub Copilot. Start a new chat or send a shorter message.');
  }
  return prompt;
}

export function copilotSessionOptions(directory: string, req: Pick<StreamRequest, 'model' | 'system' | 'tools' | 'signal' | 'callHostTool'>): CreateSessionOptions {
  const tools = req.callHostTool ? req.tools : [];
  return {
    clientName: 'Nabsun',
    ...(req.model ? { model: req.model } : {}),
    workingDirectory: directory,
    systemMessage: { mode: 'replace', content: req.system },
    enableConfigDiscovery: false,
    github: { telemetryEnabled: false },
    mcp: { oauthTokenStorage: 'in-memory', servers: {} },
    state: {
      skipEmbeddingRetrieval: true,
      embeddingCacheStorage: 'in-memory',
      enableCrossSessionStore: false,
      memory: { enabled: false },
    },
    instructions: { onDemandDiscovery: false },
    hooks: { enableRepositoryHooks: false },
    git: { enableHostGitOperations: false },
    skills: { enabled: false },
    agents: { localDiscoveryOnly: true },
    extensions: { enabled: false },
    tools: {
      availableTools: tools.map(tool => 'custom:' + tool.name),
      definitions: tools.map(tool => ({
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
        ...(tool.name === 'ask_user' ? { overridesBuiltInTool: true } : {}),
        skipPermission: true,
        handler: async input => {
          req.signal.throwIfAborted();
          return await req.callHostTool!(tool.name, input);
        },
      })),
    },
    permissions: { onRequest: () => ({ kind: 'reject' }) },
  };
}

export async function createCopilotClient(
  directory: string,
  resources = app.isPackaged ? process.resourcesPath : undefined,
): Promise<CopilotClient> {
  // The SDK passes its native library path to the OS loader. Use real files,
  // since the loader cannot open a path containing the app.asar archive.
  const sdk: typeof import('@microsoft/copilot-sdk') = resources
    ? createRequire(path.join(resources, 'app.asar.unpacked', 'package.json'))('@microsoft/copilot-sdk')
    : await import('@microsoft/copilot-sdk');
  const { CopilotClient, RuntimeConnection } = sdk;
  return new CopilotClient({
    // Use coding-agent mode so GitHub credentials can use the OS credential
    // store. Explicit session options disable discovery and restrict tools.
    mode: 'coding-agent',
    runtime: RuntimeConnection.forInProcess({ baseDirectory: directory }),
  });
}

export class CopilotProvider implements Provider {
  readonly id = 'copilot-cli' as const;
  readonly label = 'GitHub Copilot';
  private client?: Promise<CopilotClient>;
  private loginController?: AbortController;
  private loginTask?: Promise<void>;
  private loginProgress?: Omit<AccountRunEvent, 'provider'>;

  constructor(private readonly directory: string, private readonly emit: (event: AccountRunEvent) => void) {}

  private async start() {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const client = await createCopilotClient(this.directory);
    await client.start();
    return client;
  }

  private runtime() {
    return this.client ??= this.start().catch(error => {
      this.client = undefined;
      throw error;
    });
  }

  private get accountFile() { return path.join(this.directory, 'nabsun-account'); }

  private async accountId() {
    return (await fs.readFile(this.accountFile, 'utf8').catch(() => '')).trim();
  }

  async status(): Promise<AccountStatus> {
    const id = await this.accountId();
    let connected = false;
    if (id) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        connected = await Promise.race([
          this.runtime().then(client => client.rpc.account.list())
            .then(accounts => accounts.some(account => account.accountId === id && account.supportsInference)),
          new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 2_000); }),
        ]);
      } catch {
        console.warn('[copilot] account status unavailable');
      } finally {
        clearTimeout(timer);
      }
    }
    return { provider: this.id, supported: true, connected, detail: connected ? 'Connected' : 'Not connected' };
  }

  async login() {
    if (this.loginController) {
      if (this.loginProgress) this.emit({ provider: this.id, ...this.loginProgress });
      return;
    }
    const controller = new AbortController();
    this.loginController = controller;
    this.loginTask = this.runLogin(controller).finally(() => {
      this.loginController = undefined;
      this.loginTask = undefined;
    });
    return this.loginTask;
  }

  private async runLogin(controller: AbortController) {
    const notify = (event: Omit<AccountRunEvent, 'provider'>) => {
      this.loginProgress = event.done ? undefined : event;
      this.emit({ provider: this.id, ...event });
    };
    let cleanup: (() => Promise<void>) | undefined;
    let failureReason = 'runtime';
    try {
      notify({ message: 'Preparing GitHub sign-in...' });
      const client = await this.runtime();
      controller.signal.throwIfAborted();
      const previousAccountId = await this.accountId();
      controller.signal.throwIfAborted();
      failureReason = 'other';
      const auth = client.rpc.account.authenticate;
      const flow = await auth.begin({ kind: 'gitHub', method: 'device-code' });
      cleanup = () => auth.cancel(flow);
      const cancel = () => { void auth.cancel(flow).catch(() => {}); };
      controller.signal.addEventListener('abort', cancel, { once: true });
      try {
        controller.signal.throwIfAborted();
        let step = await auth.advance(flow);
        if (step.kind === 'device-code') {
          if (!isCopilotDeviceUrl(step.verificationUri) || !/^[A-Z0-9-]{4,16}$/i.test(step.userCode)) {
            throw new Error('Unexpected GitHub sign-in response');
          }
          notify({ url: new URL(step.verificationUri).href, code: step.userCode, message: 'Copy the code, then open GitHub to finish signing in.' });
          step = await auth.advance(flow);
        }
        if (step.kind === 'completed') {
          controller.signal.removeEventListener('abort', cancel);
          const { accountId } = step.account;
          cleanup = accountId !== previousAccountId ? () => client.rpc.account.logout({ accountId }) : undefined;
        }
        controller.signal.throwIfAborted();
        if (step.kind === 'failed') {
          failureReason = /expired|timed out/i.test(step.message) ? 'expired' : step.reason;
          throw new Error('GitHub sign-in was declined or could not be completed');
        }
        if (step.kind === 'plaintext-consent-required') {
          failureReason = 'secure-storage-required';
          throw new Error('Secure credential storage is unavailable');
        }
        if (step.kind !== 'completed') throw new Error('GitHub sign-in was incomplete');
        if (!step.account.supportsInference) {
          failureReason = 'no-copilot-access';
          throw new Error('The selected GitHub identity did not provide Copilot access');
        }
        await fs.writeFile(this.accountFile, step.account.accountId, { mode: 0o600 });
        cleanup = undefined;
        notify({ done: true, ok: true, message: 'GitHub Copilot connected.' });
      } finally { controller.signal.removeEventListener('abort', cancel); }
    } catch {
      if (!controller.signal.aborted) console.warn('[copilot] sign-in did not complete:', failureReason);
      notify(controller.signal.aborted
        ? { done: true, ok: false, message: 'Connection cancelled.' }
        : { done: true, ok: false, error: copilotSignInFailure(failureReason) });
    } finally {
      await cleanup?.().catch(() => {});
    }
  }

  cancel() { this.loginController?.abort(); }

  async logout() {
    this.cancel();
    try {
      await this.loginTask;
      const accountId = await this.accountId();
      if (accountId) await (await this.runtime()).rpc.account.logout({ accountId });
      await fs.rm(this.accountFile, { force: true });
      return { ok: true };
    } catch {
      return { ok: false, error: 'Could not disconnect GitHub Copilot. Try again.' };
    }
  }

  async close() {
    this.cancel();
    await this.loginTask;
    await (await this.client)?.stop();
  }

  async modelChoices(): Promise<{ id: string; name: string }[]> {
    const accountId = await this.accountId();
    if (!accountId) return [];
    const controller = new AbortController();
    const signal = controller.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.fetchModelChoices(accountId, signal),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error('Copilot model list timed out'));
          }, 8_000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchModelChoices(accountId: string, signal: AbortSignal) {
    const client = await this.runtime();
    signal.throwIfAborted();
    const session = await client.createSession(copilotSessionOptions(this.directory, {
      model: '', system: '', tools: [], signal,
    }));
    try {
      signal.throwIfAborted();
      await session.rpc.account.setActive({ accountId });
      signal.throwIfAborted();
      const { list } = await session.rpc.model.list();
      return list.flatMap(model => {
        if (!model || typeof model !== 'object' || Array.isArray(model) || typeof model.id !== 'string' || !model.id || model.utility === true) return [];
        const policy = model.policy;
        if (policy && typeof policy === 'object' && !Array.isArray(policy) && policy.state === 'disabled') return [];
        return [{ id: model.id, name: typeof model.name === 'string' ? model.name : model.id }];
      });
    } finally {
      void session.disconnect().catch(() => {}).then(() => client.deleteSession(session.sessionId)).catch(() => {});
    }
  }

  async listModels() { return (await this.modelChoices()).map(model => model.id); }
  supportsVision() { return true; }

  async *stream(req: StreamRequest): AsyncGenerator<StreamEvent> {
    const accountId = await this.accountId();
    if (!accountId) throw new Error('GitHub Copilot: Not logged in.');
    const prompt = copilotPrompt(req);
    const attachments = latestUserImages(req.messages).map(image => ({
      type: 'blob' as const, data: image.data, mimeType: image.mediaType,
    }));
    const client = await this.runtime().catch(() => {
      throw new Error('GitHub Copilot could not start on this computer. Try again or choose another assistant.');
    });
    req.signal.throwIfAborted();
    const session = await client.createSession(copilotSessionOptions(this.directory, req)).catch(error => {
      if (req.signal.aborted) throw error;
      throw sessionStartError(error);
    });
    const messages: string[] = [];
    const seen = new Set<string>();
    let wake: (() => void) | undefined;
    const abort = () => {
      wake?.();
      void session.abort().catch(() => {});
    };
    const onMessage: Parameters<typeof session.on<'assistant.message'>>[1] = event => {
      if (event.agentId || !event.data.content || seen.has(event.data.messageId)) return;
      seen.add(event.data.messageId);
      messages.push(event.data.content);
      wake?.();
    };
    const unsubscribeMessages = session.on('assistant.message', onMessage);
    req.signal.addEventListener('abort', abort, { once: true });
    try {
      req.signal.throwIfAborted();
      try { await session.rpc.account.setActive({ accountId }); }
      catch { throw new Error('GitHub Copilot: Not logged in.'); }
      req.signal.throwIfAborted();
      if (attachments.length) {
        const [{ modelId }, { list }] = await Promise.all([session.rpc.model.getCurrent(), session.rpc.model.list()]);
        req.signal.throwIfAborted();
        const selected = list.find(model => model && typeof model === 'object' && !Array.isArray(model) && model.id === modelId);
        const capabilities = selected && typeof selected === 'object' && !Array.isArray(selected) ? selected.capabilities : null;
        const support = capabilities && typeof capabilities === 'object' && !Array.isArray(capabilities) ? capabilities.supports : null;
        if (!support || typeof support !== 'object' || Array.isArray(support) || support.vision !== true) {
          throw Error('This GitHub Copilot model could not confirm image support. Choose a model that supports images in Assistant choice.');
        }
      }
      let finished = false;
      const send = session.sendAndWait({ prompt, ...(attachments.length && { attachments }) }, 30 * 60_000).then(response => {
        if (response) onMessage(response);
        return null;
      }, error => ({ error })).finally(() => {
        finished = true;
        wake?.();
      });
      let hasText = false;
      while (!finished || messages.length) {
        req.signal.throwIfAborted();
        const message = messages.shift();
        if (message === undefined) {
          await new Promise<void>(resolve => { wake = resolve; });
          wake = undefined;
          continue;
        }
        yield { type: 'text', delta: (hasText ? '\n\n' : '') + message };
        hasText = true;
      }
      const failure = await send;
      req.signal.throwIfAborted();
      if (failure) throw new Error('GitHub Copilot could not answer. Check your Copilot access and model, then try again.');
      yield { type: 'stop', reason: 'end_turn' };
    } finally {
      unsubscribeMessages();
      req.signal.removeEventListener('abort', abort);
      await session.disconnect().catch(() => {});
      await client.deleteSession(session.sessionId).catch(() => {});
    }
  }
}
