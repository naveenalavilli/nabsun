import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import type { BrowserImportCategory, BrowserImportProfile, ImportBrowser } from '../shared/browserImport';
import type { ProfileData } from './browserProfileReader';

export type ImportProfile = BrowserImportProfile & { directory: string };

/** Each dialog replaces its sender's selection immediately, before disk I/O. */
export class ImportProfileRegistry {
  private readonly sessions = new WeakMap<object, Map<string, ImportProfile>>();

  constructor(private readonly discover = discoverImportProfiles) {}

  async refresh(sender: object): Promise<BrowserImportProfile[]> {
    const session = new Map<string, ImportProfile>();
    this.sessions.set(sender, session);
    const profiles = await this.discover();
    if (this.sessions.get(sender) !== session) return [];
    for (const profile of profiles) session.set(profile.id, profile);
    return profiles.map(({ id, browser, name }) => ({ id, browser, name }));
  }

  resolve(sender: object, id: string) {
    return this.sessions.get(sender)?.get(id);
  }
}

async function smallFile(file: string): Promise<string> {
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return '';
    const buffer = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.toString('utf8', 0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function chromiumNames(root: string): Promise<Record<string, { name?: string }>> {
  try {
    return JSON.parse(await smallFile(path.join(root, 'Local State'))).profile?.info_cache ?? {};
  } catch {
    return {};
  }
}

async function chromiumProfiles(root: string): Promise<{ directory: string; name: string }[]> {
  const names = await chromiumNames(root);
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  return entries.filter(entry => entry.isDirectory() && (entry.name === 'Default' || /^Profile \d+$/.test(entry.name) || Object.hasOwn(names, entry.name)))
    .map(entry => ({ directory: path.join(root, entry.name), name: names[entry.name]?.name ?? entry.name }));
}

async function firefoxProfiles(root: string): Promise<{ directory: string; name: string }[]> {
  const ini = await smallFile(path.join(root, 'profiles.ini')).catch(() => '');
  const mapped = ini.split(/^\[Profile\d+\]\s*$/m).slice(1).flatMap(section => {
    const fields = new Map(section.split(/^\[/m, 1)[0].split(/\r?\n/).map(line => {
      const equals = line.indexOf('=');
      return [line.slice(0, equals), line.slice(equals + 1).trim()];
    }));
    const location = fields.get('Path');
    if (!location) return [];
    return [{ directory: path.resolve(root, location), name: fields.get('Name') || path.basename(location) }];
  });
  const container = path.join(root, 'Profiles');
  const folders = await fs.readdir(container, { withFileTypes: true }).catch(() => []);
  return [...mapped, ...folders.filter(entry => entry.isDirectory()).slice(0, 100)
    .map(entry => ({ directory: path.join(container, entry.name), name: entry.name }))];
}

export async function identifyProfile(directory: string): Promise<'chromium' | 'firefox' | undefined> {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files = new Set(entries.filter(entry => entry.isFile()).map(entry => entry.name));
  if (files.has('places.sqlite') || files.has('sessionstore.jsonlz4')) return 'firefox';
  if (files.has('Bookmarks') || files.has('AccountBookmarks') || files.has('History') ||
      entries.some(entry => entry.isDirectory() && entry.name === 'Sessions')) return 'chromium';
}

export async function discoverImportProfiles(): Promise<ImportProfile[]> {
  const home = os.homedir();
  const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const roaming = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const support = path.join(home, 'Library', 'Application Support');
  const config = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  const roots: [ImportBrowser, string][] = process.platform === 'win32' ? [
    ['Chrome', path.join(local, 'Google', 'Chrome', 'User Data')],
    ['Edge', path.join(local, 'Microsoft', 'Edge', 'User Data')],
    ['Brave', path.join(local, 'BraveSoftware', 'Brave-Browser', 'User Data')],
    ['Vivaldi', path.join(local, 'Vivaldi', 'User Data')],
    ['Firefox', path.join(roaming, 'Mozilla', 'Firefox')],
  ] : process.platform === 'darwin' ? [
    ['Chrome', path.join(support, 'Google', 'Chrome')],
    ['Edge', path.join(support, 'Microsoft Edge')],
    ['Brave', path.join(support, 'BraveSoftware', 'Brave-Browser')],
    ['Vivaldi', path.join(support, 'Vivaldi')],
    ['Firefox', path.join(support, 'Firefox')],
  ] : [
    ['Chrome', path.join(config, 'google-chrome')],
    ['Edge', path.join(config, 'microsoft-edge')],
    ['Brave', path.join(config, 'BraveSoftware', 'Brave-Browser')],
    ['Vivaldi', path.join(config, 'vivaldi')],
    ['Firefox', path.join(home, '.mozilla', 'firefox')],
    ['Firefox', path.join(home, 'snap', 'firefox', 'common', '.mozilla', 'firefox')],
    ['Firefox', path.join(home, '.var', 'app', 'org.mozilla.firefox', '.mozilla', 'firefox')],
  ];
  const seen = new Set<string>();
  const profiles: ImportProfile[] = [];
  for (const [browser, root] of roots) {
    const folders = await (browser === 'Firefox' ? firefoxProfiles(root) : chromiumProfiles(root));
    for (const folder of folders.slice(0, 100)) {
      const directory = await fs.realpath(folder.directory).catch(() => '');
      if (!directory || seen.has(directory) || !await identifyProfile(directory).catch(() => undefined)) continue;
      seen.add(directory);
      profiles.push({ id: randomUUID(), browser, directory, name: String(folder.name).slice(0, 80) });
    }
  }
  return profiles;
}

export async function readImportProfile(directory: string, categories: BrowserImportCategory[]): Promise<ProfileData> {
  const format = await identifyProfile(directory);
  if (!format) throw new Error('Choose a Chromium or Firefox profile folder.');
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'nabsun-import-'));
  const workerPath = path.join(__dirname, '..', 'main', 'browser-profile-worker.js').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  let worker: Worker | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    const importWorker = new Worker(workerPath, {
      workerData: { directory, categories, format, scratch },
      execArgv: ['--no-addons'],
      resourceLimits: { maxOldGenerationSizeMb: 192 },
    });
    worker = importWorker;
    return await new Promise<ProfileData>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Import took too long. Close the other browser and try again.')), 30_000);
      importWorker.once('message', resolve);
      importWorker.once('error', reject);
      importWorker.once('exit', () => reject(new Error('Could not read this browser profile.')));
    });
  } finally {
    clearTimeout(timer);
    await worker?.terminate().catch(() => {});
    await Promise.all(['profile.sqlite', 'profile.sqlite-wal', 'profile.sqlite-shm'].map(file =>
      fs.rm(path.join(scratch, file), { force: true }).catch(() => {})));
    await fs.rmdir(scratch).catch(() => {});
  }
}
