import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { BrowserImportCategory } from '../shared/browserImport';
import { readChromiumTabs, readFirefoxTabs } from './browserSessionImport';
import { importedPage, readProfileFile, regularProfileFile, type ImportedPage } from './browserProfileFiles';

const maxEntries = 20_000;
const maxDatabaseBytes = 512 * 1024 * 1024;
const maxBookmarkBytes = 32 * 1024 * 1024;
export const maxImportedTabs = 300;

export interface ImportedBookmark extends ImportedPage { folder?: string }
export interface ImportedVisit extends ImportedPage { visitedAt: number; visitCount: number }

export interface ProfileData {
  bookmarks: ImportedBookmark[];
  history: ImportedVisit[];
  tabs: ImportedPage[];
  unavailable: BrowserImportCategory[];
  failed: BrowserImportCategory[];
  tabsLimited: boolean;
}

export interface ProfileReadRequest {
  directory: string;
  categories: BrowserImportCategory[];
  format: 'chromium' | 'firefox';
  scratch: string;
}

function snapshotDatabase(source: string, scratch: string): DatabaseSync | undefined {
  const target = path.join(scratch, 'profile.sqlite');
  const files = [{ from: source, to: target }, { from: `${source}-wal`, to: `${target}-wal` }];
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = files.map(file => regularProfileFile(file.from));
    if (!before[0]) return;
    if (regularProfileFile(`${source}-journal`)?.size) throw new Error('The profile database is being written.');
    for (const [index, file] of files.entries()) {
      if ((before[index]?.size ?? 0) > maxDatabaseBytes) throw new Error('Profile database is too large.');
      if (before[index]) fs.copyFileSync(file.from, file.to);
      else fs.rmSync(file.to, { force: true });
    }
    if (files.every((file, index) => {
      const after = regularProfileFile(file.from);
      return before[index]?.mtimeMs === after?.mtimeMs && before[index]?.size === after?.size;
    }) && !regularProfileFile(`${source}-journal`)?.size) {
      const database = new DatabaseSync(target, { readOnly: true, allowExtension: false });
      try {
        database.exec('PRAGMA trusted_schema = OFF; PRAGMA query_only = ON;');
        return database;
      } catch (error) {
        database.close();
        throw error;
      }
    }
  }
  throw new Error('The profile database changed during import.');
}

function chromiumBookmarks(file: string): ImportedBookmark[] | undefined {
  const bytes = readProfileFile(file, maxBookmarkBytes);
  if (!bytes) return;
  const { roots } = JSON.parse(bytes.toString('utf8'));
  if (!roots || typeof roots !== 'object') throw new Error('Could not read the bookmarks file.');
  const entries: ImportedBookmark[] = [];
  function collect(node: unknown, parents: string[]) {
    if (!node || typeof node !== 'object' || parents.length > 32 || entries.length >= maxEntries) return;
    const data = node as { type?: string; url?: unknown; name?: unknown; children?: unknown[] };
    if (data.type === 'url') {
      const page = importedPage(data.url, data.name);
      if (page) entries.push({ ...page, folder: parents.join(' / ').slice(0, 240) || undefined });
    } else if (Array.isArray(data.children)) {
      const folder = typeof data.name === 'string' ? data.name.trim().slice(0, 80) : '';
      for (const child of data.children) collect(child, [...parents, folder || 'Bookmarks']);
    }
  }
  for (const root of Object.values(roots)) collect(root, []);
  return entries;
}

function firefoxBookmarks(db: DatabaseSync): ImportedBookmark[] {
  const folders = new Map(db.prepare(`SELECT id, parent, substr(title, 1, 80) AS title
    FROM moz_bookmarks WHERE type = 2 LIMIT 20000`).all().map(row => [row.id, row]));
  return db.prepare(`SELECT substr(p.url, 1, 8193) AS url, substr(b.title, 1, 240) AS title, b.parent
    FROM moz_bookmarks b JOIN moz_places p ON p.id = b.fk WHERE b.type = 1
    ORDER BY b.parent, b.position LIMIT 20000`).all().flatMap(row => {
    const page = importedPage(row.url, row.title);
    if (!page) return [];
    const names: string[] = [];
    const seen = new Set();
    let id = row.parent;
    while (id && !seen.has(id) && seen.size < 32) {
      seen.add(id);
      const folder = folders.get(id);
      if (!folder) break;
      if (typeof folder.title === 'string' && folder.title.trim()) names.unshift(folder.title.trim());
      id = folder.parent;
    }
    return [{ ...page, folder: names.join(' / ').slice(0, 240) || undefined }];
  });
}

function historyEntries(db: DatabaseSync, format: ProfileReadRequest['format']): ImportedVisit[] {
  const sql = format === 'firefox'
    ? `SELECT substr(url, 1, 8193) AS url, substr(title, 1, 240) AS title,
        last_visit_date / 1000 AS visitedAt, visit_count AS visitCount FROM moz_places
        WHERE hidden = 0 AND last_visit_date > 0 AND (url LIKE 'https://%' OR url LIKE 'http://%')
        ORDER BY last_visit_date DESC LIMIT 20000`
    : `SELECT substr(url, 1, 8193) AS url, substr(title, 1, 240) AS title,
        last_visit_time / 1000 - 11644473600000 AS visitedAt, visit_count AS visitCount FROM urls
        WHERE hidden = 0 AND last_visit_time > 0 AND (url LIKE 'https://%' OR url LIKE 'http://%')
        ORDER BY last_visit_time DESC LIMIT 20000`;
  const latest = Date.now();
  return db.prepare(sql).all().flatMap(row => {
    const page = importedPage(row.url, row.title);
    if (!page || typeof row.visitedAt !== 'number' || !Number.isSafeInteger(row.visitedAt) || row.visitedAt <= 0) return [];
    const count = typeof row.visitCount === 'number' && Number.isSafeInteger(row.visitCount) ? row.visitCount : 1;
    return [{ ...page, visitedAt: Math.min(latest, row.visitedAt), visitCount: Math.max(1, Math.min(count, 1_000_000)) }];
  });
}

export function readProfile({ directory, categories, format, scratch }: ProfileReadRequest): ProfileData {
  const result: ProfileData = { bookmarks: [], history: [], tabs: [], unavailable: [], failed: [], tabsLimited: false };
  let database: DatabaseSync | undefined;
  let opened = false;
  const getDatabase = () => {
    if (!opened) {
      database = snapshotDatabase(path.join(directory, format === 'firefox' ? 'places.sqlite' : 'History'), scratch);
      opened = true;
    }
    return database;
  };
  const read = <K extends BrowserImportCategory>(category: K, load: () => ProfileData[K] | undefined) => {
    if (!categories.includes(category)) return;
    try {
      const data = load();
      if (data) result[category] = data;
      else result.unavailable.push(category);
    } catch {
      result.failed.push(category);
    }
  };
  try {
    read('bookmarks', () => {
      if (format === 'chromium') {
        const entries: ImportedBookmark[] = [];
        let found = false;
        let failed = false;
        for (const file of ['Bookmarks', 'AccountBookmarks']) {
          try {
            const bookmarks = chromiumBookmarks(path.join(directory, file));
            if (!bookmarks) continue;
            found = true;
            for (const bookmark of bookmarks) entries.push(bookmark);
          } catch {
            failed = true;
          }
        }
        if (failed) result.failed.push('bookmarks');
        if (found || failed) return entries;
        return undefined;
      }
      const db = getDatabase();
      if (db) return firefoxBookmarks(db);
    });
    read('history', () => {
      const db = getDatabase();
      if (db) return historyEntries(db, format);
    });
    read('tabs', () => {
      const tabs = format === 'firefox' ? readFirefoxTabs(directory) : readChromiumTabs(directory);
      result.tabsLimited = Boolean(tabs && tabs.length > maxImportedTabs);
      return tabs?.slice(0, maxImportedTabs);
    });
    return result;
  } finally {
    database?.close();
  }
}
