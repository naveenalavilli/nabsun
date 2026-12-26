import type { UpdateInstaller, UpdateStatus } from '../shared/updates';

const RELEASE_DOWNLOAD = 'https://github.com/naveenalavilli/nabsun/releases/download';
const ENDPOINT = 'https://api.github.com/repos/naveenalavilli/nabsun/releases/latest';

export function installerSuffix(platform: NodeJS.Platform, arch: string): string | undefined {
  if (platform === 'win32' && arch === 'x64') return 'x64-setup.exe';
  if (platform === 'darwin' && arch === 'arm64') return 'arm64.dmg';
  if (platform === 'darwin' && arch === 'x64') return 'x64.dmg';
  if (platform === 'linux' && arch === 'x64') return process.env.APPIMAGE ? 'linux-x86_64.AppImage' : 'linux-amd64.deb';
}

function installerFor(tag: string, suffix: string, assets: unknown): UpdateInstaller {
  if (!/^v\d+\.\d+\.\d+$/.test(tag) || !Array.isArray(assets)) throw Error('Invalid installer release');
  const filename = `Nabsun-${tag.slice(1)}-${suffix}`;
  const url = `${RELEASE_DOWNLOAD}/${tag}/${filename}`;
  if (!assets.some(asset => asset?.name === filename && asset.browser_download_url === url &&
    asset.state === 'uploaded' && Number.isSafeInteger(asset.size) && asset.size > 0)) {
    throw Error('No published installer');
  }
  return { url, filename };
}

function version(value: string): number[] | null {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[\da-zA-Z.-]+)?$/.exec(value);
  if (!match) return null;
  const parts = match.slice(1, 4).map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}

export function isNewerRelease(candidate: string, current: string): boolean {
  const next = version(candidate);
  // A stable release also supersedes a prerelease of the same version.
  const currentCore = current.split('+')[0];
  const installed = version(currentCore.split('-')[0]);
  if (!next || !installed) throw new Error('Invalid release version');
  for (let i = 0; i < 3; i++) {
    if (next[i] !== installed[i]) return next[i] > installed[i];
  }
  return currentCore.includes('-');
}

export class UpdateChecker {
  private pending?: Promise<UpdateStatus>;
  private cached?: UpdateStatus;
  private checkedAt = 0;
  private installer?: UpdateInstaller;

  constructor(private readonly currentVersion: string, private readonly request: typeof fetch = fetch,
    private readonly now = Date.now, private readonly timeoutMs = 10_000,
    private readonly target = { platform: process.platform, arch: process.arch }) {}

  get availableInstaller(): UpdateInstaller | undefined {
    return this.installer;
  }

  check(manual = false): Promise<UpdateStatus> {
    if (this.pending) return this.pending;
    // Bound manual retries as well as automatic checks to avoid API throttling.
    const ttl = manual || this.cached?.state === 'error' ? 30_000 : 60 * 60_000;
    if (this.cached && this.now() - this.checkedAt < ttl) return Promise.resolve(this.cached);
    this.pending = this.load().then(status => {
      this.cached = status;
      this.checkedAt = this.now();
      return status;
    }).finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async load(): Promise<UpdateStatus> {
    const base = { currentVersion: this.currentVersion };
    try {
      const response = await this.request(ENDPOINT, {
        headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
        signal: AbortSignal.timeout(this.timeoutMs), redirect: 'error', credentials: 'omit',
      });
      if (!response.ok) throw new Error('Release lookup failed');
      const release = await response.json();
      if (release.draft !== false || release.prerelease !== false || typeof release.tag_name !== 'string') {
        throw new Error('Invalid stable release');
      }
      const latestVersion = release.tag_name.replace(/^v/, '');
      if (!isNewerRelease(release.tag_name, this.currentVersion)) {
        this.installer = undefined;
        return { ...base, state: 'current', latestVersion };
      }
      const suffix = installerSuffix(this.target.platform, this.target.arch);
      if (!suffix) return { ...base, state: 'unsupported', latestVersion };
      this.installer = installerFor(release.tag_name, suffix, release.assets);
      return { ...base, state: 'available', latestVersion };
    } catch {
      return { ...base, state: 'error' };
    }
  }
}
