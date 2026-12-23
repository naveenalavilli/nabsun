import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { app, dialog, session, shell, type DownloadItem, type Event, type Session, type WebContents } from 'electron';
import type { DownloadEntry, Settings } from '../shared/types';
import type { UpdateInstaller } from '../shared/updates';

const releaseAssetOrigins = new Set([
  'https://release-assets.githubusercontent.com',
  'https://objects.githubusercontent.com',
  'https://github-releases.githubusercontent.com',
]);

export interface DownloadOwner {
  scope: string;
  fail(reason: 'save' | 'transfer'): void;
}

/**
 * Download manager.
 *
 * Routes website downloads to the chosen directory or Electron's save dialog.
 */
export class DownloadManager extends EventEmitter {
  constructor(private readonly preferences?: () => Pick<Settings, 'downloadDirectory' | 'askDownloadLocation'>) {
    super();
  }

  get directory(): string {
    return this.preferences?.().downloadDirectory || app.getPath('downloads');
  }

  private items = new Map<string, { entry: DownloadEntry; item: DownloadItem }>();
  private nextId = 1;
  private claimDownload?: (contentsId: number) => DownloadOwner | null;
  private updateSession?: Session;
  private pendingUpdate?: {
    installer: UpdateInstaller;
    started: Promise<void>;
    finish(error?: Error): void;
  };

  bindOwnerResolver(claim: (contentsId: number) => DownloadOwner | null): () => void {
    this.claimDownload = claim;
    return () => {
      if (this.claimDownload === claim) this.claimDownload = undefined;
    };
  }

  attach(session: Session, installers = false) {
    const onDownload = (_event: Event, item: DownloadItem, contents?: WebContents) => {
      const attempt = installers ? this.pendingUpdate : undefined;
      if (installers) {
        const [url, ...redirects] = item.getURLChain();
        if (!attempt || attempt.installer.url !== url ||
            redirects.some(redirect => !releaseAssetOrigins.has(new URL(redirect).origin))) {
          _event.preventDefault();
          attempt?.finish(Error('Unexpected update download'));
          return;
        }
      }
      const owner = !installers && contents ? this.claimDownload?.(contents.id) : null;
      const id = String(this.nextId++);
      let savePath = '';
      const filename = attempt?.installer.filename ?? item.getFilename();
      try {
        const target = this.uniquePath(filename, attempt ? app.getPath('downloads') : this.directory);
        if (!attempt && !owner && this.preferences?.().askDownloadLocation) {
          item.setSaveDialogOptions({ defaultPath: target });
        } else {
          item.setSavePath(target);
          savePath = target;
        }
      } catch {
        if (attempt) {
          _event.preventDefault();
          attempt.finish(Error('Could not save the update'));
          return;
        }
        if (owner) {
          try {
            savePath = this.uniquePath(filename, app.getPath('downloads'));
            item.setSavePath(savePath);
          } catch {
            _event.preventDefault();
            owner.fail('save');
            return;
          }
        } else {
          item.setSaveDialogOptions({ defaultPath: path.join(app.getPath('downloads'), path.basename(filename)) });
        }
      }

      const entry: DownloadEntry = {
        id,
        filename: savePath ? path.basename(savePath) : filename,
        url: attempt?.installer.url ?? item.getURL(),
        savePath,
        state: 'progressing',
        receivedBytes: 0,
        totalBytes: item.getTotalBytes(),
        startedAt: Date.now(),
        paused: false,
        ...(attempt && { installer: true }),
      };
      this.items.set(id, { entry, item });
      this.emit('created', entry, owner?.scope);
      this.emit('change');

      const updateSavePath = () => {
        const selectedPath = item.getSavePath();
        if (!selectedPath) return;
        entry.savePath = selectedPath;
        entry.filename = path.basename(selectedPath);
      };
      item.on('updated', (_e, state) => {
        updateSavePath();
        entry.receivedBytes = item.getReceivedBytes();
        entry.totalBytes = item.getTotalBytes();
        entry.paused = item.isPaused();
        entry.state = state === 'interrupted' ? 'interrupted' : 'progressing';
        if (state === 'interrupted') owner?.fail('transfer');
        this.emit('change');
      });

      item.once('done', (_e, state) => {
        updateSavePath();
        entry.state = state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted';
        entry.receivedBytes = item.getReceivedBytes();
        entry.completedAt = Date.now();
        if(entry.state==='completed')this.emit('completed',entry);
        this.emit('finished',entry);
        if (state === 'interrupted') owner?.fail('transfer');
        this.emit('change');
      });
      attempt?.finish();
    };
    session.on('will-download', onDownload);
    return () => session.removeListener('will-download', onDownload);
  }

  downloadUpdate(installer: UpdateInstaller): Promise<void> {
    const existing = this.list().find(entry => entry.installer && entry.url === installer.url &&
      (entry.state === 'progressing' || (entry.state === 'completed' && fs.existsSync(entry.savePath))));
    if (existing) return Promise.resolve();
    if (this.pendingUpdate) return this.pendingUpdate.started;
    if (!this.updateSession) {
      this.updateSession = session.fromPartition('nabsun-updates');
      this.attach(this.updateSession, true);
    }
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const started = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
    const finish = (error?: Error) => {
      clearTimeout(timer);
      this.pendingUpdate = undefined;
      if (error) reject(error); else resolve();
    };
    const timer = setTimeout(() => finish(Error('Update download did not start')), 15_000);
    this.pendingUpdate = { installer, started, finish };
    try { this.updateSession.downloadURL(installer.url); }
    catch { finish(Error('Could not start the update download')); }
    return started;
  }

  /**
   * Never silently overwrite: "report.pdf" becomes "report (2).pdf", the way
   * every browser handles a repeat download.
   */
  private uniquePath(filename: string, dir: string): string {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    const ext = path.extname(filename);
    const base = path.basename(filename, ext) || 'download';
    let candidate = path.join(dir, `${base}${ext}`);
    let n = 2;
    // A second download can arrive before Chromium creates the first file.
    // Reserve paths already handed to a DownloadItem as well as files on disk.
    while (fs.existsSync(candidate) || [...this.items.values()].some(({ entry }) =>
      process.platform === 'win32'
        ? entry.savePath.toLowerCase() === candidate.toLowerCase()
        : entry.savePath === candidate)) {
      candidate = path.join(dir, `${base} (${n++})${ext}`);
    }
    return candidate;
  }

  list(): DownloadEntry[] {
    return [...this.items.values()].map((v) => v.entry).sort((a, b) => b.startedAt - a.startedAt);
  }

  get activeCount(): number {
    return this.list().filter((d) => d.state === 'progressing').length;
  }

  cancel(id: string) {
    this.items.get(id)?.item.cancel();
  }

  togglePause(id: string) {
    const record = this.items.get(id);
    if (!record) return;
    if (record.item.isPaused()) record.item.resume();
    else record.item.pause();
    this.emit('change');
  }

  open(id: string) {
    const entry = this.items.get(id)?.entry;
    if (entry?.state !== 'completed') return;
    void shell.openPath(entry.savePath).then(error => {
      if (entry.installer && error) dialog.showErrorBox('Could not open the installer',
        'Find the installer in Downloads or download the update again if you moved or deleted it.');
    }).catch(() => {
      if (entry.installer) dialog.showErrorBox('Could not open the installer', 'Open it from your Downloads folder and try again.');
    });
  }

  reveal(id: string) {
    const entry = this.items.get(id)?.entry;
    if (entry?.savePath) shell.showItemInFolder(entry.savePath);
  }

  /** Clears finished rows from the list; the files themselves are untouched. */
  clearFinished() {
    for (const [id, { entry }] of this.items) {
      if (entry.state !== 'progressing') this.items.delete(id);
    }
    this.emit('change');
  }

  openFolder() {
    void shell.openPath(this.directory);
  }
}
