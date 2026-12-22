import type { Settings } from '../shared/types';

export type BrowserPrivacySettings = Pick<Settings, 'blockAds' | 'blockFingerprinting' | 'hideCookieNotices' | 'trackingProtectionExceptions'>;

export function webOrigin(url: string): string | undefined {
  const parsed = URL.parse(url);
  return parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:') ? parsed.origin : undefined;
}

export function privacyPaused(url: string, settings: BrowserPrivacySettings): boolean {
  const origin = webOrigin(url);
  return !!origin && settings.trackingProtectionExceptions.includes(origin);
}

export const BLOCKED_HOSTS = [
  'doubleclick.net',
  'googlesyndication.com',
  'googletagservices.com',
  'google-analytics.com',
  'googletagmanager.com',
  'adservice.google.com',
  'scorecardresearch.com',
  'adnxs.com',
  'criteo.com',
  'taboola.com',
  'outbrain.com',
  'quantserve.com',
  'moatads.com',
  '2mdn.net',
  'adform.net',
  'adsrvr.org',
  'amazon-adsystem.com',
  'bidr.io',
  'bidswitch.net',
  'casalemedia.com',
  'contextweb.com',
  'criteo.net',
  'demdex.net',
  'exelator.com',
  'lijit.com',
  'openx.net',
  'pubmatic.com',
  'rubiconproject.com',
  'serving-sys.com',
  'smartadserver.com',
  'spotxchange.com',
  'teads.tv',
  'yieldmo.com',
  'analytics.twitter.com',
  'bat.bing.com',
  'clarity.ms',
  'hotjar.com',
  'hotjar.io',
  'snap.licdn.com',
  'analytics.tiktok.com',
  'adobedtm.com',
  'mathtag.com',
  'segment.io',
];

const fingerprintHosts = [
  'fpjscdn.net',
  'fpapi.io',
  'fptls.com',
  'fingerprintjs.com',
];

function hostInList(host: string, domains: readonly string[]): boolean {
  return domains.some(domain => host === domain || host.endsWith('.' + domain));
}

export function isBlockedHost(url: string): boolean {
  const parsed = URL.parse(url);
  return !parsed || hostInList(parsed.hostname.replace(/\.$/, ''), BLOCKED_HOSTS);
}

export function shouldBlockRequest(url: string, settings: BrowserPrivacySettings): boolean {
  if (!settings.blockAds && !settings.blockFingerprinting) return false;
  const parsed = URL.parse(url);
  if (!parsed || !['https:', 'http:', 'ws:', 'wss:'].includes(parsed.protocol)) return false;
  const host = parsed.hostname.replace(/\.$/, '');
  const path = parsed.pathname;

  if (settings.blockAds && (
    hostInList(host, BLOCKED_HOSTS) ||
    (host === 'connect.facebook.net' && path.endsWith('/fbevents.js')) ||
    (host === 'www.facebook.com' && (path === '/tr' || path === '/tr/'))
  )) return true;

  // Match only the fingerprinting packages on shared script CDNs.
  if (!settings.blockFingerprinting) return false;
  return hostInList(host, fingerprintHosts) ||
    (host === 'cdn.jsdelivr.net' && /^\/npm\/(?:@|%40)fingerprintjs(?:\/|%2f)fingerprintjs(?:-pro)?(?:[\/@]|$)/i.test(path)) ||
    ((host === 'unpkg.com' || host === 'esm.sh') && /^\/(?:@|%40)fingerprintjs(?:\/|%2f)fingerprintjs(?:-pro)?(?:[\/@]|$)/i.test(path)) ||
    (host === 'cdnjs.cloudflare.com' && /^\/ajax\/libs\/fingerprintjs(?:2)?\//.test(path));
}
