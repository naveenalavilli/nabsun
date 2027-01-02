import { CalendarStore } from '../main/calendar';
import { registerCalendarIpc } from '../main/calendarIpc';
/**
 * Exercises the browser as a *browser*: real navigation over HTTP, history,
 * error pages, zoom, tab cycling, reopening a closed tab, session restore and
 * downloads — all against a throwaway local server so the run is deterministic
 * and works offline.
 *
 *   node_modules/electron/dist/electron.exe dist/test/browsing-harness.js
 */
import { createServer, type Server } from 'node:http';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BaseWindow, BrowserWindow, WebContentsView, app, dialog, ipcMain, protocol, session } from 'electron';
import { DownloadManager } from '../main/downloads';
import { exportBookmarkHtml, parseBookmarkExport } from '../main/bookmarkImport';
import { ImportProfileRegistry, readImportProfile, type ImportProfile } from '../main/browserImport';
import { chromiumImportFixture, firefoxImportFixture } from './browserImportFixtures';
import { googleSignInRecoveryUrl } from '../shared/googleSignIn';
import { SavedWorkspaces } from '../main/savedWorkspaces';
import { ChromeExtensionManager } from '../main/integrations/extensions';
import { HistoryStore, searchTemplateFor } from '../main/history';
import { registerInternalProtocol } from '../main/internalPages';
import { handleCommand, suggestedFileName, type IpcDeps } from '../main/ipc';
import { PasswordStore } from '../main/passwords';
import { generatePassword, parsePasswordCsv, passwordCsv, passwordWasExposed, writePasswordCsv } from '../main/passwordTools';
import { isWindowsDefaultBrowser } from '../main/windowsBrowserAssociation';
import { applyPrivateBrowserNetwork, applyPrivatePageZoom, openPrivateWindow } from '../main/privateWindow';
import { defaultNetwork } from '../main/browserNetwork';
import { MIGRATION_MARKER, migrateProfile, rewriteInternalUrl } from '../main/rebrand';
import { shouldBlockRequest } from '../main/blockedHosts';
import { protectPage } from '../main/pagePrivacy';
import { applyPermissionPolicy, applyTrackerBlocking } from '../main/security';
import { applySiteBrowserIdentity } from '../main/siteBrowserIdentity';
import { SettingsStore } from '../main/store';
import { TabManager, delay } from '../main/tabs';

// The app disables these too: in a browser they report on the websites the
// user visits, not on the application, so they bury the harness output.
process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';

// Must match the real app: without this `nabsun://` is an opaque scheme, and
// `getURL()` on those pages comes back empty.
protocol.registerSchemesAsPrivileged([
  { scheme: 'nabsun', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let failures = 0;
function check(name: string, ok: boolean, detail?: string) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `\n      ${detail}`}`);
  if (!ok) failures++;
}

/** Waits for a condition, so tests never depend on a fixed sleep. */
async function until(predicate: () => boolean, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await delay(50);
  }
  return false;
}

function startServer(): Promise<{ server: Server; origin: string }> {
  let retryAvailable = false;
  const server = createServer((req, res) => {
    // Close each socket: Chromium allows only six connections per host, and
    // lingering keep-alive sockets from closed tabs would stall later loads.
    res.setHeader('Connection', 'close');
    if (req.url === '/enable-retry') {
      retryAvailable = true;
      res.end('ready');
    } else if (req.url === '/retry') {
      if (!retryAvailable) req.socket.destroy();
      else {
        res.writeHead(302, { Location: '/page2' });
        res.end();
      }
    } else if (req.url === '/' || req.url === '/index.html' || req.url === '/?private=fixture') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<title>Home Page</title><h1>Home</h1><a id="next" href="/page2">Go to page two</a>');
    } else if (req.url?.endsWith('/nabsun-top-level-fixture')) {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<title>Direct navigation fixture</title>');
    } else if (req.url === '/privacy-modal-fixture') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<style>body.didomi-popup-open { overflow: hidden }</style><body class="didomi-popup-open"><div id="didomi-host"><div class="didomi-notice">Notice</div><div class="didomi-popup-container" role="dialog" aria-modal="true"><button>Choose cookies</button></div><div class="didomi-popup-backdrop">Backdrop</div></div></body>');
    } else if (req.url === '/privacy-fixture') {
      res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "default-src 'none'" });
      res.end('<div id="onetrust-banner-sdk"><button>Accept all</button></div><div id="CybotCookiebotDialog">Cookiebot notice</div><div id="didomi-host"><div class="didomi-notice">Didomi notice</div></div><div id="ordinary-dialog" role="dialog">Sign in</div>');
    } else if (req.url === '/identity') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(req.headers));
    } else if (req.url === '/identity-compat' || req.url === '/identity-native') {
      const header = JSON.stringify(req.headers['user-agent'] ?? '').replace(/</g, '\\u003c');
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<script>window.initialIdentity = [${header}, navigator.userAgent];</script>
        <a id="leave" href="/identity-redirect">Leave the compatibility page</a>`);
    } else if (req.url === '/identity-redirect') {
      res.writeHead(302, { Location: '/identity-native' });
      res.end();
    } else if (req.url === '/popup-post') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<title>Popup POST</title><pre>${JSON.stringify({ method: req.method, body, referrer: req.headers.referer })}</pre>`);
      });
    } else if (req.url === '/page2') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<title>Page Two</title><h1>Second page</h1>');
    } else if (req.url === '/self-closing') {
      // What an expired session does at the end of an SSO or logout flow.
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(
        `<title>Session over</title><h1>Signed out</h1>
         <script>setTimeout(() => window.close(), 50);</script>`,
      );
    } else if (req.url?.startsWith('/login')) {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(
        `<title>Sign in</title><h1>Sign in</h1>
         <form id="f" action="/done" method="get">
           <label for="email">Email</label>
           <input id="email" name="email" type="text" value="${req.url.includes('other-user') ? 'other@example.com' : ''}" />
           <input id="pw" name="password" type="password" autocomplete="${req.url.includes('signup') ? 'new-password' : 'current-password'}" />
           <button type="submit">Log in</button>
         </form>`,
      );
    } else if (req.url === '/file.txt') {
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-disposition': 'attachment; filename="notes.txt"',
        'content-length': '11',
      });
      res.end('hello world');
    } else {
      res.writeHead(404, { 'content-type': 'text/html' });
      res.end('<title>Missing</title>not found');
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, origin: `http://127.0.0.1:${port}` });
    });
  });
}

app.whenReady().then(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-browse-'));
  app.setPath('userData', tmp);
  // Keep downloads out of the real Downloads folder.
  const downloadDir = path.join(tmp, 'downloads');
  fs.mkdirSync(downloadDir, { recursive: true });
  app.setPath('downloads', downloadDir);

  const { server, origin } = await startServer();
  const history = new HistoryStore();
  const downloadPreferences = { downloadDirectory: '', askDownloadLocation: false };
  const downloads = new DownloadManager(() => downloadPreferences);

  const ses = session.fromPartition('persist:browse-harness');
  const privacySettings = new SettingsStore();
  // Populated, and hostile. The old fixture was `[]`, which has no quotes to
  // corrupt — so HTML-escaping the JSON inside a <script> block went unnoticed
  // while it broke every real history page.
  const historyFixture = JSON.stringify([
    {
      url: 'http://example.com/a?x=1&y=2',
      title: 'A "quoted" & <tagged> title </script><b>x</b>',
      visitedAt: Date.now(),
    },
    { url: 'http://example.com/b', title: 'Second entry', visitedAt: Date.now() },
  ]);
  registerInternalProtocol(
    ses,
    // THEME is what the shipped app substitutes; without it the attribute
    // would keep its literal placeholder and the theme check below would be
    // testing a state no user ever sees.
    () => ({
      HISTORY_JSON: historyFixture,
      TOP_SITES_JSON: JSON.stringify([{ url: origin, title: 'Fixture favourite' }]),
      HOME_SEARCH_URL: JSON.stringify(searchTemplateFor(privacySettings.get())),
      THEME: 'light',
    }),
    path.join(__dirname, '..', 'pages'),
  );
  downloads.attach(ses);
  // The same policy the real app applies, so this harness tests what ships.
  applyPermissionPolicy(ses);
  applyTrackerBlocking(ses, () => privacySettings.get());

  const window = new BaseWindow({ show: false, width: 1200, height: 800 });
  const tabs = new TabManager({
    window,
    preloadPath: path.join(__dirname, '..', 'preload', 'page.js'),
    partition: 'persist:browse-harness',
    history,
    privacySettings: () => privacySettings.get(),
    homepage: `${origin}/`,
    onFindResult: () => {},
  });
  tabs.setBounds({ x: 0, y: 0, width: 1200, height: 800 });
  const calendar = new CalendarStore();
  calendar.importLegacy(null);
  registerCalendarIpc(calendar, () => tabs.all.flatMap(tab => tab.liveWc ? [tab.liveWc] : []));

  try {
    const visitedAt = Date.now() - 60_000;
    {
      const scans: Array<(value: ImportProfile[]) => void> = [];
      const registry = new ImportProfileRegistry(() => new Promise(resolve => scans.push(resolve)));
      const sender = {}, other = {};
      const oldScan = registry.refresh(sender);
      const latest = registry.refresh(sender);
      const separate = registry.refresh(other);
      const profile: ImportProfile = { id: 'new', name: 'Personal', browser: 'Chrome', directory: tmp };
      scans[1]([profile]);
      scans[2]([{ ...profile, id: 'other' }]);
      scans[0]([{ ...profile, id: 'old' }]);
      const [stale, current] = await Promise.all([oldScan, latest, separate]);
      check('reopening import ignores late discovery and keeps profile paths private',
        !stale.length && current[0].id === 'new' && !('directory' in current[0]) &&
        registry.resolve(sender, 'new') === profile && !registry.resolve(sender, 'old') &&
        !registry.resolve(sender, 'other') && !!registry.resolve(other, 'other'));
      const pending = registry.refresh(sender);
      check('profile IDs expire before the next scan completes', !registry.resolve(sender, 'new'));
      scans[3]([]);
      await pending;
    }
    const chromiumProfile = path.join(tmp, 'chromium-profile');
    const sourceDb = chromiumImportFixture(chromiumProfile, visitedAt);
    try {
      const imported = await readImportProfile(chromiumProfile, ['bookmarks', 'history', 'tabs']);
      check('direct Chromium profile import reads a live WAL, bookmark folders, and current open tabs',
        !imported.failed.length && imported.bookmarks[0]?.title === 'Été' && imported.bookmarks.length === 2 &&
        imported.bookmarks[1].url === 'https://synced-bookmark.example/' &&
        imported.bookmarks[0].folder === 'Favorites' && imported.history.length === 1 &&
        imported.history[0].visitedAt === visitedAt && imported.tabs.length === 1 && imported.tabs[0].title === 'Active tab');
      check('profile import merges the original visit time and count without duplicating visits',
        history.importVisits(imported.history) === 1 && history.importVisits(imported.history) === 0 &&
        history.search('visited.example')[0]?.visitCount === 3);
      history.record('https://legacy-history.example', 'Existing visit');
      history.record('https://legacy-history.example/', 'Existing normalized visit');
      history.importVisits([{ url: 'https://unrelated-import.example/', title: 'Another import', visitedAt, visitCount: 1 }]);
      check('importing history preserves existing entries with distinct recorded addresses', history.search('legacy-history.example').length === 2);
      const workspaces = new SavedWorkspaces();
      check('imported tabs are saved once without opening websites', workspaces.importTabs('Imported profile fixture', imported.tabs).count === 1 &&
        workspaces.importTabs('Imported profile fixture', imported.tabs).count === 0 && tabs.states.length === 0);
      workspaces.remove(workspaces.list()[0].id);
      history.removeEntry(history.search('visited.example')[0].id);
      const file = path.join(chromiumProfile, 'Sessions', 'Session_1234');
      const bytes = fs.readFileSync(file);
      bytes.writeUInt32LE(5, 4);
      fs.writeFileSync(file, bytes);
      const protectedSession = await readImportProfile(chromiumProfile, ['tabs']);
      check('encrypted tab sessions remain unavailable without affecting other categories',
        protectedSession.tabs.length === 0 && protectedSession.unavailable.includes('tabs'));
      fs.writeFileSync(path.join(chromiumProfile, 'AccountBookmarks'), '{invalid');
      const partialBookmarks = await readImportProfile(chromiumProfile, ['bookmarks']);
      check('valid local bookmarks survive a damaged account bookmark file',
        partialBookmarks.bookmarks.length === 1 && partialBookmarks.failed.includes('bookmarks'));
    } finally {
      sourceDb.close();
    }
    const firefoxProfile = path.join(tmp, 'firefox-profile');
    firefoxImportFixture(firefoxProfile, visitedAt);
    const firefoxImport = await readImportProfile(firefoxProfile, ['bookmarks', 'history', 'tabs']);
    check('direct Firefox import reads Places and the active tab entries and excludes private windows',
      !firefoxImport.failed.length && firefoxImport.bookmarks[0]?.folder === 'Travel' && firefoxImport.history[0]?.visitedAt === visitedAt &&
      firefoxImport.tabs.length === 1 && firefoxImport.tabs[0]?.url === 'https://firefox-tab.example/');

    const zoomed = tabs.create(origin);
    await until(() => zoomed.wc.getURL() === origin + '/' && !zoomed.wc.isLoading());
    tabs.setDefaultPageZoom(125);
    const zoomIs = (factor: number, tab = zoomed) => Math.abs(tab.wc.getZoomFactor() - factor) < 0.01;
    check('default zoom updates open tabs and a manual adjustment takes priority', zoomIs(1.25));
    tabs.zoom(zoomed.id, 'in');
    const manual = zoomed.wc.getZoomFactor();
    tabs.setDefaultPageZoom(150);
    await zoomed.wc.loadURL(origin + '/page2');
    const manualStayed = zoomIs(manual) && manual > 1.25;
    tabs.zoom(zoomed.id, 'reset');
    const resetToDefault = zoomIs(1.5);
    const another = tabs.create(origin);
    await until(() => another.wc.getURL() === origin + '/' && !another.wc.isLoading());
    check('zoom reset returns to the preference and new tabs use it independently', manualStayed && resetToDefault && zoomIs(1.5, another));
    await another.wc.loadURL('nabsun://home');
    check('default page zoom leaves built-in pages at normal size', zoomIs(1, another));
    tabs.close(another.id);
    tabs.close(zoomed.id);
    tabs.setDefaultPageZoom(100);
    history.clear();

    const imports = parseBookmarkExport('<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><DT><A HREF="https://example.com/?a=1&amp;b=2">Example &amp; more</A><DT><A HREF="file:///example.html">Local file</A></DL>');
    check('HTML bookmark import decodes entities and skips local files',
      imports.length === 1 && imports[0].title === 'Example & more' && imports[0].url === 'https://example.com/?a=1&b=2');
    check('bookmark import saves once and skips duplicates',
      history.importBookmarks(imports) === 1 && history.importBookmarks(imports) === 0);
    const escapedBookmark = history.addBookmark('https://export.example/?a=1&b=2', '<script> & "Été"', 'Trips < &');
    const exported = exportBookmarkHtml([escapedBookmark]);
    const restoredBookmark = parseBookmarkExport(exported)[0];
    check('bookmark export escapes markup and round-trips Unicode and URL parameters',
      !exported.includes('<script>') && restoredBookmark.title === escapedBookmark.title && restoredBookmark.url === escapedBookmark.url);
    history.removeBookmark(escapedBookmark.id);
    history.removeBookmark(history.bookmarks().find(bookmark => bookmark.folder === 'Imported bookmarks')!.id);
    const previous = history.search('', 500);
    const pruneStart = Date.now();
    history.record('https://prune-entry.example/', 'An entry to remove');
    const removed = history.search('prune-entry.example')[0];
    history.removeEntry(removed.id);
    check('removing an individual entry removes its index and makes the next visit fresh',
      !history.search('prune-entry.example').length);
    history.record(removed.url, removed.title);
    check('recording a removed URL starts with one visit',
      history.search('prune-entry.example')[0].visitCount === 1);
    history.removeRange(pruneStart, Date.now());
    check('history pruning only removes entries last visited in the range',
      JSON.stringify(history.search('', 500)) === JSON.stringify(previous));
    const protections = privacySettings.get();
    const pausedSite = 'https://paused.example';
    const protectedSite = 'https://protected.example';
    const scoped = { ...protections, trackingProtectionExceptions: [pausedSite] };
    let committedUrl = protectedSite;
    let ipPolicy = '';
    const navigation = Object.assign(new EventEmitter(), {
      getURL: () => committedUrl,
      setWebRTCIPHandlingPolicy: (value: string) => { ipPolicy = value; },
    });
    protectPage(navigation as unknown as Electron.WebContents, () => scoped);
    navigation.emit('did-start-navigation', { isMainFrame: true, url: pausedSite });
    navigation.emit('did-redirect-navigation', { isMainFrame: true, url: pausedSite + '/download' });
    navigation.emit('did-stop-loading');
    check('an uncommitted navigation to a paused site never relaxes the current page', ipPolicy === 'default_public_interface_only');
    committedUrl = pausedSite;
    navigation.emit('did-navigate', {}, pausedSite);
    check('a paused site relaxes WebRTC policy after commit', ipPolicy === 'default');

    type RequestFixture = { resourceType: 'script' | 'mainFrame'; url: string; initiatorOrigin?: string; method?: string };
    let blockRequest!: (request: RequestFixture, respond: (result: { cancel?: boolean; redirectURL?: string }) => void) => void;
    const workerSession = {
      webRequest: { onBeforeRequest: (handler: typeof blockRequest) => { blockRequest = handler; } },
    };
    let httpsOnly = false;
    applyTrackerBlocking(workerSession as unknown as Electron.Session, () => ({ ...scoped, httpsOnly }));
    const cancelled = (initiatorOrigin?: string) => {
      let cancel = false;
      blockRequest({ resourceType: 'script', url: 'https://doubleclick.net/ads', initiatorOrigin },
        result => { cancel = result.cancel === true; });
      return cancel;
    };
    check('frameless requests honor only an attributed site exception',
      !cancelled(pausedSite) && cancelled(protectedSite) && cancelled());
    const mainRequest = (method: string) => {
      let outcome: { cancel?: boolean; redirectURL?: string } = {};
      blockRequest({ resourceType: 'mainFrame', url: 'http://site.example:8080/path?q=x', method }, value => { outcome = value; });
      return outcome;
    };
    check('HTTP stays available when HTTPS-only is off', !mainRequest('GET').redirectURL);
    httpsOnly = true;
    check('HTTPS-only upgrades retrieval and blocks insecure form submission',
      mainRequest('GET').redirectURL === 'https://site.example:8080/path?q=x' && mainRequest('POST').cancel === true);
    for (const host of ['localhost', 'api.localhost', '127.8.0.1', '10.0.2.1', '172.31.1.1', '192.168.1.1',
      '[::1]', '[fc00::2]', '[fd12::3]', '[::ffff:127.0.0.1]']) {
      let redirect: string | undefined;
      blockRequest({ resourceType: 'mainFrame', url: `http://${host}:8000/`, method: 'GET' },
        result => { redirect = result.redirectURL; });
      check(`HTTPS-only keeps ${host} reachable over HTTP`, redirect === undefined);
    }
    httpsOnly = false;
    check('blocking matches exact domains and subdomains, not lookalike domains',
      shouldBlockRequest('https://ads.doubleclick.net./serve', protections) &&
      !shouldBlockRequest('https://notdoubleclick.net/serve', protections) &&
      !shouldBlockRequest('https://doubleclick.net.example.com/serve', protections));
    check('fingerprinting can be disabled separately and shared CDNs remain usable',
      shouldBlockRequest('https://cdn.jsdelivr.net/npm/@fingerprintjs/fingerprintjs@4/dist/fp.min.js', protections) &&
      !shouldBlockRequest('https://cdn.jsdelivr.net/npm/lodash/lodash.min.js', protections) &&
      !shouldBlockRequest('https://fpjscdn.net/script.js', { ...protections, blockFingerprinting: false }) &&
      shouldBlockRequest('https://fpjscdn.net/script.js', { ...protections, blockAds: false }) &&
      !shouldBlockRequest('https://doubleclick.net/ads', { ...protections, blockAds: false }) &&
      !shouldBlockRequest('nabsun://settings', protections));
    const privacyUrl = origin + '/privacy-fixture';
    const regularPrivacyTab = tabs.create(privacyUrl);
    const noticeHidden = `(() => {
      const notices = ['#onetrust-banner-sdk', '#didomi-host .didomi-notice'];
      const dialog = document.querySelector('#ordinary-dialog');
      return notices.every(selector => {
        const notice = document.querySelector(selector);
        return notice && getComputedStyle(notice).display === 'none';
      }) && getComputedStyle(dialog).display !== 'none' && !document.cookie;
    })()`;
    await until(() => regularPrivacyTab.url === privacyUrl && !regularPrivacyTab.wc.isLoading());
    check('regular tabs hide known notices without hiding ordinary dialogs or setting cookies',
      await regularPrivacyTab.wc.executeJavaScript(noticeHidden));
    check('regular tabs limit WebRTC local addresses',
      regularPrivacyTab.wc.getWebRTCIPHandlingPolicy() === 'default_public_interface_only');
    const workspaceStore = new SavedWorkspaces();
    const saved = workspaceStore.save('Fixture trip', [regularPrivacyTab.id], tabs, 'test-chat');
    check('a saved workspace keeps its associated conversation', new SavedWorkspaces().list().some(entry =>
      entry.id === saved.id && entry.chatId === 'test-chat'));
    privacySettings.save({ trackingProtectionExceptions: [origin] });
    await regularPrivacyTab.wc.loadURL(privacyUrl);
    check('pausing protection for one site keeps its banner visible and restores default WebRTC',
      await regularPrivacyTab.wc.executeJavaScript("getComputedStyle(document.querySelector('#onetrust-banner-sdk')).display !== 'none'") &&
      regularPrivacyTab.wc.getWebRTCIPHandlingPolicy() === 'default');
    privacySettings.save({ trackingProtectionExceptions: [] });
    await regularPrivacyTab.wc.loadURL(origin + '/privacy-modal-fixture');
    check('a modal consent wall, its backdrop and its scroll lock remain intact',
      await regularPrivacyTab.wc.executeJavaScript(`(() => {
        const shown = selector => getComputedStyle(document.querySelector(selector)).display !== 'none';
        return shown('.didomi-popup-container') && shown('.didomi-popup-backdrop') &&
          shown('.didomi-notice') && getComputedStyle(document.body).overflow === 'hidden';
      })()`));
    await ses.setProxy({ mode: 'fixed_servers', proxyRules: origin });
    const rejectTunnel: Parameters<typeof server.on>[1] = (_request, socket) => {
      socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
    };
    server.on('connect', rejectTunnel);
    try {
      const listedUrl = 'http://insights.hotjar.com/nabsun-top-level-fixture';
      await regularPrivacyTab.wc.loadURL(listedUrl);
      check('direct navigation to a listed host succeeds with blocking enabled',
        regularPrivacyTab.wc.getURL() === listedUrl && regularPrivacyTab.wc.getTitle() === 'Direct navigation fixture');
      privacySettings.save({ httpsOnly: true });
      await regularPrivacyTab.wc.loadURL(origin + '/page2');
      check('HTTPS-only keeps a real local HTTP server reachable', regularPrivacyTab.wc.getTitle() === 'Page Two');

      const fixtureHttp = 'http://plain.example/nabsun-top-level-fixture';
      const fixtureHttps = 'https://plain.example/nabsun-top-level-fixture';
      const loadError = async (url: string) => {
        await regularPrivacyTab.wc.loadURL(url).catch(() => {});
        await until(() => regularPrivacyTab.wc.getURL().startsWith('nabsun://error/') && !regularPrivacyTab.wc.isLoading());
        return new URL(regularPrivacyTab.wc.getURL()).searchParams;
      };
      const upgraded = await loadError(fixtureHttp);
      check('a failed upgrade shows the original HTTP address and a continuation', upgraded.get('url') === fixtureHttp &&
        upgraded.get('code') === 'NABSUN_HTTPS_ONLY' && upgraded.get('allowHttp') === '1', String(upgraded));
      const direct = await loadError(fixtureHttps);
      check('a subsequent directly entered HTTPS failure keeps its Chromium error', direct.get('url') === fixtureHttps &&
        direct.get('code') === 'ERR_TUNNEL_CONNECTION_FAILED' && !direct.get('allowHttp'), String(direct));
      const submitSearch = async (query: string) => {
        await regularPrivacyTab.wc.loadURL('nabsun://home');
        await regularPrivacyTab.wc.executeJavaScript(`document.querySelector('#q').value = ${JSON.stringify(query)};
          document.querySelector('#search').requestSubmit(); true`).catch(() => {});
        await until(() => regularPrivacyTab.wc.getURL().startsWith('nabsun://error/') && !regularPrivacyTab.wc.isLoading());
        return new URL(regularPrivacyTab.wc.getURL()).searchParams.get('url');
      };
      privacySettings.save({ searchEngine: 'custom', customSearchUrl: 'https://find.example/?q={query}&filter=%22' });
      check('New Tab search preserves the custom template and encodes the search term',
        await submitSearch('red & blue') === 'https://find.example/?q=red%20%26%20blue&filter=%22');
      privacySettings.save({ searchEngine: 'duckduckgo' });
      check('New Tab uses DuckDuckGo after the search engine is changed',
        await submitSearch('red & blue') === 'https://duckduckgo.com/?q=red%20%26%20blue');
      await loadError(fixtureHttp);
      const showMessageBox = dialog.showMessageBox;
      let answer = 0;
      let prompts = 0;
      dialog.showMessageBox = async () => {
        prompts++;
        return { response: answer, checkboxChecked: false };
      };
      try {
        const continueHttp = (tab: typeof regularPrivacyTab) =>
          tab.wc.executeJavaScript('window.nabsunHttpsError.continueToHttp()');
        await continueHttp(regularPrivacyTab);
        check('declining the native prompt keeps the HTTPS warning open', prompts === 1 &&
          regularPrivacyTab.wc.getURL().startsWith('nabsun://error/'));
        answer = 1;
        await continueHttp(regularPrivacyTab).catch(() => {});
        check('confirming the native prompt opens the original HTTP site', await until(() =>
          regularPrivacyTab.wc.getURL() === fixtureHttp && regularPrivacyTab.wc.getTitle() === 'Direct navigation fixture'));
        const otherTab = tabs.create(fixtureHttp);
        try {
          check('an HTTP exception stays in the tab where the user confirmed it',
            await until(() => otherTab.wc.getURL().includes('code=NABSUN_HTTPS_ONLY')));
        } finally {
          tabs.close(otherTab.id);
        }
        const otherSite = await loadError(fixtureHttp.replace('plain.example', 'other.example'));
        check('an HTTP exception does not carry to another site in the same tab',
          otherSite.get('code') === 'NABSUN_HTTPS_ONLY', String(otherSite));
      } finally {
        dialog.showMessageBox = showMessageBox;
      }
    } finally {
      privacySettings.save({ httpsOnly: false, searchEngine: 'google', customSearchUrl: '' });
      server.off('connect', rejectTunnel);
      await ses.setProxy({ mode: 'system' });
      await ses.closeAllConnections();
    }
    await regularPrivacyTab.wc.loadURL(privacyUrl);
    const adBlocked = await ses.fetch('https://adsrvr.org/nabsun-fixture').then(() => false, error =>
      String(error).includes('ERR_BLOCKED_BY_CLIENT'));
    check('the browser session cancels requests to known ad hosts', adBlocked);
    privacySettings.save({ hideCookieNotices: false, blockFingerprinting: false });
    const reloaded = new Promise<void>(resolve => regularPrivacyTab.wc.once('did-finish-load', () => resolve()));
    regularPrivacyTab.wc.reload();
    await reloaded;
    check('reloading after turning protections off restores the notice and normal WebRTC policy',
      await regularPrivacyTab.wc.executeJavaScript("getComputedStyle(document.querySelector('#onetrust-banner-sdk')).display !== 'none'") &&
      regularPrivacyTab.wc.getWebRTCIPHandlingPolicy() === 'default');
    tabs.close(regularPrivacyTab.id);
    privacySettings.save({ hideCookieNotices: true, blockFingerprinting: true });
    const privateSettings = new SettingsStore();
    privateSettings.save({ defaultPageZoom: 125 });
    const privateWindow = await openPrivateWindow(() => privateSettings.get());
    if (!privateWindow) throw new Error('Private window closed during startup');
    const { tabs: privateTabs, privateSession, window: privateHost } = privateWindow;
    const privateUrl = origin + '/?private=fixture';
    try {
      await ses.cookies.set({ url: origin, name: 'regular', value: 'yes' });
      const privateTab = privateTabs.active!;
      await until(() => !privateTab.wc.isLoading());
      await privateTab.wc.loadURL(origin);
      const zoomOnOpen = await until(() => zoomIs(1.25, privateTab), 2000);
      const initialFactor = privateTab.wc.getZoomFactor();
      applyPrivatePageZoom(150);
      const zoomAfterChange = await until(() => zoomIs(1.5, privateTab), 2000);
      check('private pages inherit the default and receive changes while open', zoomOnOpen && zoomAfterChange,
        `after navigation ${initialFactor}, after Settings change ${privateTab.wc.getZoomFactor()}`);
      applyPrivatePageZoom(100);
      privateSettings.save({ defaultPageZoom: 100 });
      const privateChrome = privateHost.contentView.children[0] as WebContentsView;
      privateSettings.save({ httpsOnly: true });
      server.on('connect', rejectTunnel);
      await privateSession.setProxy({ mode: 'fixed_servers', proxyRules: origin });
      try {
        await privateTab.wc.loadURL('http://private-fixture.example/nabsun-top-level-fixture').catch(() => {});
        const privateWarning = await until(() =>
          privateTab.wc.getURL().includes('code=NABSUN_HTTPS_ONLY') && !privateTab.wc.isLoading());
        const privateControls = await privateTab.wc.executeJavaScript(`({
          visible: document.querySelector('#continue-http')?.hidden === false,
          bridge: typeof window.nabsunHttpsError?.continueToHttp,
          otherControls: Boolean(window.nabsun || window.privateBrowser),
        })`);
        check('private HTTPS-only mode shows the same continuation without exposing browser or assistant controls',
          privateWarning && privateControls.visible && privateControls.bridge === 'function' && !privateControls.otherControls,
          `${privateTab.wc.getURL()} ${JSON.stringify(privateControls)}`);
      } finally {
        privateSettings.save({ httpsOnly: false });
        server.off('connect', rejectTunnel);
        await privateSession.setProxy({ mode: 'system' });
        await privateSession.closeAllConnections();
      }
      await privateTab.wc.loadURL(privacyUrl);
      check('private tabs hide known notices and limit WebRTC local addresses',
        await privateTab.wc.executeJavaScript(noticeHidden) &&
        privateTab.wc.getWebRTCIPHandlingPolicy() === 'default_public_interface_only');
      const fingerprintBlocked = await privateSession.fetch('https://fpjscdn.net/nabsun-fixture').then(() => false, error =>
        String(error).includes('ERR_BLOCKED_BY_CLIENT'));
      check('the private session cancels requests to known fingerprinting hosts', fingerprintBlocked);
      await privateChrome.webContents.executeJavaScript(`
        document.querySelector('#address').value = ${JSON.stringify(privateUrl)};
        document.querySelector('#toolbar').requestSubmit();
      `);
      check('a private tab loads in an in-memory session',
        await until(() => privateTab.url === privateUrl) && privateSession.storagePath === null);
      check('private pages receive neither regular cookies nor the Assistant preload',
        await privateTab.wc.executeJavaScript("!document.cookie.includes('regular=') && !window.nabsun && !window.privateBrowser"));
      const privateDownloadsDir = path.join(tmp, 'private-downloads');
      privateSettings.save({ downloadDirectory: privateDownloadsDir });
      await privateChrome.webContents.executeJavaScript(`
        window.privateBrowser.onDownloadCount(count => { if (count) window.sawPrivateDownload = true; });
        true;
      `);
      privateTab.wc.downloadURL(origin + '/file.txt');
      const privateFile = path.join(privateDownloadsDir, 'notes.txt');
      check('private download progress is visible without adding the file to the regular Downloads list',
        await until(() => fs.existsSync(privateFile) && fs.readFileSync(privateFile, 'utf8') === 'hello world') &&
        await privateChrome.webContents.executeJavaScript('window.sawPrivateDownload === true') &&
        !downloads.list().some(entry => entry.savePath === privateFile));
      await privateTab.wc.executeJavaScript("document.querySelector('#next').click()");
      check('the private address bar follows links after submitting an address',
        await until(() => privateTab.url === origin + '/page2') &&
        await privateChrome.webContents.executeJavaScript(`new Promise(resolve => {
          const expected = ${JSON.stringify(origin + '/page2')};
          const check = setInterval(() => {
            if (document.querySelector('#address').value !== expected) return;
            clearInterval(check);
            resolve(true);
          }, 20);
          setTimeout(() => { clearInterval(check); resolve(false); }, 1000);
        })`));
      privateSettings.save({ blockAds: true });
      const blocked = await privateSession.fetch('https://sub.doubleclick.net/tracker')
        .then(() => '', error => String(error));
      check('tracker blocking also applies to an open private window', blocked.includes('ERR_BLOCKED_BY_CLIENT'), blocked);
      const badPrivateUrl = 'http://private-does-not-exist.invalid/';
      privateTabs.navigate(privateTab.id, badPrivateUrl);
      check('a mistyped domain shows one private error page and retains its address',
        await until(() => privateTab.wc.getURL().startsWith('nabsun://error/') && !privateTab.wc.isLoading()) &&
        privateTab.state.url === badPrivateUrl &&
        await privateTab.wc.executeJavaScript("document.querySelector('h1')?.textContent.length > 0"),
        JSON.stringify({ committed: privateTab.wc.getURL(), visible: privateTab.state.url }));
      privateTabs.navigate(privateTab.id, privateUrl);
      await until(() => privateTab.wc.getURL() === privateUrl && !privateTab.wc.isLoading());
      await privateSession.cookies.set({ url: origin, name: 'private', value: 'yes' });
      await privateTab.wc.executeJavaScript("window.open('/page2', '_blank'); true");
      check('private automatic popups are blocked by default',privateTabs.all.length===1 && privateTab.blockedPopups===1);
      privateTab.wc.emit('before-input-event',{}, {type:'keyDown',key:'Enter'});
      await privateTab.wc.executeJavaScript("window.open('/page2', '_blank'); true");
      check('popups stay in private tabs and share only the private session',
        await until(() => privateTabs.all.length === 2 && privateTabs.active?.url.endsWith('/page2') === true) &&
        privateTabs.active?.wc.session === privateSession &&
        await privateTabs.active.wc.executeJavaScript("document.cookie.includes('private=')"));
      check('private visits and cookies do not enter regular history, restore, or storage',
        !history.search('', 100).some(entry => entry.url.includes('private=fixture')) &&
        !tabs.snapshot().urls.includes(privateUrl) &&
        !(await ses.cookies.get({ url: origin, name: 'private' })).length);
      const popup = privateTabs.active!;
      const closeTab = privateWindow.menu.getMenuItemById('close-private-tab');
      const closeWindow = privateWindow.menu.getMenuItemById('close-private-window');
      check('private tabs and windows have distinct close accelerators',
        closeTab?.accelerator === 'CmdOrCtrl+W' && closeWindow?.accelerator === 'CmdOrCtrl+Shift+W');
      privateTabs.activate(privateTab.id);
      closeTab?.click();
      check('the close-tab menu action keeps the window and other tabs open',
        await until(() => privateTabs.all.length === 1) && !privateHost.isDestroyed());
      await popup.wc.executeJavaScript('setTimeout(() => window.close(), 0); true');
      check('closing the last private popup leaves a usable New Tab',
        await until(() => privateTabs.all.length === 1 && privateTabs.active?.id !== popup.id));
      await applyPrivateBrowserNetwork({ ...defaultNetwork, mode: 'manual', proxy: '127.0.0.1:19276' });
      check('open private windows receive proxy changes',
        (await privateSession.resolveProxy('https://example.com/')).includes('127.0.0.1:19276'));
      await applyPrivateBrowserNetwork({ ...defaultNetwork, mode: 'direct' });
      const draftTab = privateTabs.active!;
      privateTabs.navigate(draftTab.id, privateUrl);
      await until(() => draftTab.wc.getURL() === privateUrl && !draftTab.wc.isLoading());
      const draftChrome = privateChrome.webContents;
      await draftChrome.executeJavaScript(`(() => {
        const input = document.querySelector('#address');
        input.focus();
        input.value = 'my in-progress search';
        input.dispatchEvent(new Event('input'));
        input.blur();
      })()`);
      privateTabs.navigate(draftTab.id, origin + '/page2');
      await until(() => draftTab.wc.getURL() === origin + '/page2');
      check('navigation and blur preserve a private address draft',
        await draftChrome.executeJavaScript("document.querySelector('#address').value === 'my in-progress search'"));
      await draftChrome.executeJavaScript(`(() => {
        const input = document.querySelector('#address');
        input.value = 'file:///not-allowed';
        document.querySelector('#toolbar').requestSubmit();
      })()`);
      await delay(80);
      check('a rejected address keeps the draft and guidance across updates',
        await draftChrome.executeJavaScript(`document.querySelector('#address').value === 'file:///not-allowed' &&
          document.querySelector('#note').textContent.includes('Enter a website address')`));
      await draftChrome.executeJavaScript(`document.querySelector('#address').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
      check('Escape restores the latest committed address',
        await draftChrome.executeJavaScript(`document.querySelector('#address').value === ${JSON.stringify(origin + '/page2')}`));
      draftTab.wc.emit('before-input-event',{}, {type:'keyDown',key:'Enter'});
      await draftTab.wc.executeJavaScript(`(() => {
        const blob = new Blob(['<title>Private blob</title>'], { type: 'text/html' });
        window.open(URL.createObjectURL(blob), '_blank');
      })()`);
      check('website-created blob popups load in the private session',
        await until(() => privateTabs.active?.liveWc?.getTitle() === 'Private blob') &&
        privateTabs.active?.wc.session === privateSession);
      await draftTab.wc.executeJavaScript(`(() => {
        const blob = new Blob(['<title>Private document</title>'], { type: 'text/html' });
        setTimeout(() => location.assign(URL.createObjectURL(blob)), 0);
      })()`);
      check('a private tab can navigate to a website-created blob',
        await until(() => draftTab.liveWc?.getTitle() === 'Private document'));
    } finally {
      privateHost.destroy();
    }
    const owner = new BaseWindow({ show: false });
    const freshPrivate = await openPrivateWindow(() => privateSettings.get(), owner);
    if (!freshPrivate) throw new Error('Second private window closed during startup');
    try {
      check('a new private window starts with fresh site data',
        freshPrivate.privateSession !== privateSession && !(await freshPrivate.privateSession.cookies.get({ url: origin })).length);
    } finally {
      owner.destroy();
      check('closing the main window closes its private window', freshPrivate.window.isDestroyed());
    }
    const closingOwner = new BaseWindow({ show: false });
    const openingPrivate = openPrivateWindow(() => privateSettings.get(), closingOwner);
    closingOwner.destroy();
    check('closing the owner during private startup cancels without an error',
      (await openingPrivate) === undefined);
    /* ------------------------------------------------------- navigation -- */

    const tab = tabs.create(`${origin}/`);
    await until(() => tab.wc.getTitle() === 'Home Page');
    check('a page loads over HTTP', tab.wc.getTitle() === 'Home Page', tab.wc.getTitle());

    const floatingTab = tabs.create(origin);
    await until(() => floatingTab.wc.getTitle() === 'Home Page');
    const floatingContents = floatingTab.wc;
    await floatingContents.executeJavaScript(`(() => {
      const input = document.createElement('input');
      input.id = 'unsaved';
      input.value = 'Draft before detaching';
      document.body.append(input);
    })()`);
    const detached = tabs.detach(floatingTab.id);
    check('detaching transfers the live view and leaves a regular tab active',
      !!detached && detached.contentView.children.includes(floatingTab.view) &&
      tabs.states.some(item => item.id === floatingTab.id && item.detached) && tabs.activeTabId === tab.id &&
      floatingTab.wc === floatingContents);
    tabs.setContentVisible(false);
    check('the main panel does not hide the detached tab', floatingTab.view.getVisible());
    tabs.setContentVisible(true);
    tabs.reattach(floatingTab.id);
    check('reattaching preserves the view, address, and unsaved page state',
      !!detached?.isDestroyed() && window.contentView.children.includes(floatingTab.view) &&
      tabs.activeTabId === floatingTab.id && floatingTab.wc === floatingContents &&
      await floatingContents.executeJavaScript("document.querySelector('#unsaved').value === 'Draft before detaching'"));
    const detachedAgain = tabs.detach(floatingTab.id);
    detachedAgain?.close();
    check('closing a detached window closes only its tab',
      !!detachedAgain?.isDestroyed() && !tabs.byId(floatingTab.id) && tabs.activeTabId === tab.id);

    const retryTab = tabs.create(origin);
    await until(() => retryTab.wc.getTitle() === 'Home Page');
    tabs.navigate(retryTab.id, origin + '/retry');
    check('a failed navigation displays the failed address',
      await until(() => retryTab.wc.getURL().startsWith('nabsun://error/')) &&
      retryTab.state.url === origin + '/retry');
    await ses.fetch(origin + '/enable-retry');
    retryTab.reload();
    check('Reload retries the failed site and displays the final redirect',
      await until(() => retryTab.wc.getURL() === origin + '/page2') &&
      retryTab.state.url === origin + '/page2' && retryTab.failedUrl === null);
    check('Back skips the error screen and the failed navigation',
      retryTab.goHistory(-1) && await until(() => retryTab.wc.getURL() === origin + '/'));
    tabs.close(retryTab.id);

    const identityScript = `JSON.stringify({
      ua: navigator.userAgent, platform: navigator.platform,
      brands: navigator.userAgentData?.brands,
      patchedBrands: !!navigator.userAgentData && Object.hasOwn(navigator.userAgentData, 'brands'),
      chrome: ['loadTimes', 'csi', 'app', 'runtime'].map(key => [key, typeof window.chrome?.[key],
        typeof window.chrome?.[key] === 'function' ? String(window.chrome[key]) : null])
    })`;
    const native = new BrowserWindow({ show: false, webPreferences: {
      partition: 'persist:browse-harness', sandbox: true, contextIsolation: true, nodeIntegration: false,
    } });
    try {
      await native.loadURL(`${origin}/`);
      check('page preload preserves native browser identity and APIs',
        await tab.wc.executeJavaScript(identityScript) === await native.webContents.executeJavaScript(identityScript));
      const identity = await tab.wc.executeJavaScript(`(async () => {
        const headers = await (await fetch('/identity')).json();
        return { network: headers['user-agent'], javascript: navigator.userAgent,
          networkPlatform: headers['sec-ch-ua-platform'], platform: navigator.userAgentData?.platform };
      })()`);
      check('network and JavaScript user agents agree', identity.network === identity.javascript);
      check('client hints preserve the native platform', identity.networkPlatform === JSON.stringify(identity.platform));
      const wc = native.webContents;
      const realIdentity = wc.session.getUserAgent();
      const compatibleIdentity = realIdentity.replace(/\s+(?:Nabsun|Electron)\/[^\s]+/gi, '');
      applySiteBrowserIdentity(wc, url => URL.parse(url)?.pathname === '/identity-compat');
      const matchesIdentity = async (expected: string) => {
        const [request, page] = await wc.executeJavaScript('window.initialIdentity');
        return request === expected && page === expected;
      };
      await native.loadURL(origin + '/identity-compat');
      check('the compatibility page receives the same browser identity in its first request and script',
        compatibleIdentity !== realIdentity && await matchesIdentity(compatibleIdentity));
      const navigated = new Promise<void>(resolve => wc.once('did-finish-load', () => resolve()));
      await wc.executeJavaScript('document.querySelector("#leave").click()');
      await navigated;
      check('a redirect away from the compatibility page restores the native browser identity',
        wc.getURL() === origin + '/identity-native' && await matchesIdentity(realIdentity));
    } finally { native.destroy(); }

    await until(() => !tab.wc.isLoading());
    await tab.wc.executeJavaScript('document.body.insertAdjacentHTML("beforeend", "<p>findneedle findneedle findneedle</p>")');
    const findResult = () => new Promise<{ activeMatchOrdinal: number; matches: number }>((resolve, reject) => {
      const timeout = setTimeout(() => { tab.wc.removeListener('found-in-page', listener); reject(new Error('find result timed out')); }, 5000);
      const listener = (_event: unknown, result: { finalUpdate: boolean; activeMatchOrdinal: number; matches: number }) => {
        if (!result.finalUpdate) return;
        clearTimeout(timeout); tab.wc.removeListener('found-in-page', listener); resolve(result);
      };
      tab.wc.on('found-in-page', listener);
    });
    let found = findResult(); tabs.find('findneedle');
    check('find locates all matches', (await found).matches === 3);
    found = findResult(); tabs.find('', true, true);
    check('find next retains the original query', (await found).activeMatchOrdinal === 2);
    found = findResult(); tabs.find('', false, true);
    check('find previous retains the original query', (await found).activeMatchOrdinal === 1);
    tabs.stopFind();

    /* ---------------------------------------------------- login popups -- */
    const popupCount = tabs.all.length;
    const popupReference = await tab.wc.executeJavaScript(`(() => {
      window.loginResult = null;
      window.addEventListener('message', event => {
        if (event.origin === location.origin && event.data === 'login-complete') window.loginResult = event.data;
      });
      window.loginPopup = window.open('/page2', 'login-popup', 'width=600,height=700,nodeIntegration=yes,contextIsolation=no,sandbox=no,webSecurity=no');
      return window.loginPopup !== null;
    })()`, true);
    await until(() => tabs.all.length === popupCount + 1);
    const loginPopup = tabs.all[popupCount];
    check('login popup returns a live window reference', popupReference === true);
    if (loginPopup) {
      await until(() => loginPopup.liveWc?.getTitle() === 'Page Two');
      const hasOpener = await loginPopup.wc.executeJavaScript('window.opener !== null');
      check('login popup retains its opener', hasOpener === true);
      await loginPopup.wc.executeJavaScriptInIsolatedWorld(999, [{ code: 'window.isolationFixture = true' }]);
      check('login popup cannot expose Node or isolated-world state', await loginPopup.wc.executeJavaScript("typeof require === 'undefined' && typeof process === 'undefined' && window.isolationFixture === undefined"));
      check('login popup shares browser cookies', loginPopup.wc.session === tab.wc.session);
      await loginPopup.wc.executeJavaScript(`window.opener?.postMessage('login-complete', location.origin)`);
      await delay(100);
      check('login popup can return the result to the original app', await tab.wc.executeJavaScript("window.loginResult === 'login-complete'"));
      await loginPopup.wc.executeJavaScript('window.close()').catch(() => {});
      await until(() => !tabs.byId(loginPopup.id));
      check('login popup closes without closing its app', !tabs.byId(loginPopup.id) && tab.alive);
      if (tabs.byId(loginPopup.id)) tabs.close(loginPopup.id);
    } else check('login popup is managed as a browser tab', false);
    tabs.activate(tab.id);

    await tab.wc.executeJavaScript(`(() => {
      const form = document.createElement('form');
      form.method = 'POST'; form.action = '/popup-post'; form.target = '_blank';
      const input = document.createElement('input'); input.name = 'state'; input.value = 'fixture-state';
      form.append(input); document.body.append(form); form.submit(); form.remove();
    })()`, true);
    await until(() => tabs.all.length === popupCount + 1);
    const postPopup = tabs.all[popupCount];
    if (postPopup) {
      await until(() => postPopup.liveWc?.getTitle() === 'Popup POST');
      const posted = await postPopup.wc.executeJavaScript('JSON.parse(document.querySelector("pre").textContent)');
      check('popup form keeps POST body and referrer', posted.method === 'POST' && posted.body === 'state=fixture-state' && posted.referrer === `${origin}/`);
      tabs.close(postPopup.id);
    } else check('popup form opens', false);

    await tab.wc.executeJavaScript("window.open('/page2', '_blank', 'noopener')", true);
    await until(() => tabs.all.length === popupCount + 1);
    const isolatedPopup = tabs.all[popupCount];
    if (isolatedPopup) {
      await until(() => isolatedPopup.liveWc?.getTitle() === 'Page Two');
      check('explicit noopener still isolates the popup', await isolatedPopup.wc.executeJavaScript('window.opener === null'));
      tabs.close(isolatedPopup.id);
    } else check('noopener popup opens', false);
    tabs.activate(tab.id);

    const temporaryOpener = tabs.create(`${origin}/`);
    await until(() => temporaryOpener.liveWc?.getTitle() === 'Home Page');
    await temporaryOpener.wc.executeJavaScript("window.open('/page2', '_blank'); void 0", true);
    await until(() => tabs.all.length === popupCount + 2);
    const independentTab = tabs.all[popupCount + 1];
    if (independentTab) {
      await until(() => independentTab.liveWc?.getTitle() === 'Page Two');
      tabs.close(temporaryOpener.id);
      await delay(100);
      check('closing the opener keeps its opened tab alive', independentTab.alive);
      tabs.close(independentTab.id);
    } else { check('independent tab opens', false); tabs.close(temporaryOpener.id); }
    tabs.activate(tab.id);

    /* ------------------------------------------------- site permissions -- */
    // Capabilities are denied by default. The old handler named six permissions
    // to refuse and granted everything else, so a page could take the camera
    // and microphone without anyone being asked.
    const camera = await tab.wc.executeJavaScript(
      `navigator.mediaDevices.getUserMedia({ video: true })
         .then(() => 'granted').catch((e) => 'denied:' + e.name)`,
    );
    check('an unrequested camera grab is denied', String(camera).startsWith('denied'), String(camera));

    const microphone = await tab.wc.executeJavaScript(
      `navigator.mediaDevices.getUserMedia({ audio: true })
         .then(() => 'granted').catch((e) => 'denied:' + e.name)`,
    );
    check('an unrequested microphone grab is denied', String(microphone).startsWith('denied'), String(microphone));

    // Weaker than it looks: geolocation also fails without a location provider
    // configured, so this passes under a permissive policy too. Kept as an
    // outcome check, not counted as evidence that the policy works — camera and
    // microphone above are the ones that discriminate.
    const geo = await tab.wc.executeJavaScript(
      `new Promise((res) => navigator.geolocation.getCurrentPosition(
         () => res('granted'), (e) => res('denied:' + e.code)))`,
    );
    check('geolocation is denied', String(geo).startsWith('denied'), String(geo));

    // permissions.query() must agree with the request handler, or a page is
    // told it holds a capability the browser will actually refuse.
    const queried = await tab.wc.executeJavaScript(
      `navigator.permissions.query({ name: 'camera' })
         .then((s) => s.state).catch((e) => 'error:' + e.name)`,
    );
    check('permissions.query reports the camera as denied', queried === 'denied', String(queried));

    tabs.navigate(tab.id, `${origin}/page2`);
    await until(() => tab.wc.getURL().endsWith('/page2') && !tab.wc.isLoading());
    check('navigating to another page works', tab.wc.getTitle() === 'Page Two', tab.wc.getTitle());

    check('back becomes available', tab.wc.navigationHistory.canGoBack());
    tab.wc.navigationHistory.goBack();
    await until(() => tab.wc.getURL().endsWith('/') && !tab.wc.isLoading());
    check('back returns to the previous page', tab.wc.getTitle() === 'Home Page', tab.wc.getTitle());

    check('forward becomes available', tab.wc.navigationHistory.canGoForward());
    tab.wc.navigationHistory.goForward();
    await until(() => tab.wc.getURL().endsWith('/page2'));
    check('forward returns to the later page', tab.wc.getURL().endsWith('/page2'));

    /* ------------------------------------------- background tabs load -- */

    // Ctrl+clicking a link, or the agent researching quietly, both depend on a
    // tab that is never shown still loading to completion.
    const bg = tabs.create(`${origin}/page2`, { background: true });
    const bgLoaded = await until(() => bg.wc.getTitle() === 'Page Two' && !bg.wc.isLoading(), 20_000);
    check(
      'a background tab loads without being shown',
      bgLoaded,
      `loading=${bg.wc.isLoading()} url=${JSON.stringify(bg.wc.getURL())}`,
    );
    tabs.close(bg.id);

    /* ------------------------------------------ a page that closes itself -- */

    // A page ending its own webContents used to leave the Tab in the list with
    // `view.webContents` undefined. The next coalesced update walked it and
    // threw "Cannot read properties of undefined (reading 'getURL')" out of a
    // getter, in the main process, which Electron shows as a fatal dialog.
    const tabCountBefore = tabs.all.length;
    const selfClosing = tabs.create(`${origin}/self-closing`);
    const selfClosingId = selfClosing.id;
    const wentAway = await until(() => !tabs.all.some((t) => t.id === selfClosingId), 15_000);
    check('a page that calls window.close() removes its own tab', wentAway, `tabs=${tabs.all.length}`);

    // The crash was in the getter the shell reads on every update, so read it.
    let statesThrew: string | null = null;
    try {
      void tabs.states;
      // Give the coalesced update the 16ms it waits for, then read again: the
      // original failure happened on that timer, not on the close itself.
      await new Promise((r) => setTimeout(r, 80));
      void tabs.states;
    } catch (err: unknown) {
      statesThrew = err instanceof Error ? err.message : String(err);
    }
    check('reading tab state after it survives the close', statesThrew === null, String(statesThrew));
    check('the tab list is back to where it started', tabs.all.length === tabCountBefore, `${tabs.all.length} vs ${tabCountBefore}`);

    /* ---------------------------------------------------------- history -- */

    const recorded = history.search('', 20);
    check(
      'visits are recorded in history',
      recorded.some((h) => h.url.endsWith('/page2')) && recorded.some((h) => h.title === 'Home Page'),
      JSON.stringify(recorded.map((h) => `${h.title}|${h.url}`)),
    );

    /* ------------------------------------------------------ error pages -- */

    const badUrl = 'http://this-host-does-not-exist.invalid/';
    const errTab = tabs.create(badUrl);
    const readBody = () =>
      errTab.wc.executeJavaScript('document.body.innerText').catch(() => '') as Promise<string>;

    let errText = '';
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      errText = await readBody();
      if (/Try again/.test(errText)) break;
      await delay(200);
    }

    // The address bar must still show what the user asked for.
    check(
      'a failed navigation keeps the failed URL in the address bar',
      errTab.state.url === badUrl,
      `state.url=${JSON.stringify(errTab.state.url)}`,
    );
    check('the tab records the failure', Boolean(errTab.error), String(errTab.error));
    check(
      'the error page explains the failure in plain language',
      // "Try again" is ours; Chromium's built-in page says "Reload", so this
      // cannot pass against the default error page.
      /Try again/.test(String(errText)) && /can't be found/i.test(String(errText)),
      String(errText).replace(/\s+/g, ' ').slice(0, 200),
    );
    tabs.close(errTab.id);

    /* ------------------------------------------------------- the rebrand -- */
    // A rename that loses the profile is data loss with a new icon, and the
    // former scheme is written into bookmarks, history and restored sessions.

    const oldProfile = path.join(tmp, 'rebrand-appdata', 'SmartBrowser');
    fs.mkdirSync(path.join(oldProfile, 'Partitions', 'smartbrowser'), { recursive: true });
    fs.writeFileSync(path.join(oldProfile, 'passwords.json'), '{"logins":[{"id":"kept"}]}', 'utf8');
    fs.writeFileSync(path.join(oldProfile, 'Partitions', 'smartbrowser', 'Cookies'), 'x', 'utf8');
    const newProfile = path.join(tmp, 'rebrand-appdata', 'Nabsun');

    const moved = migrateProfile(path.join(tmp, 'rebrand-appdata'), newProfile);
    check('an existing profile is carried over, not abandoned', moved !== null, String(moved));
    check(
      'saved passwords survive the rename',
      fs.existsSync(path.join(newProfile, 'passwords.json')),
      newProfile,
    );
    check(
      'and the session partition moves with it, so logins are not lost',
      fs.existsSync(path.join(newProfile, 'Partitions', 'nabsun', 'Cookies')),
      fs.readdirSync(path.join(newProfile, 'Partitions')).join(','),
    );

    // Running again must not clobber a profile the user has since built up.
    fs.mkdirSync(path.join(tmp, 'rebrand-appdata', 'SmartBrowser'), { recursive: true });
    fs.writeFileSync(path.join(newProfile, 'passwords.json'), '{"logins":[{"id":"newer"}]}', 'utf8');
    migrateProfile(path.join(tmp, 'rebrand-appdata'), newProfile);
    check(
      'a second run leaves the current profile alone',
      fs.readFileSync(path.join(newProfile, 'passwords.json'), 'utf8').includes('newer'),
      fs.readFileSync(path.join(newProfile, 'passwords.json'), 'utf8'),
    );

    /*
     * The lifecycle case, which is the one that actually shipped broken.
     *
     * Electron creates `userData` as an empty directory while it starts up, so
     * on a real upgrade the destination always exists by the time migration
     * runs. The checks above pass a destination that does not exist yet, which
     * is why they went on passing while no user was ever migrated. This one
     * reproduces what Electron leaves behind.
     */
    const lifecycleRoot = path.join(tmp, 'rebrand-lifecycle');
    const lifecycleOld = path.join(lifecycleRoot, 'SmartBrowser');
    const lifecycleNew = path.join(lifecycleRoot, 'Nabsun');
    fs.mkdirSync(path.join(lifecycleOld, 'Partitions', 'smartbrowser'), { recursive: true });
    fs.writeFileSync(path.join(lifecycleOld, 'history.json'), '["a visited page"]', 'utf8');
    fs.writeFileSync(path.join(lifecycleOld, 'Partitions', 'smartbrowser', 'Cookies'), 'x', 'utf8');
    fs.mkdirSync(lifecycleNew, { recursive: true }); // exactly what Electron does

    const lifecycleMoved = migrateProfile(lifecycleRoot, lifecycleNew);
    check(
      'a profile migrates even though Electron already made the destination',
      lifecycleMoved !== null && fs.existsSync(path.join(lifecycleNew, 'history.json')),
      `moved=${String(lifecycleMoved)} entries=${fs.readdirSync(lifecycleNew).join(',')}`,
    );
    check(
      'and the partition still comes with it',
      fs.existsSync(path.join(lifecycleNew, 'Partitions', 'nabsun', 'Cookies')),
      fs.readdirSync(path.join(lifecycleNew, 'Partitions')).join(','),
    );
    check(
      'a completion marker records that it happened',
      fs.existsSync(path.join(lifecycleNew, MIGRATION_MARKER)),
      fs.readdirSync(lifecycleNew).join(','),
    );

    // With the marker present the old profile must be left where it is, even
    // if one reappears - the user may have reinstalled the old build.
    fs.mkdirSync(path.join(lifecycleOld, 'Partitions'), { recursive: true });
    fs.writeFileSync(path.join(lifecycleOld, 'history.json'), '["stale"]', 'utf8');
    const secondRun = migrateProfile(lifecycleRoot, lifecycleNew);
    check(
      'the marker stops a second migration over live data',
      secondRun === null &&
        fs.readFileSync(path.join(lifecycleNew, 'history.json'), 'utf8').includes('a visited page'),
      fs.readFileSync(path.join(lifecycleNew, 'history.json'), 'utf8'),
    );

    // An interrupted copy must not be mistaken for a profile, and must not
    // block the next attempt.
    const resumeRoot = path.join(tmp, 'rebrand-resume');
    const resumeOld = path.join(resumeRoot, 'SmartBrowser');
    const resumeNew = path.join(resumeRoot, 'Nabsun');
    fs.mkdirSync(resumeOld, { recursive: true });
    fs.writeFileSync(path.join(resumeOld, 'history.json'), '["real"]', 'utf8');
    fs.mkdirSync(`${resumeNew}.migrating`, { recursive: true });
    fs.writeFileSync(path.join(`${resumeNew}.migrating`, 'history.json'), '["half copied"]', 'utf8');

    const resumed = migrateProfile(resumeRoot, resumeNew);
    check(
      'an interrupted migration is discarded and retried, not adopted',
      resumed !== null &&
        fs.readFileSync(path.join(resumeNew, 'history.json'), 'utf8').includes('real') &&
        !fs.existsSync(`${resumeNew}.migrating`),
      `moved=${String(resumed)} staging=${fs.existsSync(`${resumeNew}.migrating`)}`,
    );

    check(
      'an old internal URL is rewritten to the new scheme',
      rewriteInternalUrl('smart://history') === 'nabsun://history',
      rewriteInternalUrl('smart://history'),
    );
    check(
      'and an ordinary URL is left alone',
      rewriteInternalUrl('https://example.com/smart://x') === 'https://example.com/smart://x',
      rewriteInternalUrl('https://example.com/smart://x'),
    );

    // The old scheme still has to load, or every bookmark saved before the
    // rename breaks.
    const legacyTab = tabs.create('smart://about');
    await until(() => !legacyTab.wc.isLoading() && legacyTab.wc.getTitle().length > 0, 20_000);
    const legacyText = String(await legacyTab.wc.executeJavaScript('document.body.innerText'));
    check(
      'a bookmark saved under the former scheme still opens',
      legacyText.includes('Nabsun'),
      `${legacyTab.wc.getURL()} -> ${JSON.stringify(legacyText.slice(0, 80))}`,
    );
    tabs.close(legacyTab.id);

    /* ------------------------------------------- ordinary browser bits -- */
    // Back, forward, home and save-page had implementations reachable only from
    // the toolbar or not at all. These drive the same command dispatcher the
    // menu accelerators and the mouse's side buttons use.

    // handleCommand only reaches tabs and settings for these, so a partial
    // shell is honest here: the point is to exercise the real dispatcher the
    // menu accelerators and side buttons call, not to rebuild a window.
    const settings = new SettingsStore();
    settings.set({ homepage: `${origin}/` });
    const ipcDeps = {
      win: { tabs, window, send: () => {}, toggleSidebar: () => {} },
      settings,
    } as unknown as IpcDeps;

    const navTab = tabs.create(`${origin}/`);
    await until(() => !navTab.wc.isLoading() && navTab.wc.getTitle() === 'Home Page', 20_000);
    tabs.activate(navTab.id);
    tabs.navigate(navTab.id, `${origin}/page2`);
    await until(() => navTab.wc.getURL().includes('/page2'), 20_000);

    handleCommand(ipcDeps, 'back');
    await until(() => !navTab.wc.getURL().includes('/page2'), 20_000);
    check('Back returns to the previous page', !navTab.wc.getURL().includes('/page2'), navTab.wc.getURL());

    handleCommand(ipcDeps, 'forward');
    await until(() => navTab.wc.getURL().includes('/page2'), 20_000);
    check('Forward returns to the next page', navTab.wc.getURL().includes('/page2'), navTab.wc.getURL());

    // At the start of history, Back must do nothing rather than throw.
    handleCommand(ipcDeps, 'back');
    await until(() => !navTab.wc.getURL().includes('/page2'), 20_000);
    const atStart = navTab.wc.getURL();
    handleCommand(ipcDeps, 'back');
    await delay(400);
    check(
      'Back at the start of history is a no-op, not an error',
      navTab.wc.getURL() === atStart,
      `${atStart} -> ${navTab.wc.getURL()}`,
    );

    tabs.navigate(navTab.id, 'nabsun://about');
    await until(() => navTab.wc.getURL().startsWith('nabsun://about'), 20_000);
    handleCommand(ipcDeps, 'home');
    await until(() => navTab.wc.getURL().startsWith(origin), 20_000);
    check(
      'Home goes to the configured homepage',
      navTab.wc.getURL().startsWith(origin),
      navTab.wc.getURL(),
    );

    // View source only applies to real web pages; on an internal page it must
    // not open a confusing `view-source:nabsun://…` tab.
    tabs.navigate(navTab.id, 'nabsun://about');
    await until(() => navTab.wc.getURL().startsWith('nabsun://about'), 20_000);
    const beforeSource = tabs.all.length;
    handleCommand(ipcDeps, 'view-source');
    await delay(400);
    check(
      'View source is refused on an internal page',
      tabs.all.length === beforeSource,
      `${beforeSource} -> ${tabs.all.length} tabs`,
    );

    tabs.navigate(navTab.id, `${origin}/`);
    await until(() => navTab.wc.getURL().startsWith(origin), 20_000);
    handleCommand(ipcDeps, 'view-source');
    await until(() => tabs.all.some((t) => t.wc.getURL().startsWith('view-source:')), 20_000);
    const sourceTab = tabs.all.find((t) => t.wc.getURL().startsWith('view-source:'));
    check('View source opens the page source for a web page', Boolean(sourceTab), String(sourceTab?.wc.getURL()));
    if (sourceTab) tabs.close(sourceTab.id);

    check(
      'a saved page is named from the title',
      suggestedFileName('http://x/y', 'My Page: Title') === 'My Page Title.html',
      suggestedFileName('http://x/y', 'My Page: Title'),
    );
    check(
      'and falls back to the URL when there is no title',
      suggestedFileName('http://example.com/docs/report.pdf', '') === 'report.pdf',
      suggestedFileName('http://example.com/docs/report.pdf', ''),
    );
    check(
      'and to a generic name when there is neither',
      suggestedFileName('about:blank', '') === 'page.html',
      suggestedFileName('about:blank', ''),
    );
    tabs.close(navTab.id);

    /* -------------------------------------------------- internal pages -- */

    // Every renderer without a CSP makes Electron log a security warning, and
    // the new tab page loads on every tab — so the console filled with them.
    // The fix hashes each inline block rather than allowing 'unsafe-inline',
    // which means a page edit that outruns its hash breaks the page silently.
    // These checks are what makes that loud instead.
    // A marker only the page's own inline script can produce, so this proves
    // the hashed script executed rather than merely that something rendered.
    // `about` has no inline script, so its own static text is the marker.
    const ranMarker: Record<string, string> = {
      home: 'Do more with Assistant:',
      about: 'Nabsun',
      // Rendered from the JSON fixture, so this proves the payload survived
      // substitution and parsed — not merely that the page loaded.
      history: 'Second entry',
    };

    for (const page of ['home', 'about', 'history']) {
      const violations: string[] = [];
      const cspTab = tabs.create(`nabsun://${page}`);
      cspTab.wc.on('console-message', (_e, _level, message) => {
        if (/Content Security Policy|Refused to (execute|apply|load)/i.test(message)) {
          violations.push(message);
        }
      });
      await until(() => !cspTab.wc.isLoading(), 20_000);
      await delay(250);

      const csp = String(
        await cspTab.wc.executeJavaScript(
          'fetch(location.href).then(r => r.headers.get("content-security-policy") || "")',
        ),
      );
      check(
        `nabsun://${page} is served a CSP header`,
        csp.includes("default-src 'none'"),
        JSON.stringify(csp.slice(0, 120)),
      );
      check(
        `nabsun://${page} allows its inline code by hash, not 'unsafe-inline'`,
        !csp.includes('unsafe-inline') && (page === 'about' || csp.includes('sha256-')),
        JSON.stringify(csp.slice(0, 200)),
      );
      check(
        `nabsun://${page} runs its own scripts under that CSP`,
        violations.length === 0,
        violations.join(' | ').slice(0, 300),
      );
      // A policy that blocked everything would also produce no violations, so
      // prove the page's own code actually ran.
      const text = String(await cspTab.wc.executeJavaScript('document.body.innerText'));
      if (page === 'home' || page === 'about') {
        check(`nabsun://${page} loads the bundled brand mark under its CSP`, await cspTab.wc.executeJavaScript(
          'document.querySelector(\'header img[src^="data:image/svg+xml,"]\')?.naturalWidth === 92',
        ));
      }
      if (page === 'home') {
        check('new tab starts the bundled assistant tip rotation with twenty examples', await cspTab.wc.executeJavaScript(
          'document.querySelectorAll(".assistant-tip-examples span:not(.typed-example)").length === 20 && !document.querySelector(".assistant-tip-toggle").hidden',
        ));
        check('new tab search leaves focus to the browser', await cspTab.wc.executeJavaScript(
          'document.activeElement.id !== "q" && !document.getElementById("q").autofocus',
        ));
        check('a favourite without a thumbnail displays a site tile', await cspTab.wc.executeJavaScript(
          '!!document.querySelector(".tile .preview .glyph") && document.querySelector(".tile .name").textContent === "Fixture favourite"',
        ));
        check('new tab search has an accessible label and visible submit button', await cspTab.wc.executeJavaScript(
          'document.querySelector("#q").getAttribute("aria-label") === "Search the web or enter an address" && document.querySelector("#search button").textContent === "Search"',
        ));
        const webRequest = cspTab.wc.session.webRequest;
        webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, respond) => respond({ cancel: true }));
        try {
          await cspTab.wc.executeJavaScript('document.querySelector(".games-launcher").click(); true');
          await until(() => cspTab.wc.getURL().startsWith('nabsun://games') && !cspTab.wc.isLoading(), 10_000);
          check('Bramble Snake opens first and Hidden Pairs plays offline', await cspTab.wc.executeJavaScript(`(() => {
            const choices = [...document.querySelectorAll('.choices button')];
            const snakeFirst = choices.map(button => button.dataset.game).join(',') === 'snake,pairs'
              && choices[0].getAttribute('aria-pressed') === 'true'
              && Boolean(document.querySelector('.snake-board'));
            const random = Math.random;
            Math.random = () => .999999;
            document.querySelector('[data-game=pairs]').click();
            Math.random = random;
            const pairs = [...document.querySelectorAll('.board button')];
            for (let i = 0; i < 6; i++) { pairs[i].click(); pairs[i + 6].click(); }
            const status = document.querySelector('#status');
            return snakeFirst && pairs.length === 12 && status.textContent === 'All pairs found in 6 moves!';
          })()`));
          check('Bramble Snake steers and pauses with the keyboard', await cspTab.wc.executeJavaScript(`(async () => {
            document.querySelector('[data-game=snake]').click();
            const grid = document.querySelector('.snake-board');
            const head = () => [...grid.children].findIndex(cell => cell.classList.contains('head'));
            const key = key => grid.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
            const start = head();
            key('ArrowUp');
            await new Promise(resolve => setTimeout(resolve, 240));
            const steered = head() < start && head() % 14 === start % 14;
            key(' ');
            const paused = head();
            await new Promise(resolve => setTimeout(resolve, 240));
            return steered && head() === paused && document.querySelector('#status').textContent === 'Paused.';
          })()`));
          await cspTab.wc.loadURL('nabsun://home');
          await cspTab.wc.executeJavaScript('document.querySelector("[aria-label=\\"To-do list\\"]").click(); true');
          await until(() => cspTab.wc.getURL().includes('view=tasks') && !cspTab.wc.isLoading(), 10_000);
          await cspTab.wc.executeJavaScript(`(() => {
            localStorage.setItem('nabsun.todo', '[null,{},{"id":"bad"}]');
            document.querySelector('#task-input').value = 'Test offline task';
            document.querySelector('#task-deadline').value = '2027-05-04';
            document.querySelector('#task-form').requestSubmit();
            document.querySelector('#task-list input').click();
          })()`);
          await cspTab.wc.loadURL('nabsun://desk?view=tasks');
          check('to-do items and completion survive reload offline', await cspTab.wc.executeJavaScript(
            'document.querySelector("#task-list input")?.checked && document.querySelectorAll("#task-list li").length === 1 && document.querySelector("#task-list").textContent.includes("Test offline task")',
          ));
          check('an optional deadline survives reload and can be cleared', await cspTab.wc.executeJavaScript(`(() => {
            const date = document.querySelector('#task-list input[type=date]');
            const persisted = date.value === '2027-05-04';
            document.querySelector('.task-deadline button').click();
            return persisted && !date.value && document.querySelector('.task-deadline summary').textContent === 'Set deadline';
          })()`));
          check('to-do items can be removed', await cspTab.wc.executeJavaScript(
            'document.querySelector("#task-list button").click(); !document.querySelector("#tasks-empty").hidden',
          ));
          await cspTab.wc.loadURL('nabsun://home');
          await cspTab.wc.executeJavaScript('document.querySelector("[aria-label=\\"Scratchpad\\"]").click(); true');
          await until(() => cspTab.wc.getURL().includes('view=notes') && !cspTab.wc.isLoading(), 10_000);
          await cspTab.wc.executeJavaScript(`(() => {
            const note = document.querySelector('#notes');
            note.value = 'A note saved offline';
            note.dispatchEvent(new Event('input'));
          })()`);
          await cspTab.wc.loadURL('nabsun://desk?view=notes');
          check('scratchpad notes survive reload offline', await cspTab.wc.executeJavaScript(
            'document.querySelector("#notes").value === "A note saved offline"',
          ));
          check('scratchpad keeps a focused draft and caret during changes from another tab', await cspTab.wc.executeJavaScript(`(() => {
            const note = document.querySelector('#notes');
            note.focus();
            note.setSelectionRange(3, 3);
            localStorage.setItem('nabsun.scratchpad', 'From the other tab');
            window.dispatchEvent(new StorageEvent('storage', { key:'nabsun.scratchpad', newValue:'From the other tab' }));
            const preserved = note.value === 'A note saved offline' && note.selectionStart === 3;
            note.blur();
            return preserved && note.value === 'From the other tab';
          })()`));
          const today = await cspTab.wc.executeJavaScript(`(() => {
            const now = new Date();
            const key = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
              .map(part => String(part).padStart(2, '0')).join('-');
            localStorage.setItem('nabsun.todo', JSON.stringify([
              { id: 'calendar-test', text: 'Review today', done: false, deadline: key }
            ]));
            return now.getDate();
          })()`);
          await cspTab.wc.loadURL('nabsun://home');
          await cspTab.wc.executeJavaScript(`document.querySelector('a[href="nabsun://desk?view=calendar"]').click(); true`);
          await until(() => cspTab.wc.getURL().includes('view=calendar') && !cspTab.wc.isLoading(), 10_000);
          const waitCalendar = () => cspTab.wc.executeJavaScript(`new Promise((resolve, reject) => {
            const deadline = Date.now() + 10000;
            const check = () => { if (!document.querySelector('#calendar-submit').disabled) resolve(true);
              else if (Date.now() > deadline) reject(Error('Calendar did not load')); else setTimeout(check, 20); }; check();
          })`);
          await waitCalendar();
          check('offline calendar shows today’s to-do deadlines and can change months', await cspTab.wc.executeJavaScript(`(() => {
            const month = document.querySelector('#month').textContent;
            const dueToday = document.querySelector('[aria-current="date"][data-due]')?.textContent === '${today}';
            const task = document.querySelector('#calendar-tasks li')?.textContent;
            document.querySelector('#next-month').click();
            const moved = document.querySelector('#month').textContent !== month;
            document.querySelector('#today').click();
            return dueToday && task === 'Review today' && moved && document.querySelector('#month').textContent === month;
          })()`));
          await cspTab.wc.executeJavaScript(`(async () => {
            const wait = () => new Promise(resolve => { const check = () => document.querySelector('#calendar-submit').disabled ? setTimeout(check, 20) : resolve(); check(); });
            const form = document.querySelector('#calendar-form');
            const title = document.querySelector('#calendar-title');
            title.value = 'Dentist appointment';
            document.querySelector('#calendar-time').value = '09:30';
            form.requestSubmit();
            await wait();
            title.value = 'Pick up groceries';
            document.querySelector('#calendar-kind').value = 'reminder';
            form.requestSubmit();
            await wait();
          })()`);
          await cspTab.wc.loadURL('nabsun://desk?view=calendar');
          await waitCalendar();
          check('calendar saves appointments and reminders alongside deadlines offline', await cspTab.wc.executeJavaScript(`(() => {
            const entries = document.querySelector('#calendar-entries');
            return entries.childElementCount === 2 && entries.textContent.includes('Dentist appointment')
              && entries.textContent.includes('Pick up groceries') && entries.textContent.includes('Reminder')
              && document.querySelector('#calendar-tasks li')?.textContent === 'Review today';
          })()`));
          check('calendar entries can be edited and removed', await cspTab.wc.executeJavaScript(`(async () => {
            const wait = () => new Promise(resolve => { const check = () => document.querySelector('#calendar-submit').disabled ? setTimeout(check, 20) : resolve(); check(); });
            document.querySelector('[aria-label="Edit Dentist appointment"]').click();
            const time = document.querySelector('#calendar-time');
            const retainedTime = time.value === '09:30';
            document.querySelector('#calendar-title').value = 'Dentist follow-up';
            document.querySelector('#calendar-form').requestSubmit();
            await wait();
            document.querySelector('[aria-label="Remove Pick up groceries"]').click();
            await wait();
            const entries = document.querySelector('#calendar-entries');
            return retainedTime && entries.childElementCount === 1 && entries.textContent.includes('Dentist follow-up');
          })()`));

          await cspTab.wc.loadURL('nabsun://home');
          await cspTab.wc.executeJavaScript(`document.querySelector('a[href="nabsun://desk?view=timer"]').click(); true`);
          await until(() => cspTab.wc.getURL().includes('view=timer') && !cspTab.wc.isLoading(), 10_000);
          check('offline Pomodoro starts at 25 minutes', await cspTab.wc.executeJavaScript(`(() => {
            const ready = document.querySelector('#timer-display').textContent === '25:00';
            document.querySelector('#timer-toggle').click();
            return ready && document.querySelector('#timer-toggle').textContent === 'Pause';
          })()`));
          await cspTab.wc.loadURL('nabsun://desk?view=timer');
          check('offline Pomodoro keeps running across navigation and can switch to a five-minute break', await cspTab.wc.executeJavaScript(`(() => {
            const running = document.querySelector('#timer-toggle').textContent === 'Pause';
            document.querySelector('[data-mode="break"]').click();
            return running && document.querySelector('#timer-display').textContent === '05:00'
              && document.querySelector('#timer-toggle').textContent === 'Start';
          })()`));
          await cspTab.wc.executeJavaScript(`localStorage.setItem('nabsun.pomodoro', JSON.stringify({
            mode: 'break', remaining: 240000, endsAt: null
          }))`);
          await cspTab.wc.loadURL('nabsun://desk?view=timer');
          check('Pomodoro restores a paused countdown', await cspTab.wc.executeJavaScript(
            `document.querySelector('#timer-display').textContent === '04:00' &&
              document.querySelector('#timer-toggle').textContent === 'Resume'`,
          ));
          check('paused Pomodoro does not keep rewriting its controls', await cspTab.wc.executeJavaScript(`new Promise(resolve => {
            let changes = 0;
            const watcher = new MutationObserver(records => { changes += records.length; });
            watcher.observe(document.querySelector('.timer-modes'), { attributes: true, subtree: true });
            setTimeout(() => { watcher.disconnect(); resolve(changes === 0); }, 650);
          })`));
          await cspTab.wc.executeJavaScript(`localStorage.setItem('nabsun.pomodoro', JSON.stringify({
            mode: 'break', remaining: 300000, endsAt: Date.now() - 1000
          }))`);
          await cspTab.wc.loadURL('nabsun://desk?view=timer');
          check('Pomodoro reports a countdown that completed while the tab was away', await cspTab.wc.executeJavaScript(
            `document.querySelector('#timer-display').textContent === '00:00' &&
              document.querySelector('#status').textContent === 'Break complete.'`,
          ));

          const bounds = cspTab.view.getBounds();
          cspTab.view.setBounds({ ...bounds, width: 320 });
          try {
            for (const route of ['home', 'games', 'desk?view=tasks', 'desk?view=notes', 'desk?view=calendar', 'desk?view=timer']) {
              await cspTab.wc.loadURL(`nabsun://${route}`);
              const size = await cspTab.wc.executeJavaScript('({ width: innerWidth, content: document.documentElement.scrollWidth })');
              check(`nabsun://${route} fits a narrow browser pane`, size.width === 320 && size.content <= size.width,
                `pane ${size.width}px, content ${size.content}px`);
            }
          } finally {
            cspTab.view.setBounds(bounds);
          }
        } finally {
          webRequest.onBeforeRequest(null);
        }
      }
      check(
        `nabsun://${page} still renders under it`,
        text.includes(ranMarker[page]),
        `looked for ${JSON.stringify(ranMarker[page])} in ${JSON.stringify(text.trim().slice(0, 160))}`,
      );
      if (page === 'history') {
        // The awkward characters specifically: quotes and ampersands must
        // arrive intact, and a `</script>` in the data must not end the block.
        const rows = Number(
          await cspTab.wc.executeJavaScript('document.querySelectorAll("#list > *").length'),
        );
        check('a populated history page renders its rows', rows >= 2, `${rows} rows`);
        const quoted = String(await cspTab.wc.executeJavaScript('document.body.innerText'));
        check(
          'a title containing quotes, ampersands and markup survives substitution',
          quoted.includes('A "quoted" & <tagged> title'),
          JSON.stringify(quoted.slice(0, 200)),
        );
        check(
          'and a </script> inside the data does not break out of the block',
          violations.length === 0 && rows >= 2,
          violations.join(' | ').slice(0, 200),
        );
      }
      tabs.close(cspTab.id);
    }

    // --- the pages are actually light ---------------------------------------
    // The `theme` setting existed from the beginning and nothing read it, so
    // the browser was dark whatever it said. These assert the rendered result
    // rather than the presence of a stylesheet rule.
    for (const page of ['home', 'about', 'history']) {
      const themeTab = tabs.create(`nabsun://${page}`);
      await until(() => !themeTab.wc.isLoading(), 20_000);
      await delay(150);

      // Resolving `--bg` rather than reading body's background-color: two of
      // these pages paint a gradient, so their background-color is transparent
      // and a naive read scores them as pure black.
      const shade = (await themeTab.wc.executeJavaScript(`
        (() => {
          const root = getComputedStyle(document.documentElement);
          const lum = (value) => {
            const c = (value.match(/\\d+/g) || ['0','0','0']).slice(0, 3).map(Number);
            return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;
          };
          // A hex token has to go through the browser to become rgb().
          const probe = document.createElement('span');
          probe.style.color = root.getPropertyValue('--bg').trim();
          document.body.appendChild(probe);
          const bg = lum(getComputedStyle(probe).color);
          probe.remove();
          return {
            bg,
            fg: lum(getComputedStyle(document.body).color),
            theme: document.documentElement.dataset.theme,
          };
        })()
      `)) as { bg: number; fg: number; theme: string };

      check(
        `nabsun://${page} uses the light palette by default`,
        shade.bg > 0.7,
        `--bg luminance ${shade.bg.toFixed(2)}, data-theme=${JSON.stringify(shade.theme)}`,
      );
      // A light background with light text would pass the check above and be
      // unreadable, which is exactly what a half-applied theme looks like.
      check(
        `nabsun://${page} keeps its text readable against it`,
        shade.bg - shade.fg > 0.4,
        `bg ${shade.bg.toFixed(2)} vs text ${shade.fg.toFixed(2)}`,
      );
      tabs.close(themeTab.id);
    }

    const aboutTab = tabs.create('nabsun://about');
    await until(() => !aboutTab.wc.isLoading() && aboutTab.wc.getTitle().includes('About'), 20_000);
    check('nabsun://about loads', aboutTab.wc.getTitle().includes('About'), aboutTab.wc.getTitle());
    check(
      'an internal page reports its own URL',
      aboutTab.wc.getURL().startsWith('nabsun://about'),
      `getURL()=${JSON.stringify(aboutTab.wc.getURL())}`,
    );
    tabs.close(aboutTab.id);

    const practiceTab = tabs.create('nabsun://practice');
    await until(() => !practiceTab.wc.isLoading() && practiceTab.wc.getTitle().includes('Practice'), 20_000);
    const practice = await tabs.callBridge<{ elements: { name: string; ref: string }[] }>(
      practiceTab, 'window.__nabsunAgent.snapshot({maxChars:8000})',
    );
    const nameField = practice.elements.find(element => element.name === 'Full name');
    check('practice form fields are available to the assistant', Boolean(nameField));
    if (nameField) {
      await tabs.callBridge(practiceTab, `window.__nabsunAgent.fill(${JSON.stringify(nameField.ref)}, "Alex Rivera", false)`);
      const filled = await practiceTab.wc.executeJavaScript('document.querySelector("input").value');
      check('practice form can be filled without a submission', filled === 'Alex Rivera');
    }
    tabs.close(practiceTab.id);

    const histTab = tabs.create('nabsun://history');
    await until(() => !histTab.wc.isLoading() && histTab.wc.getTitle() === 'History', 20_000);
    check('nabsun://history loads', histTab.wc.getTitle() === 'History', histTab.wc.getTitle());
    tabs.close(histTab.id);

    /* --------------------------------------------------------------- zoom */

    tabs.activate(tab.id);
    await tab.wc.loadURL(`${origin}/`);
    const wheelScale = tab.wc.getZoomFactor();
    const googleRejection = 'https://accounts.google.com/v3/signin/rejected?continue=';
    check('Google sign-in recovery starts a fresh Gmail session without transferring the rejected sign-in URL',
      googleSignInRecoveryUrl(googleRejection + encodeURIComponent('https://mail.google.com/mail/?fixture=1')) === 'https://mail.google.com/' &&
      googleSignInRecoveryUrl(googleRejection + encodeURIComponent('https://example.test/return')) === 'https://accounts.google.com/');
    check('Google sign-in help only applies to an actual Google rejection',
      ['https://accounts.google.com/v3/signin/identifier', 'https://accounts.google.com.example.test/v3/signin/rejected',
        'http://accounts.google.com/v3/signin/rejected', 'https://example.test/?next=' + googleRejection,
      ].every(url => googleSignInRecoveryUrl(url) === null));
    const showZoomTarget = async (contents: Electron.WebContents) => {
      window.show();
      window.focus();
      contents.focus();
      // Chromium can finish loading a hidden tab before it has painted a frame
      // that its compositor can route native wheel and pinch input to.
      await Promise.race([
        contents.executeJavaScript(`new Promise(resolve => {
          const ready = () => {
            if (document.visibilityState !== 'visible' || !document.hasFocus()) {
              setTimeout(ready, 25);
              return;
            }
            requestAnimationFrame(() => requestAnimationFrame(resolve));
          };
          ready();
        })`),
        delay(5000).then(() => { throw Error('The zoom test page did not become visible and focused'); }),
      ]);
    };
    await showZoomTarget(tab.wc);
    tab.wc.debugger.attach();
    const wheel = (deltaY: number) => Promise.race([
      tab.wc.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseWheel', x: 40, y: 50, deltaX: 0, deltaY, modifiers: 2,
      }),
      delay(5000).then(() => { throw Error('The test page did not acknowledge wheel input'); }),
    ]);
    try {
      await wheel(-120);
      check('an unhandled Ctrl+wheel zooms the page in', await until(() => tab.wc.getZoomFactor() > wheelScale, 2000));
      await delay(150);
      await wheel(120);
      check('an unhandled Ctrl+wheel zooms the page out', await until(() => Math.abs(tab.wc.getZoomFactor() - wheelScale) < 0.001, 2000));
      await delay(150);
      await tab.wc.executeJavaScript(`window.addEventListener('wheel', event => {
        event.preventDefault();
        document.body.dataset.wheelHandled = String(event.defaultPrevented);
      }, { once: true, passive: false })`);
      await wheel(-120);
      await delay(250);
      check('a website can consume Ctrl+wheel without zooming the tab',
        await tab.wc.executeJavaScript("document.body.dataset.wheelHandled === 'true'") &&
        Math.abs(tab.wc.getZoomFactor() - wheelScale) < 0.001);
    } finally {
      if (tab.wc.debugger.isAttached()) tab.wc.debugger.detach();
      tabs.zoom(tab.id, 'reset');
    }

    const originalScale = await tab.wc.executeJavaScript('devicePixelRatio');
    tabs.zoom(tab.id, 'in');
    const zoomedIn = tab.wc.getZoomLevel();
    tabs.zoom(tab.id, 'in');
    check('zoom in steps up', tab.wc.getZoomLevel() > zoomedIn, `${zoomedIn} -> ${tab.wc.getZoomLevel()}`);
    check('page zoom actually scales the renderer', await tab.wc.executeJavaScript(`(async () => {
      const deadline = Date.now() + 1500;
      while (devicePixelRatio <= ${originalScale} && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      return devicePixelRatio > ${originalScale};
    })()`));
    tabs.zoom(tab.id, 'reset');
    check('zoom reset returns the rendered page to 100%', await tab.wc.executeJavaScript(`(async () => {
      const deadline = Date.now() + 1500;
      while (Math.abs(devicePixelRatio - ${originalScale}) >= 0.01 && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      return Math.abs(devicePixelRatio - ${originalScale}) < 0.01;
    })()`) && tab.wc.getZoomLevel() === 0);

    /* ---------------------------------------------------------- tab model */

    // Use a fresh tab for the compositor gesture, and keep the window visible
    // to avoid racing the OS focus change between the two native input tests.
    const pinchTab = tabs.create(`${origin}/`);
    try {
      await until(() => pinchTab.wc.getTitle() === 'Home Page' && !pinchTab.wc.isLoading());
      await showZoomTarget(pinchTab.wc);
      const pinchLayoutScale = pinchTab.wc.getZoomFactor();
      pinchTab.wc.debugger.attach();
      const visualScale = () => pinchTab.wc.executeJavaScript('visualViewport.scale') as Promise<number>;
      const pinch = (scaleFactor: number) => Promise.race([
        pinchTab.wc.debugger.sendCommand('Input.synthesizePinchGesture', {
          x: 200, y: 150, scaleFactor, relativeSpeed: 900, gestureSourceType: 'mouse',
        }),
        delay(4000).then(() => { throw Error('The test page did not acknowledge pinch input'); }),
      ]);
      await pinch(1.6);
      const magnified = await visualScale();
      check('a native pinch magnifies the webpage without changing layout zoom',
        magnified > 1.2 && Math.abs(pinchTab.wc.getZoomFactor() - pinchLayoutScale) < 0.001,
        `visual scale ${magnified}, layout scale ${pinchTab.wc.getZoomFactor()}`);
      await pinch(0.5);
      check('pinching back returns to the original visual scale', Math.abs(await visualScale() - 1) < 0.02);
    } finally {
      if (pinchTab.wc.debugger.isAttached()) pinchTab.wc.debugger.detach();
      tabs.close(pinchTab.id);
      tabs.activate(tab.id);
      window.hide();
    }

    const second = tabs.create(`${origin}/page2`);
    await until(() => !second.wc.isLoading());
    tabs.zoom(tab.id, 'in');
    check('zoom stays local to the tab, even on the same website', second.wc.getZoomLevel() === 0);
    tabs.zoom(tab.id, 'reset');
    const third = tabs.create(`${origin}/`, { background: true });
    check('tabs open and stay tracked', tabs.all.length === 3, String(tabs.all.length));

    tabs.activate(tab.id);
    tabs.cycle(1);
    check('Ctrl+Tab moves to the next tab', tabs.activeTabId === second.id);
    tabs.cycle(-1);
    check('Ctrl+Shift+Tab moves back', tabs.activeTabId === tab.id);
    tabs.activateByIndex(-1);
    check('Ctrl+9 selects the last tab', tabs.activeTabId === third.id);

    const reorderTarget = tabs.all[0].id;
    tabs.reorder(reorderTarget, 2);
    check('tabs can be reordered', tabs.all[2].id === reorderTarget);

    /* -------------------------------------------------- reopen closed tab */

    const closedUrl = second.wc.getURL();
    const before = new Set(tabs.all.map((t) => t.id));
    tabs.close(second.id);
    check('closing a tab removes it', tabs.all.length === 2, String(tabs.all.length));

    tabs.reopenLast();
    // Identify the *new* tab, so a pre-existing tab on the same URL cannot
    // make this pass by accident.
    const reopened = tabs.all.find((t) => !before.has(t.id));
    await until(() => Boolean(reopened && reopened.wc.getURL() === closedUrl), 10_000);
    check(
      'Ctrl+Shift+T reopens the closed tab at its URL',
      Boolean(reopened) && reopened!.wc.getURL() === closedUrl,
      `reopened=${JSON.stringify(reopened?.wc.getURL())} want=${closedUrl}`,
    );

    /* ------------------------------------------------------ session state */

    // Let every tab finish before snapshotting; a tab mid-load has no URL yet.
    await until(() => tabs.all.every((t) => !t.wc.isLoading()), 15_000);

    const snap = tabs.snapshot();
    check(
      'a session snapshot captures the open tabs',
      snap.urls.length === tabs.all.length && snap.urls.every((u) => /^https?:/.test(u)),
      `snapshot=${JSON.stringify(snap)} live=${JSON.stringify(tabs.all.map((t) => t.wc.getURL()))}`,
    );

    /* ---------------------------------------------------------- downloads */

    tabs.all[0].wc.downloadURL(`${origin}/file.txt`);
    const done = await until(
      () => downloads.list().some((d) => d.state === 'completed'),
      15_000,
    );
    const entry = downloads.list()[0];
    check('a download completes', done && entry?.state === 'completed', JSON.stringify(entry));
    check(
      'the downloaded file is written to disk with its contents',
      Boolean(entry) && fs.existsSync(entry.savePath) &&
        fs.readFileSync(entry.savePath, 'utf8') === 'hello world',
      entry ? entry.savePath : 'no entry',
    );
    check('the download is named from the server', entry?.filename === 'notes.txt', entry?.filename);
    downloadPreferences.downloadDirectory = path.join(tmp, 'chosen-downloads');
    tabs.all[0].wc.downloadURL(`${origin}/file.txt`);
    const customDownload = () => downloads.list().find(item => item.state === 'completed' &&
      path.dirname(item.savePath) === downloadPreferences.downloadDirectory);
    check('downloads use the selected folder', await until(() => !!customDownload(), 15_000));
    downloadPreferences.askDownloadLocation = true;
    const installer = { url: `${origin}/file.txt`, filename: 'Nabsun-test-x64-setup.exe' };
    const updateStart = downloads.downloadUpdate(installer);
    check('repeated update clicks join the same pending download', downloads.downloadUpdate(installer) === updateStart);
    await updateStart;
    const updateDone = await until(() => downloads.list().some(item => item.installer && item.state === 'completed'), 15_000);
    const update = downloads.list().find(item => item.installer);
    check('an update downloads directly with the expected installer filename',
      updateDone && update?.filename === installer.filename && path.dirname(update.savePath) === downloadDir &&
      fs.readFileSync(update.savePath, 'utf8') === 'hello world');
    await downloads.downloadUpdate(installer);
    check('opening an already downloaded update reuses the file', downloads.list().filter(item => item.installer).length === 1);
    /* --------------------------------------------- chrome extensions ---- */

    const extDir = path.join(__dirname, '..', '..', 'scripts', 'fixtures', 'test-extension');
    const extensions = new ChromeExtensionManager(() => [{ path: extDir, enabled: true }]);
    extensions.attach(ses);
    await extensions.loadAll();

    const status = extensions.status();
    const testExt = status[0];
    check('an unpacked extension loads', Boolean(testExt?.loaded), JSON.stringify(testExt?.error));
    check(
      'its manifest is read',
      testExt?.name === 'Nabsun Test Extension' && testExt.manifestVersion === 3,
      `${testExt?.name} MV${testExt?.manifestVersion}`,
    );
    check('a toolbar action is detected', testExt?.hasAction === true && Boolean(testExt.popupPath));
    check(
      'the action icon is readable for the toolbar',
      testExt?.iconDataUrl?.startsWith('data:image/png;base64,') === true,
    );

    // The real test of an extension host: does a content script run in a page?
    const extTab = tabs.create(`${origin}/`);
    await until(() => !extTab.wc.isLoading() && extTab.wc.getTitle() === 'Home Page', 12_000);
    // A manual loop, because `until` takes a synchronous predicate and an async
    // one would resolve truthy on the first tick.
    let contentScriptResult = '';
    const injectDeadline = Date.now() + 12_000;
    while (Date.now() < injectDeadline) {
      contentScriptResult = String(
        await extTab.wc
          .executeJavaScript(
            `(() => { const m = document.getElementById('__nabsun_extension_marker__');
               return m ? m.dataset.hasStorage + '|' + (m.dataset.runtimeId ? 'has-id' : 'no-id') : ''; })()`,
          )
          .catch(() => ''),
      );
      if (contentScriptResult.startsWith('yes')) break;
      await delay(250);
    }

    check(
      'a content script runs in an ordinary page',
      contentScriptResult.startsWith('yes'),
      contentScriptResult || '(no marker found)',
    );
    check(
      'chrome.runtime and chrome.storage are available to it',
      contentScriptResult === 'yes|has-id',
      contentScriptResult,
    );

    // The popup is a chrome-extension:// document the browser renders itself.
    const ext = extensions.byId(testExt.id);
    let popupText = '';
    if (ext) {
      const popupWin = new BrowserWindow({
        show: false,
        webPreferences: { partition: 'persist:browse-harness' },
      });
      await popupWin.webContents.loadURL(`${ext.url}popup.html`).catch(() => {});
      popupText = String(
        await popupWin.webContents.executeJavaScript('document.body.innerText').catch(() => ''),
      );
      popupWin.destroy();
    }
    check(
      'the action popup renders from chrome-extension://',
      /Test Extension/.test(popupText) && /runtime\.id:/.test(popupText),
      popupText.replace(/\s+/g, ' ').slice(0, 120) || '(extension not loaded)',
    );

    extensions.remove(testExt.id);
    check('an extension can be unloaded', extensions.loaded.length === 0);
    tabs.close(extTab.id);

    /* -------------------------------------------------- saved passwords -- */

    const passwords = new PasswordStore();
    const csvLogins = [{ origin: 'https://csv-login.example', username: 'demo,"é"', password: 'quote,"and\nnewline' }];
    const windowsExecutable = 'C:\\Apps\\Nabsun\\Nabsun.exe';
    check('Windows default browser detection requires this executable for both protocols',
      await isWindowsDefaultBrowser(async () => ({ path: 'c:/apps/nabsun/NABSUN.exe' }), windowsExecutable) &&
      !await isWindowsDefaultBrowser(async url =>
        ({ path: new URL(url).protocol === 'http:' ? windowsExecutable : 'C:\\Other\\Nabsun.exe' }), windowsExecutable) &&
      !await isWindowsDefaultBrowser(async () => { throw Error('Association unavailable'); }, windowsExecutable));
    const csvFile = path.join(tmp, 'password-export.csv');
    await writePasswordCsv(csvFile, 'First export');
    await writePasswordCsv(csvFile, passwordCsv(csvLogins));
    check('password export replaces a file and cleans up the temporary copy',
      fs.readFileSync(csvFile, 'utf8') === passwordCsv(csvLogins) &&
      !fs.readdirSync(tmp).some(name => name.startsWith('.nabsun-passwords-')) &&
      (process.platform === 'win32' || (fs.statSync(csvFile).mode & 0o777) === 0o600));
    check('password CSV round-trips escaped Unicode and multiline passwords',
      JSON.stringify(parsePasswordCsv(passwordCsv(csvLogins))) === JSON.stringify({ entries: csvLogins, skipped: 0 }));
    const malformed = parsePasswordCsv('url,username,password\nhttps://csv.example,user,part,rest\nhttps://csv.example,user');
    check('incomplete or shifted CSV rows cannot save truncated passwords',
      malformed.entries.length === 0 && malformed.skipped === 2);
    const generated = generatePassword();
    check('password generator creates a 24-character credential with each character class',
      generated.length === 24 && /[a-z]/.test(generated) && /[A-Z]/.test(generated) && /\d/.test(generated) && /[^\w]/.test(generated));
    let sentPrefix = '';
    const exposed = await passwordWasExposed('password', async (url, options) => {
      sentPrefix = String(url);
      const headers = new Headers(options?.headers);
      return new Response(headers.get('Add-Padding') === 'true' ? '1E4C9B93F3F0682250B6CF8331B7EE68FD8:1' : '', { status: 200 });
    });
    check('breach checks use a padded hash-prefix request and match the suffix locally',
      sentPrefix === 'https://api.pwnedpasswords.com/range/5BAA6' && exposed);
    if (passwords.encryptionAvailable) {
      const first = passwords.importLogins([...csvLogins, ...csvLogins]);
      const changed = { ...csvLogins[0], password: 'different' };
      const repeated = passwords.importLogins([...csvLogins, changed]);
      const ambiguous = passwords.importLogins([changed, ...csvLogins].map(row => ({ ...row, username: 'ambiguous' })));
      check('conflicting CSV rows never select a password by file order',
        ambiguous.added === 0 && ambiguous.conflicts === 2 && !passwords.isUpdate(changed.origin, 'ambiguous'));
      check('CSV password import is encrypted and skips duplicates',
        first.added === 1 && first.duplicates === 1 && repeated.added === 0 &&
        repeated.duplicates === 1 && repeated.conflicts === 1 &&
        !fs.readFileSync(path.join(tmp, 'passwords.json'), 'utf8').includes('quote'));
      const imported = passwords.list().find(login => login.origin === csvLogins[0].origin)!;
      const edited = passwords.edit({ ...csvLogins[0], username: 'updated', password: '' }, imported.id);
      check('updating the login name preserves its encrypted password', edited.username === 'updated' &&
        passwords.reveal(edited.id) === csvLogins[0].password);
      passwords.remove(edited.id);
    }
    passwords.clearAll();

    check(
      'origins are normalised, and non-web schemes are refused',
      PasswordStore.originOf('https://example.com/login?x=1') === 'https://example.com' &&
        PasswordStore.originOf('file:///c:/x.html') === null,
    );

    passwords.save('https://example.com', 'ada', 'hunter2');
    const stored = passwords.list();
    check('a password is saved with metadata only in the list', stored.length === 1);
    check(
      'the list never carries the password itself',
      !JSON.stringify(stored).includes('hunter2'),
      JSON.stringify(stored[0]),
    );
    check(
      'the password round-trips through encryption',
      passwords.reveal(stored[0].id) === 'hunter2',
    );
    check(
      'it is not written to disk in plaintext',
      !fs.readFileSync(path.join(tmp, 'passwords.json'), 'utf8').includes('hunter2'),
    );

    // The security property that matters: credentials must not cross origins.
    check(
      'autofill matches the exact origin',
      passwords.forOrigin('https://example.com').length === 1 &&
        passwords.forOrigin('http://example.com').length === 0 &&
        passwords.forOrigin('https://evil.example.com').length === 0,
    );

    check('a repeat of the same credential is not re-offered', passwords.isKnown('https://example.com', 'ada', 'hunter2'));
    check('a changed password is recognised as an update', passwords.isUpdate('https://example.com', 'ada'));

    passwords.save('https://example.com', 'ada', 'newpass');
    check(
      'saving the same user again updates rather than duplicates',
      passwords.list().length === 1 && passwords.reveal(passwords.list()[0].id) === 'newpass',
    );

    /* --------------------------------- autofill and capture, in a real page */

    // Wire the same handlers the app registers, so the page preload has
    // something to talk to.
    // A holder, because TypeScript cannot see the assignment inside the IPC callback.
    const capture: { value: { username: string; password: string } | null } = { value: null };
    ipcMain.handle('pw:for-origin', (event) => {
      const from = PasswordStore.originOf(event.sender.getURL());
      if (!from) return null;
      const found = passwords.forOrigin(from);
      return found.length ? found : null;
    });
    ipcMain.on('pw:used', () => {});
    ipcMain.on('pw:capture', (_e, payload: { username: string; password: string }) => {
      capture.value = payload;
    });

    passwords.save(origin, 'ada@example.com', 'correct-horse');

    const loginTab = tabs.create(`${origin}/login`);
    await until(() => !loginTab.wc.isLoading() && loginTab.wc.getTitle() === 'Sign in', 20_000);

    let filled = '';
    const fillDeadline = Date.now() + 15_000;
    while (Date.now() < fillDeadline) {
      filled = String(
        await loginTab.wc
          .executeJavaScript(
            `(() => { const e = document.getElementById('email'), p = document.getElementById('pw');
               return e && p ? e.value + '|' + p.value : ''; })()`,
          )
          .catch(() => ''),
      );
      if (filled.startsWith('ada@example.com|')) break;
      await delay(250);
    }
    check(
      'a saved login is filled into a real sign-in form',
      filled === 'ada@example.com|correct-horse',
      `fields = ${JSON.stringify(filled)}`,
    );

    // Submitting a *different* password must be offered for saving.
    await loginTab.wc.executeJavaScript(
      `(() => { const p = document.getElementById('pw');
         const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
         setter.call(p, 'a-new-password');
         p.dispatchEvent(new Event('input', { bubbles: true }));
         document.querySelector('button[type=submit]').click();
         return true; })()`,
    );
    await until(() => capture.value !== null, 15_000);
    check(
      'submitting a sign-in form reports the credential for saving',
      capture.value?.password === 'a-new-password' &&
        capture.value?.username === 'ada@example.com',
      JSON.stringify(capture.value),
    );

    tabs.close(loginTab.id);
    for (const variant of ['signup', 'other-user']) {
      const protectedTab = tabs.create(`${origin}/login?${variant}`);
      await until(() => protectedTab.wc.getTitle() === 'Sign in' && !protectedTab.wc.isLoading());
      await delay(1500); // Includes the preload's delayed scan.
      const value = await protectedTab.wc.executeJavaScript('document.getElementById("pw").value');
      check(`autofill leaves ${variant} passwords empty`, value === '');
      tabs.close(protectedTab.id);
    }
    ipcMain.removeHandler('pw:for-origin');
    passwords.clearAll();
    check('saved passwords can be cleared', passwords.list().length === 0);

    /* --------------------------------------------------------- bookmarks -- */

    const bm = history.addBookmark(`${origin}/page2`, 'Page Two');
    check('a bookmark is saved and lands on the bar', bm.onBar === true);
    check('bookmarks are listed', history.bookmarks().some((b) => b.id === bm.id));

    history.updateBookmark(bm.id, { title: 'Renamed', folder: 'Work', onBar: false });
    const updated = history.bookmarks().find((b) => b.id === bm.id)!;
    check(
      'a bookmark can be renamed, foldered and taken off the bar',
      updated.title === 'Renamed' && updated.folder === 'Work' && updated.onBar === false,
      JSON.stringify(updated),
    );
    check('folders are derived from the bookmarks', history.folders().includes('Work'));

    const homeBookmark = history.addBookmark(`${origin}/`, 'Home');
    history.reorderBookmark(homeBookmark.id, 0);
    check('bookmarks can be reordered', history.bookmarks()[0].id === homeBookmark.id);

    check(
      'top sites are one entry per host, ranked',
      history.topSites(5).length > 0 &&
        new Set(history.topSites(5).map((s) => new URL(s.url).hostname)).size ===
          history.topSites(5).length,
    );

    history.removeBookmark(bm.id);
    check('a bookmark can be deleted', !history.bookmarks().some((b) => b.id === bm.id));

    /* ------------------------------------- the palette reaches what it lists */

    // Every command palette entry has to land somewhere. A palette row whose
    // command no dispatcher handles looks completely normal and silently does
    // nothing when chosen, which is how "Bookmarks" was unreachable: the entry
    // did not exist, and the only route was an accelerator on a menu a
    // frameless window never draws.
    const overlaySrc = fs.readFileSync(
      path.join(__dirname, '..', '..', 'src', 'renderer', 'overlay', 'overlay.ts'),
      'utf8',
    );
    const ipcSrc = fs.readFileSync(
      path.join(__dirname, '..', '..', 'src', 'main', 'ipc.ts'),
      'utf8',
    );
    const listed = [...overlaySrc.matchAll(/command: '([a-z-]+)'/g)].map((m) => m[1]);
    const unhandled = listed.filter((c) => !ipcSrc.includes(`case '${c}':`));
    check(
      'every command palette entry is handled by the dispatcher',
      listed.length > 0 && unhandled.length === 0,
      `listed=${listed.length} unhandled=${JSON.stringify(unhandled)}`,
    );
    check(
      'the palette offers a way to manage bookmarks',
      listed.includes('open-bookmarks'),
      JSON.stringify(listed),
    );

    /* ------------------------------------------------ chrome is clickable */

    // The tab strip doubles as the frameless window's drag handle, and a drag
    // region swallows mouse events at the OS level: a control inside it that
    // does not opt out looks fine and is simply dead. That is invisible to DOM
    // tests, so assert the computed region directly.
    const chrome = new BrowserWindow({ show: false, width: 1200, height: 200 });
    await chrome.webContents.loadFile(
      path.join(__dirname, '..', 'renderer', 'shell', 'index.html'),
    );
    check('Settings header loads the same bundled brand mark', await chrome.webContents.executeJavaScript(
      'document.querySelector(".workspace-logo")?.naturalWidth === 92',
    ));
    const regions = (await chrome.webContents.executeJavaScript(`
      (() => {
        const out = {};
        for (const sel of ['#new-tab', '#win-min', '#win-max', '#win-close']) {
          const el = document.querySelector(sel);
          out[sel] = el ? getComputedStyle(el).getPropertyValue('-webkit-app-region').trim() : 'MISSING';
        }
        return out;
      })()
    `)) as Record<string, string>;

    for (const [sel, region] of Object.entries(regions)) {
      check(
        `${sel} is clickable, not part of the window drag region`,
        region === 'no-drag',
        `-webkit-app-region: ${region || '(empty)'}`,
      );
    }
    chrome.destroy();
  } catch (err) {
    check('harness completed', false, err instanceof Error ? err.stack : String(err));
  } finally {
    server.close();
  }

  console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
  app.exit(failures ? 1 : 0);
});









