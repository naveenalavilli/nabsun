import type { Session } from 'electron';
import { privacyPaused, shouldBlockRequest } from './blockedHosts';
import { requireHttps } from './httpsNavigation';
import type { Settings } from '../shared/types';

export function applyTrackerBlocking(ses: Session, getSettings: () => Settings): void {
  ses.webRequest.onBeforeRequest((details, callback) => {
    const settings = getSettings();
    if (details.resourceType === 'mainFrame') {
      const url = URL.parse(details.url);
      callback(settings.httpsOnly && url ? requireHttps(details.webContents, details.id, url, details.method) : {});
      return;
    }
    let site = '';
    try { site = details.frame?.top?.url ?? ''; } catch { /* The frame has closed. */ }
    // Workers can have an origin without a frame. Use Chromium's initiator
    // metadata, then the owning tab when Chromium did not supply an initiator.
    if (!site) {
      site = details.initiatorOrigin ??
        (details.webContents && !details.webContents.isDestroyed() ? details.webContents.getURL() : '');
    }
    callback({ cancel: shouldBlockRequest(details.url, settings) && !privacyPaused(site, settings) });
  });
}
import {permissionOrigin,type SitePermissions,type SiteCapability} from './sitePermissions';

/**
 * Site capability policy.
 *
 * Deny by default. Only capabilities that grant no access to the user, their
 * data or their devices are auto-granted; everything else — camera, microphone,
 * screen capture, geolocation, clipboard reads, device access — is refused
 * until there is an origin-scoped prompt to ask with.
 *
 * The set is an allowlist rather than a denylist so that a permission added by
 * a future Chromium arrives denied instead of granted. That is the whole point:
 * the previous denylist named six permissions and silently allowed the rest,
 * `media` included.
 */
export const AUTO_GRANT_PERMISSIONS = new Set([
  'fullscreen',
  'pointerLock',
  'keyboardLock',
  'clipboard-sanitized-write',
]);

export function permissionAllowed(permission: string): boolean {
  return AUTO_GRANT_PERMISSIONS.has(permission);
}

/** Origin and permission pairs already reported, so a polling page says it once. */
const reported = new Set<string>();

/**
 * Reports a refusal, at most once per origin and permission.
 *
 * The policy is unchanged - these capabilities are still denied - but saying so
 * on every call buried the console. `permissions.query()` is a passive state
 * read that pages poll continuously: one Google tab produced seventy `media`
 * lines in a single run, which is noise that hides the one denial somebody
 * actually wants to see.
 *
 * So only genuine requests are reported, and only the first of each kind. The
 * set forgets itself once it grows past a session's worth of origins: this is a
 * diagnostic, not an audit log, and an audit log would need to live somewhere
 * better than a console.
 */
function reportDenial(permission: string, origin: string | undefined): void {
  const key = `${origin ?? '?'}|${permission}`;
  if (reported.has(key)) return;
  if (reported.size > 500) reported.clear();
  reported.add(key);
  console.warn(`[security] denied "${permission}" to ${origin || 'an unknown origin'}`);
}

/**
 * Applies the capability policy to a session.
 *
 * Both handlers are required. The request handler answers `getUserMedia()` and
 * friends; the check handler answers `permissions.query()` and decides whether
 * an API is exposed at all. With only the first, a denied capability can still
 * report itself as granted.
 */
export function applyPermissionPolicy(ses: Session,sites?:SitePermissions, report = true): void {
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const allowed = permissionAllowed(permission);
    if(!allowed&&sites){
      const capability:SiteCapability[] = permission==='media'?((details as {mediaTypes?:string[]}).mediaTypes??[]).flatMap(type=>type==='video'?['camera' as const]:type==='audio'?['microphone' as const]:[]):(permission==='geolocation'||permission==='geolocation-approximate')?['location']:permission==='notifications'?['notifications']:permission==='clipboard-read'?['clipboard-read']:[];
      if(capability.length){void sites.request(wc,details?.requestingUrl??wc?.getURL()??'',capability).then(callback,()=>callback(false));return}
    }
    if (!allowed && report) reportDenial(permission, details?.requestingUrl ?? wc?.getURL());
    callback(allowed);
  });

  // Deliberately silent. This answers `permissions.query()`, which is a page
  // asking what the answer *would* be rather than asking for anything, and
  // pages poll it on a timer.
  ses.setPermissionCheckHandler((_wc, permission,requestingOrigin,details) => {
    if(permissionAllowed(permission))return true;
    if(!sites)return false;
    // Chromium may report a serialized origin with a trailing slash. Compare
    // canonical origins so remembered Allow choices also pass passive checks.
    const origin=permissionOrigin(requestingOrigin);
    if(!origin||!_wc||permissionOrigin(_wc.getURL())!==origin)return false;
    if(permission==='media'){
      const media=(details as {mediaType?:string}).mediaType;
      return media==='video'?sites.allowed(origin,'camera',_wc):media==='audio'?sites.allowed(origin,'microphone',_wc):false;
    }
    const capability=(permission==='geolocation'||permission==='geolocation-approximate')?'location':permission==='notifications'?'notifications':permission==='clipboard-read'?'clipboard-read':null;
    return capability?sites.allowed(origin,capability,_wc):false;
  });

  // Device pickers (WebUSB, WebHID, Web Serial, Bluetooth) never resolve to a
  // device: there is no UI here for choosing one, and choosing silently is worse.
  ses.setDevicePermissionHandler(() => false);
  ses.setBluetoothPairingHandler((_details, callback) => callback({ confirmed: false }));
}
