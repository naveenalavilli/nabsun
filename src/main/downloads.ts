import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { app, dialog, session, shell, type DownloadItem, type Session } from 'electron';
import type { DownloadEntry } from '../shared/types';
import type { UpdateInstaller } from '../shared/updates';

const releaseAssetOrigins = new Set([
  'https://release-assets.githubusercontent.com',
  'https://objects.githubusercontent.com',
  'https://github-releases.githubusercontent.com',
]);

/**
 * Download manager.
 *
 * Behaves like Chrome: files go straight to the Downloads folder without a save
 * dialog, with an in-app list to watch progress, open the file, or reveal it.
 * "Save as" flows (the context menu, a page calling downloadURL) still get a
 * dialog because Electron shows one when no save path is set.
 */
export class DownloadManager extends EventEmitter {
  private items = new Map<string, { entry: DownloadEntry; item: DownloadItem }>();
  private nextId = 1;
  private updateSession?: Session;
  private pendingUpdate?: {
    installer: UpdateInstaller;
    started: Promise<void>;
    finish(error?: Error): void;
  };

  attach(session: Session, installers = false) {
    session.on('will-download', (_event, item, contents) => {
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
      const id = String(this.nextId++);
      let savePath: string;
      try {
        savePath = this.uniquePath(attempt?.installer.filename ?? item.getFilename());
        item.setSavePath(savePath);
      } catch (error) {
        _event.preventDefault();
        if (!attempt) throw error;
        attempt.finish(Error('Could not save the update'));
        return;
      }

      const entry: DownloadEntry = {
        id,
        filename: path.basename(savePath),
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
      this.emit('created',entry,contents?.id);
      this.emit('change');

      item.on('updated', (_e, state) => {
        entry.receivedBytes = item.getReceivedBytes();
        entry.totalBytes = item.getTotalBytes();
        entry.paused = item.isPaused();
        entry.state = state === 'interrupted' ? 'interrupted' : 'progressing';
        this.emit('change');
      });

      item.once('done', (_e, state) => {
        entry.state = state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted';
        entry.receivedBytes = item.getReceivedBytes();
        entry.completedAt = Date.now();
        if(entry.state==='completed')this.emit('completed',entry);
        this.emit('finished',entry);
        this.emit('change');
      });
      attempt?.finish();
    });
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
  private uniquePath(filename: string): string {
    const dir = app.getPath('downloads');
    fs.mkdirSync(dir, { recursive: true });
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
    if (entry) shell.showItemInFolder(entry.savePath);
  }

  /** Clears finished rows from the list; the files themselves are untouched. */
  clearFinished() {
    for (const [id, { entry }] of this.items) {
      if (entry.state !== 'progressing') this.items.delete(id);
    }
    this.emit('change');
  }

  openFolder() {
    void shell.openPath(app.getPath('downloads'));
  }
}
