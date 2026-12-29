import type { WebContents } from 'electron';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { VoiceManager } from './voice';

/** UI microphone access exists only for an explicitly approved recording lease.
 * Browser tabs use a separate session and their existing site permissions.
 */
export function installVoicePermissions(contents: WebContents, voice: VoiceManager, uiFile: string) {
  const trusted = (wc: WebContents | null, url: string) => {
    if (!wc || wc !== contents || wc.isDestroyed()) return false;
    try { return path.resolve(fileURLToPath(url)) === path.resolve(uiFile) &&
      path.resolve(fileURLToPath(wc.getURL())) === path.resolve(uiFile); }
    catch { return false; }
  };
  contents.session.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (permission === 'clipboard-sanitized-write') { callback(details.isMainFrame === true && trusted(wc, details.requestingUrl)); return; }
    callback(!!wc && voice.canCapture(wc.id) && permission === 'media' && details.isMainFrame === true &&
      'mediaTypes' in details && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio' &&
      trusted(wc, details.requestingUrl));
  });
  contents.session.setPermissionCheckHandler((wc, permission, _origin, details) => {
    if (permission === 'clipboard-sanitized-write') return details.isMainFrame === true && trusted(wc, wc?.getURL() ?? '');
    return !!wc && voice.canCapture(wc.id) && permission === 'media' && details.mediaType === 'audio' &&
      details.isMainFrame === true && trusted(wc, wc?.getURL() ?? '');
  });
  contents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) voice.stop(contents.id);
  });
  contents.on('render-process-gone', () => voice.stop(contents.id));
}
