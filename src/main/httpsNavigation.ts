import type { WebContents } from 'electron';

interface Upgrade {
  requestId: number;
  original: string;
  canContinue: boolean;
  attempted: Set<string>;
}

const upgrades = new WeakMap<WebContents, Upgrade>();
const exceptions = new WeakMap<WebContents, Set<string>>();

function requestUrl(url: URL): string {
  const normalized = new URL(url);
  normalized.hash = '';
  return normalized.href;
}

function localIpv4(first: number, second: number): boolean {
  return first === 127 || first === 10 || (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168);
}

export function isLocalHttpHost(hostname: string): boolean {
  // URL normalizes literal IPv4 and IPv6 before we classify them. Domain names
  // that happen to resolve to private addresses still require HTTPS.
  const host = hostname.replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host === '[::1]') return true;
  const ipv4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (ipv4) return localIpv4(Number(ipv4[1]), Number(ipv4[2]));
  if (/^\[f[cd][a-f\d]{2}:/.test(host)) return true;
  const mapped = /^\[::ffff:([a-f\d]{1,4}):[a-f\d]{1,4}\]$/.exec(host);
  if (!mapped) return false;
  const prefix = Number.parseInt(mapped[1], 16);
  return localIpv4(prefix >> 8, prefix & 255);
}

export function requireHttps(contents: WebContents | undefined, id: number, url: URL, method: string):
  { cancel?: boolean; redirectURL?: string } {
  const current = contents && upgrades.get(contents);
  const sameRequest = current?.requestId === id ? current : undefined;
  if (contents && current && !sameRequest) upgrades.delete(contents);
  if (url.protocol === 'https:') {
    sameRequest?.attempted.add(requestUrl(url));
    return {};
  }
  if (url.protocol !== 'http:' || isLocalHttpHost(url.hostname) ||
      (contents && exceptions.get(contents)?.has(url.origin))) return {};
  // A form body must never be silently replayed against a different URL.
  if (method !== 'GET' && method !== 'HEAD') return { cancel: true };
  const secure = new URL(url);
  secure.protocol = 'https:';
  const destination = requestUrl(secure);
  if (sameRequest?.attempted.has(destination)) {
    sameRequest.attempted.add(requestUrl(url));
    return { cancel: true };
  }
  if (sameRequest) {
    sameRequest.attempted.add(destination);
  } else if (contents) {
    upgrades.set(contents, {
      requestId: id, original: url.href, canContinue: method === 'GET' && !url.username && !url.password,
      attempted: new Set([destination]),
    });
  }
  return { redirectURL: secure.href };
}

export function clearHttpsUpgrade(contents: WebContents): void {
  upgrades.delete(contents);
}

export function failedHttpsUpgrade(contents: WebContents, address: string): Upgrade | null {
  const url = URL.parse(address);
  const upgrade = upgrades.get(contents);
  return url && upgrade?.attempted.has(requestUrl(url)) ? upgrade : null;
}

export function allowHttpSite(contents: WebContents, origin: string): void {
  let sites = exceptions.get(contents);
  if (!sites) {
    sites = new Set();
    exceptions.set(contents, sites);
  }
  sites.add(origin);
}
