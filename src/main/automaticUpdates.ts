import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import { parse } from 'yaml';
import type { AutomaticUpdateStatus } from '../shared/updates';

/** Only signed distribution builds get this embedded, fixed repository configuration. */
export function validUpdateFeed(config: unknown, platform: NodeJS.Platform): boolean {
  if (!config || typeof config !== 'object') return false;
  const { provider, owner, repo, publisherName, host, protocol, private: privateFeed, token } =
    config as Record<string, unknown>;
  return provider === 'github' && owner === 'naveenalavilli' && repo === 'nabsun' &&
    !host && !protocol && !privateFeed && !token &&
    (platform === 'darwin' || (platform === 'win32' && Array.isArray(publisherName) &&
      publisherName.length > 0 && publisherName.every(name => typeof name === 'string' && name.trim())));
}

export function expectedUpdateAssets(version: string, platform: NodeJS.Platform): string[] {
  if (!/^\d+\.\d+\.\d+$/.test(version)) return [];
  if (platform === 'win32') return [`Nabsun-${version}-x64-setup.exe`];
  if (platform === 'darwin') return [`Nabsun-${version}-arm64.zip`, `Nabsun-${version}-x64.zip`];
  return [];
}

export class AutomaticUpdates {
  private status: AutomaticUpdateStatus = { state: 'manual' };
  private versionAttempted?: string;
  private enabled = false;
  private staging = false;

  constructor(private readonly changed: (status: AutomaticUpdateStatus) => void) {
    if (!app.isPackaged || !/^\d+\.\d+\.\d+$/.test(app.getVersion()) || process.env.PORTABLE_EXECUTABLE_FILE) return;
    if (!expectedUpdateAssets(app.getVersion(), process.platform).length ||
        (process.platform === 'win32' && process.arch !== 'x64')) return;
    try {
      const file = path.join(process.resourcesPath, 'app-update.yml');
      if (!validUpdateFeed(parse(fs.readFileSync(file, 'utf8'), { maxAliasCount: 0 }), process.platform)) return;
    } catch {
      return;
    }
    this.enabled = true;
    autoUpdater.logger = null;
    autoUpdater.allowPrerelease = false;
    autoUpdater.allowDowngrade = false;
    autoUpdater.autoDownload = false;
    autoUpdater.disableDifferentialDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('error', () => {
      if (this.status.state !== 'manual') this.setStatus({ state: 'manual' });
    });
  }

  get current(): AutomaticUpdateStatus { return this.status; }

  async stage(version: string, retry: boolean) {
    const assets = expectedUpdateAssets(version, process.platform);
    if (!this.enabled || this.staging || !assets.length || this.status.state !== 'manual' ||
        (!retry && this.versionAttempted === version)) return;
    this.staging = true;
    this.versionAttempted = version;
    this.setStatus({ state: 'downloading', version });
    try {
      const update = await autoUpdater.checkForUpdates();
      const files = update?.updateInfo.files;
      if (!update?.isUpdateAvailable || update.updateInfo.version !== version || !files ||
          files.length !== assets.length ||
          assets.some(asset => !files.some(file => file.url === asset && Number.isSafeInteger(file.size) &&
            file.size! > 0 && /^[A-Za-z0-9+/]{86}==$/.test(file.sha512)))) {
        throw Error('Expected release assets were unavailable.');
      }
      await autoUpdater.downloadUpdate();
      if (this.status.state !== 'manual') this.setStatus({ state: 'ready', version });
    } catch {
      this.setStatus({ state: 'manual' });
    } finally {
      this.staging = false;
    }
  }

  restart() {
    if (this.status.state !== 'ready') throw Error('There is no verified update ready to install.');
    autoUpdater.quitAndInstall(true, true);
  }

  private setStatus(status: AutomaticUpdateStatus) {
    this.status = status;
    this.changed(status);
  }
}
