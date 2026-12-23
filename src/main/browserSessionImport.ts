import fs from 'node:fs';
import path from 'node:path';
import { importedPage, readProfileFile, type ImportedPage } from './browserProfileFiles';

const maxSessionBytes = 32 * 1024 * 1024;

function directoryExists(directory: string): boolean {
  return fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() === true;
}

const chromiumCommand = {
  tabWindow: 0, tabPosition: 2, pruneBack: 5, navigation: 6, currentNavigation: 7,
  pruneFront: 11, tabClosed: 16, windowClosed: 17, prune: 24, initialState: 255,
} as const;

interface ChromiumTab {
  window?: number;
  position?: number;
  current?: number;
  pages: Map<number, ImportedPage | undefined>;
}

function navigation(payload: Buffer) {
  if (payload.length < 20 || payload.readUInt32LE(0) !== payload.length - 4) throw new Error('Invalid session navigation.');
  const urlLength = payload.readInt32LE(12);
  const titleOffset = 16 + Math.ceil(urlLength / 4) * 4;
  if (urlLength < 0 || titleOffset + 4 > payload.length) throw new Error('Invalid session address.');
  const titleLength = payload.readInt32LE(titleOffset) * 2;
  if (titleLength < 0 || titleOffset + 4 + titleLength > payload.length) throw new Error('Invalid session title.');
  const url = payload.toString('utf8', 16, 16 + urlLength);
  const title = payload.toString('utf16le', titleOffset + 4, titleOffset + 4 + titleLength);
  return { tabId: payload.readInt32LE(4), index: payload.readInt32LE(8), page: importedPage(url, title) };
}

function prune(tab: ChromiumTab, start: number, count: number) {
  if (start < 0 || count < 1) return;
  const end = start + count;
  const pages = new Map<number, ImportedPage | undefined>();
  for (const [index, page] of tab.pages) {
    if (index < start) pages.set(index, page);
    else if (index >= end) pages.set(index - count, page);
  }
  tab.pages = pages;
  if (tab.current !== undefined) {
    if (tab.current >= end) tab.current -= count;
    else if (tab.current >= start) tab.current = start;
  }
}

// Chromium session records and Pickle navigation payloads. Encrypted or
// unfamiliar versions are left to the source browser to open.
export function chromiumSessionTabs(bytes: Buffer): ImportedPage[] | undefined {
  if (bytes.length < 8 || bytes.toString('ascii', 0, 4) !== 'SNSS') throw new Error('Invalid Chromium session.');
  const version = bytes.readUInt32LE(4);
  if (version !== 1 && version !== 3) return;
  let complete = version === 1;
  const tabs = new Map<number, ChromiumTab>();
  const closedWindows = new Set<number>();
  function tab(id: number): ChromiumTab {
    let value = tabs.get(id);
    if (!value) {
      value = { pages: new Map() };
      tabs.set(id, value);
    }
    return value;
  }
  for (let offset = 8; offset + 3 <= bytes.length;) {
    const size = bytes.readUInt16LE(offset);
    const end = offset + 2 + size;
    if (size < 1 || end > bytes.length) break;
    const command = bytes[offset + 2];
    const payload = bytes.subarray(offset + 3, end);
    offset = end;
    if (command === chromiumCommand.initialState) complete = true;
    else if (command === chromiumCommand.navigation) {
      const { tabId, index, page } = navigation(payload);
      tab(tabId).pages.set(index, page);
    } else if (payload.length >= 4) {
      const id = payload.readInt32LE(0);
      if (command === chromiumCommand.tabClosed) tabs.delete(id);
      if (command === chromiumCommand.windowClosed) closedWindows.add(id);
      if (payload.length < 8) continue;
      const index = payload.readInt32LE(4);
      if (command === chromiumCommand.tabWindow) tab(index).window = id;
      if (command === chromiumCommand.tabPosition) tab(id).position = index;
      if (command === chromiumCommand.currentNavigation) tab(id).current = index;
      if (command === chromiumCommand.pruneBack) prune(tab(id), index, Number.MAX_SAFE_INTEGER);
      if (command === chromiumCommand.pruneFront) prune(tab(id), 0, index);
      if (command === chromiumCommand.prune && payload.length >= 12) prune(tab(id), index, payload.readInt32LE(8));
    }
  }
  if (!complete) throw new Error('The Chromium session is still being written.');
  return [...tabs.values()]
    .filter(tab => tab.window !== undefined && !closedWindows.has(tab.window))
    .sort((a, b) => a.window! - b.window! || (a.position ?? 0) - (b.position ?? 0))
    .flatMap(tab => {
      if (!tab.pages.size) return [];
      // Pick the actual selected navigation, even if it is an internal page.
      // A non-web current page must not resurrect an older website.
      const indices = [...tab.pages.keys()].sort((a, b) => a - b);
      const page = tab.pages.get(tab.current ?? indices[indices.length - 1]);
      return page ? [page] : [];
    });
}

export function readChromiumTabs(directory: string): ImportedPage[] | undefined {
  const sessions = path.join(directory, 'Sessions');
  const current = directoryExists(sessions) ? fs.readdirSync(sessions).filter(file => /^Session_\d+$/.test(file))
    .sort((a, b) => b.length - a.length || b.localeCompare(a))[0] : undefined;
  const file = current ? path.join(sessions, current) : path.join(directory, 'Current Session');
  const bytes = readProfileFile(file, maxSessionBytes);
  return bytes && chromiumSessionTabs(bytes);
}

// Firefox sessionstore uses a Mozilla header followed by a raw LZ4 block.
function firefoxSessionText(bytes: Buffer): string {
  const invalid = () => new Error('Invalid Firefox session.');
  if (bytes.length < 13 || bytes.toString('ascii', 0, 8) !== 'mozLz40\0') throw invalid();
  const size = bytes.readUInt32LE(8);
  if (!size || size > maxSessionBytes) throw invalid();
  const output = Buffer.alloc(size);
  let source = 12;
  let written = 0;
  const length = (base: number) => {
    if (base !== 15) return base;
    let next: number;
    do {
      if (source >= bytes.length) throw invalid();
      next = bytes[source++];
      base += next;
    } while (next === 255);
    return base;
  };
  while (source < bytes.length) {
    const token = bytes[source++];
    const literals = length(token >> 4);
    if (source + literals > bytes.length || written + literals > size) throw invalid();
    bytes.copy(output, written, source, source + literals);
    written += literals;
    source += literals;
    if (source === bytes.length) break;
    if (source + 2 > bytes.length) throw invalid();
    const distance = bytes.readUInt16LE(source);
    source += 2;
    const match = length(token & 15) + 4;
    if (!distance || distance > written || written + match > size) throw invalid();
    const end = written + match;
    for (; written < end; written++) output[written] = output[written - distance];
  }
  if (written !== size) throw invalid();
  return output.toString('utf8');
}

export function firefoxSessionTabs(bytes: Buffer): ImportedPage[] {
  const { windows } = JSON.parse(firefoxSessionText(bytes));
  if (!Array.isArray(windows)) throw new Error('Invalid Firefox session.');
  const pages: ImportedPage[] = [];
  for (const window of windows) {
    if (!window || window.isPrivate || !Array.isArray(window.tabs)) continue;
    for (const tab of window.tabs) {
      if (!tab || !Array.isArray(tab.entries)) continue;
      const entry = tab.entries[(Number.isInteger(tab.index) ? tab.index : tab.entries.length) - 1];
      const page = importedPage(entry?.url, entry?.title);
      if (page) pages.push(page);
    }
  }
  return pages;
}

export function readFirefoxTabs(directory: string): ImportedPage[] | undefined {
  const backups = path.join(directory, 'sessionstore-backups');
  const candidates = [path.join(directory, 'sessionstore.jsonlz4')];
  if (directoryExists(backups)) candidates.push(path.join(backups, 'recovery.jsonlz4'), path.join(backups, 'recovery.baklz4'));
  const files = candidates.flatMap(file => {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    return stat?.isFile() ? [{ file, time: stat.mtimeMs }] : [];
  }).sort((a, b) => b.time - a.time);
  if (!files.length) return;
  const bytes = readProfileFile(files[0].file, maxSessionBytes);
  return bytes && firefoxSessionTabs(bytes);
}
