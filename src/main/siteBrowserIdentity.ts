import type { Session, WebContents } from 'electron';

const tabIdentities = new WeakMap<WebContents, (url: string) => string>();
const configuredSessions = new WeakSet<Session>();

function isWhatsAppWeb(url: string): boolean {
  return URL.parse(url)?.origin === 'https://web.whatsapp.com';
}

/** Keep the native identity except for WhatsApp Web's Chrome version check. */
export function applySiteBrowserIdentity(contents: WebContents, needsCompatibility = isWhatsAppWeb): void {
  const session = contents.session;
  const native = session.getUserAgent();
  const compatible = native.replace(/\s+(?:Nabsun|Electron)\/[^\s]+/gi, '');
  if (compatible === native) return;

  const identityFor = (url: string) => needsCompatibility(url) ? compatible : native;
  tabIdentities.set(contents, identityFor);

  const applyToPage = (url: string) => {
    const identity = identityFor(url);
    if (contents.getUserAgent() !== identity) contents.setUserAgent(identity);
  };
  const applyOnNavigation = (event: { url: string; isMainFrame: boolean; isSameDocument: boolean }) => {
    if (event.isMainFrame && !event.isSameDocument) applyToPage(event.url);
  };
  contents.on('did-start-navigation', applyOnNavigation);
  contents.on('will-redirect', applyOnNavigation);
  // Restore the committed page's identity after a failed or cancelled navigation.
  contents.on('did-stop-loading', () => applyToPage(contents.getURL()));

  if (configuredSessions.has(session)) return;
  configuredSessions.add(session);
  // Chromium can keep the previous User-Agent on a redirected request. Choose
  // the header for the request destination without restarting the navigation.
  session.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details, complete) => {
    const choose = details.webContents && tabIdentities.get(details.webContents);
    if (!choose || details.resourceType !== 'mainFrame') {
      complete({});
      return;
    }
    const headers = details.requestHeaders;
    const key = Object.keys(headers).find(name => name.toLowerCase() === 'user-agent') ?? 'User-Agent';
    const identity = choose(details.url);
    complete(headers[key] === identity ? {} : { requestHeaders: { ...headers, [key]: identity } });
  });
}
