import type { WebContents } from 'electron';
import { privacyPaused, type BrowserPrivacySettings } from './blockedHosts';

// Hide only recognized banners. Leave consent dialogs and their backdrops
// intact so the visitor can answer and the site can release its scroll lock.
const cookieNoticeStyles = `
  html:not([style*="overflow" i])
    body:not(.didomi-popup-open, [style*="overflow" i]):not(:has(
      dialog[open],
      [aria-modal="true"]:not([hidden], [aria-hidden="true"]),
      #onetrust-pc-sdk:not(.ot-hide, [hidden], [aria-hidden="true"]),
      .onetrust-pc-dark-filter:not(.ot-hide, [hidden], [aria-hidden="true"]),
      #didomi-host :is(.didomi-popup-container, .didomi-popup-backdrop)
    )) :is(#onetrust-banner-sdk, #didomi-host .didomi-notice, #klaro .cookie-notice):not([role="dialog"], [role="alertdialog"], [aria-modal="true"])
    { display: none !important; }
`;
export function protectPage(contents: WebContents, getSettings: () => BrowserPrivacySettings): void {
  const protectionApplies = (url: string) => {
    const settings = getSettings();
    return settings.blockFingerprinting && !privacyPaused(url, settings);
  };
  const applyIpPolicy = (url: string) => {
    contents.setWebRTCIPHandlingPolicy(
      protectionApplies(url) ? 'default_public_interface_only' : 'default',
    );
  };
  applyIpPolicy(contents.getURL());
  // Tighten before a protected page can run scripts. Only relax once the
  // destination commits, since a download or failed load can leave the old page in place.
  const tighten = (details: { isMainFrame: boolean; isSameDocument?: boolean; url: string }) => {
    if (details.isMainFrame && !details.isSameDocument && protectionApplies(details.url)) {
      contents.setWebRTCIPHandlingPolicy('default_public_interface_only');
    }
  };
  contents.on('did-start-navigation', tighten);
  contents.on('did-redirect-navigation', tighten);
  contents.on('did-navigate', (_event, url) => applyIpPolicy(url));
  contents.on('did-stop-loading', () => applyIpPolicy(contents.getURL()));

  contents.on('dom-ready', () => {
    const settings = getSettings();
    const url = contents.getURL();
    if (!settings.hideCookieNotices || privacyPaused(url, settings) || !/^https?:\/\//i.test(url)) return;
    // A navigation or tab close can invalidate the document before insertion.
    void contents.insertCSS(cookieNoticeStyles, { cssOrigin: 'user' }).catch(() => {});
  });
}
