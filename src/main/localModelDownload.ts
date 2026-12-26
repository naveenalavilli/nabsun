import { EventEmitter } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { type Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { net, type IncomingMessage, type Session } from 'electron';
import { DEFAULT_LOCAL_MODEL_ID, LOCAL_MODELS, isLocalModelId, type LocalModelId, type LocalModelSource, type LocalModelStatus } from '../shared/localModel';

type ExistingModel = { path: string; source: Exclude<LocalModelSource, 'managed'> } | null;
type ReleaseModel = (modelPath?: string) => Promise<void>;
const modelIds = Object.keys(LOCAL_MODELS) as LocalModelId[];
const invalidRange = /invalid (?:resume )?range/i;
function sameModelPath(file: string, custom: string): boolean {
  if (!custom) return false;
  if (file === custom || (process.platform === 'win32' && file.toLowerCase() === custom.toLowerCase())) return true;
  try { return fs.realpathSync.native(file) === fs.realpathSync.native(custom); } catch { return false; }
}

interface Receipt {
  file: string;
  bytes: number;
  sha256: string;
  revision: string;
}

function isRegularFile(file: string): boolean {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

export function safeDownloadHost(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
    const host = url.hostname.toLowerCase();
    return host === 'huggingface.co' || host.endsWith('.huggingface.co') ||
      host === 'cdn.hf.co' || host.endsWith('.cdn.hf.co') ||
      host === 'xethub.hf.co' || host.endsWith('.xethub.hf.co');
  } catch { return false; }
}

// Electron fetch rejects manual redirects before exposing the response. The
// native request exposes each destination before following it.
function requestModel(browserSession: Session, headers: Record<string, string>,
  signal: AbortSignal, progress: () => void, url: string): Promise<IncomingMessage & Readable> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const request = net.request({
      url, session: browserSession, redirect: 'manual',
      credentials: 'omit', bypassCustomProtocolHandlers: true, headers,
    });
    let redirects = 0;
    const abort = () => { reject(signal.reason); request.abort(); };
    signal.addEventListener('abort', abort, { once: true });
    request.once('close', () => signal.removeEventListener('abort', abort));
    request.on('error', reject);
    request.on('redirect', (_status, _method, url) => {
      if (!safeDownloadHost(url) || ++redirects > 5) {
        reject(new Error('Model download redirected to an unapproved host or too many times'));
        request.abort();
        return;
      }
      progress();
      request.followRedirect();
    });
    request.once('response', response => {
      progress();
      // Electron's IncomingMessage is a Node Readable at runtime.
      resolve(response as IncomingMessage & Readable);
    });
    request.end();
  });
}

/**
 * Owns the optional, pinned local-model download.
 *
 * The engine remains inside the signed app. Only weights live in user data, and
 * they become visible to the provider after an exact length and SHA-256 check.
 * Partial files are resumable but are never treated as models.
 */
export class LocalModelDownload extends EventEmitter {
  readonly directory: string;
  private readonly choicePath: string;
  private modelId = DEFAULT_LOCAL_MODEL_ID;
  private get model() { return LOCAL_MODELS[this.modelId]; }
  get modelPath() { return path.join(this.directory, this.model.file); }
  get partialPath() { return `${this.modelPath}.partial`; }
  private get receiptPath() { return `${this.modelPath}.verified.json`; }
  private managedReady = false;
  private changing = false;
  private discarding = false;
  private active: Promise<LocalModelStatus> | null = null;
  private controller: AbortController | null = null;
  private phase: LocalModelStatus['state'] | null = null;
  private lastError = '';
  private failure?: LocalModelStatus['failure'];
  private lastProgressAt = 0;

  constructor(
    userDataPath: string,
    private readonly browserSession: Session,
    private readonly existingModel: (id: LocalModelId) => ExistingModel,
    private readonly idleTimeoutMs = 60_000,
    private readonly fetchModel = requestModel,
  ) {
    super();
    this.directory = path.join(userDataPath, 'models');
    this.choicePath = path.join(this.directory, 'selected-model.json');
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    try {
      const saved: unknown = JSON.parse(fs.readFileSync(this.choicePath, 'utf8'));
      if (isLocalModelId(saved)) this.modelId = saved;
    } catch { /* Profiles from before model selection default to Qwen. */ }
    if (!this.hasVerifiedManagedModel(this.modelId)) {
      const installed = modelIds.find(id => this.hasVerifiedManagedModel(id));
      if (installed) {
        this.modelId = installed;
        try { this.persistSelection(installed); }
        catch { console.warn('[local-model] Could not save the recovered model selection.'); }
      }
    }
    this.managedReady = this.hasVerifiedManagedModel();
  }

  async select(id: unknown, release?: ReleaseModel): Promise<LocalModelStatus> {
    if (!isLocalModelId(id)) throw new Error('Choose an available Local AI model.');
    if (id === this.modelId) return this.status();
    if (this.active || this.changing || this.discarding || this.existingModel(this.modelId)?.source === 'custom') {
      throw new Error('Finish the current download or clear the custom model before switching.');
    }
    this.changing = true;
    try {
      await release?.();
      try {
        this.persistSelection(id);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        throw new Error(code === 'ENOSPC' || code === 'EDQUOT'
          ? 'Free up space on this computer, then try saving your model choice again.'
          : 'Could not save your model choice. Try again.', { cause: error });
      }
      this.modelId = id;
      this.managedReady = this.hasVerifiedManagedModel();
      this.lastError = '';
      this.failure = undefined;
      this.phase = null;
    } finally {
      this.changing = false;
      this.changed();
    }
    return this.status();
  }

  private persistSelection(id: LocalModelId): void {
    const pending = `${this.choicePath}.tmp`;
    fs.writeFileSync(pending, JSON.stringify(id), { mode: 0o600 });
    fs.renameSync(pending, this.choicePath);
  }

  /** Synchronous because provider path resolution occurs for every local turn. */
  readyModelPath(): string {
    return this.managedReady && !this.changing && isRegularFile(this.modelPath) ? this.modelPath : '';
  }

  /** Never expose an unverified crash remnant to llama.cpp. */
  providerModelPath(): string {
    if (!this.changing) {
      for (const id of [this.modelId, ...modelIds.filter(id => id !== this.modelId)]) {
        const existing = this.existingModel(id);
        if (existing?.source === 'custom') return existing.path;
        if (existing && isRegularFile(existing.path)) return existing.path;
        if (this.hasVerifiedManagedModel(id)) return path.join(this.directory, LOCAL_MODELS[id].file);
      }
    }
    return `${this.modelPath}.not-installed`;
  }

  status(): LocalModelStatus {
    if (this.phase === 'downloading' || this.phase === 'verifying') {
      return this.makeStatus(this.phase, Math.min(this.partialBytes(), this.model.bytes));
    }
    const existing = this.existingModel(this.modelId);
    if (existing && isRegularFile(existing.path)) return this.makeStatus('ready', this.model.bytes, existing.source);
    if (existing?.source === 'custom') {
      return this.makeStatus('failed', 0, 'custom', 'The custom model file is missing. Update or clear its path in Advanced settings for Local AI.');
    }
    if (this.readyModelPath()) return this.makeStatus('ready', this.model.bytes, 'managed');
    const partial = this.partialBytes();
    const downloaded = partial > this.model.bytes ? 0
      : partial || (this.unverifiedBytes(this.modelId) === this.model.bytes ? this.model.bytes : 0);
    const result = this.makeStatus(this.phase ?? (this.lastError ? 'failed' : 'available'), downloaded,
      undefined, this.lastError || undefined);
    if (result.state === 'failed') result.failure = this.failure;
    return result;
  }

  download(id: LocalModelId | undefined = this.modelId): Promise<LocalModelStatus> {
    if (id !== this.modelId || this.changing || this.discarding || this.existingModel(this.modelId)?.source === 'custom') {
      return Promise.reject(new Error('Check the selected Local AI model and try again.'));
    }
    const status = this.status();
    if (status.state === 'ready') return Promise.resolve(status);
    if (this.active) return this.active;
    this.lastError = '';
    this.failure = undefined;
    this.controller = new AbortController();
    this.phase = 'downloading';
    this.active = this.run(this.controller.signal).catch(async (error: unknown) => {
      if (error instanceof Error && invalidRange.test(error.message)) {
        try { await fs.promises.rm(this.partialPath, { force: true }); }
        catch (cleanupError) { error = cleanupError; }
      }
      if (this.controller?.signal.aborted) {
        this.phase = null;
        this.lastError = '';
      } else {
        const { code, message } = this.friendlyError(error);
        this.failure = { stage: this.phase === 'verifying' ? 'verification' : 'download', code };
        this.phase = 'failed';
        this.lastError = message;
      }
      return this.status();
    }).finally(() => {
      this.active = null;
      this.controller = null;
      this.changed();
    });
    this.changed();
    return this.active;
  }

  cancel(): void {
    this.controller?.abort();
  }

  async remove(release?: ReleaseModel): Promise<LocalModelStatus> {
    this.checkRemoval();
    const external = this.existingModel(this.modelId);
    if (external && (external.source === 'custom' || !this.readyModelPath())) {
      throw new Error('There is no downloaded model to remove.');
    }
    this.changing = true;
    try {
      await release?.(this.modelPath);
      await fs.promises.rm(this.modelPath, { force: true });
      await fs.promises.rm(this.receiptPath, { force: true });
      await this.removeIncomplete();
      this.phase = null;
      this.lastError = '';
      this.failure = undefined;
    } finally {
      this.changing = false;
      this.managedReady = this.hasVerifiedManagedModel();
      this.changed();
    }
    return this.status();
  }

  async discardPartial(): Promise<LocalModelStatus> {
    this.checkRemoval();
    this.discarding = true;
    try {
      await this.removeIncomplete();
      this.phase = null;
      this.lastError = '';
      this.failure = undefined;
    } finally {
      this.discarding = false;
      this.changed();
    }
    return this.status();
  }

  private checkRemoval(): void {
    if (this.active) throw new Error('Cancel the model download before removing it.');
    if (this.changing || this.discarding) throw new Error('Wait for the current model change to finish.');
  }

  private async removeIncomplete(except?: LocalModelId): Promise<void> {
    for (const id of modelIds) {
      if (id === except) continue;
      const file = path.join(this.directory, LOCAL_MODELS[id].file);
      // A custom model may point at this same path. Discard only app-owned
      // unfinished data and leave the configured custom file alone.
      const customPath = this.customModelPath(id);
      if (!sameModelPath(`${file}.partial`, customPath)) await fs.promises.rm(`${file}.partial`, { force: true });
      if (!sameModelPath(file, customPath) && !this.hasVerifiedManagedModel(id)) {
        await fs.promises.rm(file, { force: true });
        await fs.promises.rm(`${file}.verified.json`, { force: true });
      }
    }
  }

  private makeStatus(
    state: LocalModelStatus['state'],
    downloadedBytes: number,
    source?: LocalModelSource,
    error?: string,
  ): LocalModelStatus {
    const hasManagedDownload = Boolean(this.readyModelPath());
    const transferring = state === 'downloading' || state === 'verifying';
    const activePath = this.providerModelPath();
    const fallback = modelIds.find(id => id !== this.modelId && path.basename(activePath) === LOCAL_MODELS[id].file);
    return { state, source, downloadedBytes, totalBytes: this.model.bytes,
      fallbackModelName: fallback ? LOCAL_MODELS[fallback].name : undefined,
      displayName: source === 'custom' ? 'Custom model' : this.model.name, error, hasManagedDownload,
      hasPartialDownload: !transferring && modelIds.some(id => {
        const file = path.join(this.directory, LOCAL_MODELS[id].file);
        const customPath = this.customModelPath(id);
        return (this.partialBytes(id) > 0 && !sameModelPath(`${file}.partial`, customPath)) ||
          (this.unverifiedBytes(id) > 0 && !sameModelPath(file, customPath));
      }),
      modelId: this.modelId, selectionLocked: this.changing || this.discarding || transferring || source === 'custom' };
  }

  private changed(force = true): void {
    const now = Date.now();
    if (!force && now - this.lastProgressAt < 200) return;
    this.lastProgressAt = now;
    this.emit('status', this.status());
  }

  private partialBytes(id = this.modelId): number {
    return this.fileBytes(path.join(this.directory, `${LOCAL_MODELS[id].file}.partial`));
  }

  private customModelPath(id: LocalModelId): string {
    const existing = this.existingModel(id);
    return existing?.source === 'custom' ? path.resolve(existing.path) : '';
  }

  private unverifiedBytes(id: LocalModelId): number {
    const bytes = this.fileBytes(path.join(this.directory, LOCAL_MODELS[id].file));
    return bytes && !this.hasVerifiedManagedModel(id) ? bytes : 0;
  }

  private fileBytes(file: string): number {
    try {
      const stat = fs.lstatSync(file);
      return stat.isFile() && !stat.isSymbolicLink() ? stat.size : 0;
    } catch { return 0; }
  }

  private receipt(id = this.modelId): Receipt {
    const { file, bytes, sha256, revision } = LOCAL_MODELS[id];
    return { file, bytes, sha256, revision };
  }

  private hasVerifiedManagedModel(id = this.modelId): boolean {
    try {
      const modelPath = path.join(this.directory, LOCAL_MODELS[id].file);
      const file = fs.lstatSync(modelPath);
      const receipt = JSON.parse(fs.readFileSync(`${modelPath}.verified.json`, 'utf8')) as Receipt;
      return file.isFile() && !file.isSymbolicLink() && file.size === LOCAL_MODELS[id].bytes &&
        JSON.stringify(receipt) === JSON.stringify(this.receipt(id));
    } catch { return false; }
  }

  private async run(signal: AbortSignal): Promise<LocalModelStatus> {
    await fs.promises.mkdir(this.directory, { recursive: true, mode: 0o700 });
    // A leftover file held by another process can be discarded separately.
    await this.removeIncomplete(this.modelId).catch(() => {});
    const partial = await fs.promises.lstat(this.partialPath).catch(() => null);
    if (partial?.isSymbolicLink() || (partial && !partial.isFile())) throw new Error('Unsafe partial model path');
    let start = partial?.size ?? 0;
    if (start > this.model.bytes) {
      await fs.promises.rm(this.partialPath, { force: true });
      start = 0;
    }
    if (start === 0 && this.unverifiedBytes(this.modelId) === this.model.bytes) {
      await fs.promises.rename(this.modelPath, this.partialPath);
      start = this.model.bytes;
    }
    // A process can exit after the final byte is flushed but before checksum
    // verification. Resume that state locally instead of issuing an invalid
    // `Range: bytes=<length>-` request and discarding a complete download.
    if (start < this.model.bytes) {
      const stalled = new AbortController();
      const watchdog = setTimeout(() => stalled.abort(), this.idleTimeoutMs);
      try {
        await this.transfer(start, AbortSignal.any([signal, stalled.signal]), () => watchdog.refresh());
      } catch (error) {
        if (stalled.signal.aborted && !signal.aborted) {
          throw new Error('Model transfer stalled');
        }
        throw error;
      } finally {
        clearTimeout(watchdog);
      }
    }
    if (signal.aborted) throw new Error('Download cancelled');
    const size = (await fs.promises.stat(this.partialPath)).size;
    if (size !== this.model.bytes) throw new Error(`Model download has the wrong size (${size})`);

    this.phase = 'verifying';
    this.changed();
    const digest = await this.sha256(this.partialPath, signal);
    if (digest !== this.model.sha256) {
      await fs.promises.rm(this.partialPath, { force: true });
      throw new Error('Model checksum did not match');
    }
    const target = await fs.promises.lstat(this.modelPath).catch(() => null);
    if (target?.isSymbolicLink() || (target && !target.isFile())) throw new Error('Unsafe model destination');
    await fs.promises.rm(this.modelPath, { force: true });
    const temporaryReceipt = `${this.receiptPath}.${randomUUID()}.tmp`;
    try {
      await fs.promises.writeFile(temporaryReceipt, `${JSON.stringify(this.receipt())}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      await fs.promises.rename(temporaryReceipt, this.receiptPath);
    } finally {
      await fs.promises.rm(temporaryReceipt, { force: true }).catch(() => {});
    }
    signal.throwIfAborted();
    await fs.promises.rename(this.partialPath, this.modelPath);
    await fs.promises.chmod(this.modelPath, 0o600).catch(() => undefined);
    this.managedReady = true;
    this.phase = null;
    this.lastError = '';
    return this.status();
  }

  private async transfer(start: number, signal: AbortSignal, progress: () => void): Promise<void> {
    const headers: Record<string, string> = { Accept: 'application/octet-stream', 'Accept-Encoding': 'identity' };
    if (start) headers.Range = `bytes=${start}-`;
    const response = await this.fetchModel(this.browserSession, headers, signal, progress, this.model.url);
    const header = (name: string) => {
      const value = response.headers[name];
      return Array.isArray(value) ? value.join(', ') : value ?? '';
    };
    const status = response.statusCode;
    try {
      if (start && status === 416) throw new Error('Model service returned an invalid resume range');
      if (status !== 200 && status !== 206) throw new Error(`Model service returned ${status}`);
      const encoding = header('content-encoding');
      if (encoding && encoding.toLowerCase() !== 'identity') throw new Error('Model service returned encoded bytes');
      let append = start > 0;
      let received = start;
      if (status === 206) {
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(header('content-range'));
        if (!range || Number(range[1]) !== start || Number(range[2]) < start ||
            Number(range[2]) >= this.model.bytes || Number(range[3]) !== this.model.bytes) {
          throw new Error(append ? 'Model service returned an invalid resume range' : 'Model service returned an invalid range');
        }
      } else if (append && status === 200) {
        append = false;
        received = 0;
      }
      const meter = new Transform({ transform: (chunk: Buffer, _encoding, callback) => {
        received += chunk.length;
        if (received > this.model.bytes) { callback(new Error('Model download exceeded its expected size')); return; }
        progress();
        this.changed(false);
        callback(null, chunk);
      } });
      const flags = append ? 'a' : 'w';
      await pipeline(
        response,
        meter,
        createWriteStream(this.partialPath, { flags, mode: 0o600 }),
        { signal },
      );
    } finally {
      response.destroy();
    }
  }

  private async sha256(file: string, signal: AbortSignal): Promise<string> {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) {
      if (signal.aborted) throw new Error('Download cancelled');
      hash.update(chunk as Buffer);
    }
    return hash.digest('hex');
  }

  private friendlyError(error: unknown): { code: string; message: string } {
    const message = error instanceof Error ? error.message : '';
    if (/ENOSPC|no space/i.test(message)) return { code: 'disk-space', message: 'There is not enough disk space for the local AI model.' };
    if (/EACCES|EPERM|EROFS/i.test(message)) return { code: 'disk-permission', message: 'Nabsun could not save the model on this computer. Check that Nabsun can write to its profile folder, then try again.' };
    if (/transfer stalled/i.test(message)) return { code: 'stalled', message: 'The model download stopped receiving data. Retry to resume from the bytes already saved.' };
    if (/service returned (401|403|407)\b/i.test(message)) {
      return { code: 'network-refused', message: 'The model server or network proxy refused the download. Check that your network allows access to Hugging Face, then retry.' };
    }
    if (invalidRange.test(message) || /checksum|wrong size|exceeded|unapproved host|encoded bytes|unsafe/i.test(message)) {
      return { code: 'validation', message: 'The model download could not be verified. Please retry from the official source.' };
    }
    return { code: 'unknown', message: 'The local AI model could not be downloaded. Check your connection and try again.' };
  }
}
