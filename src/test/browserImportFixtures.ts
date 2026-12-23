import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function ints(...values: number[]): Buffer {
  const result = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => result.writeInt32LE(value, index * 4));
  return result;
}

function record(id: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(3);
  header.writeUInt16LE(payload.length + 1);
  header[2] = id;
  return Buffer.concat([header, payload]);
}

function pickleString(value: string, encoding: 'utf8' | 'utf16le'): Buffer {
  const bytes = Buffer.from(value, encoding);
  const padded = Buffer.alloc(Math.ceil(bytes.length / 4) * 4);
  bytes.copy(padded);
  return Buffer.concat([ints(encoding === 'utf16le' ? value.length : bytes.length), padded]);
}

function navigation(id: number, index: number, url: string, title: string): Buffer {
  const body = Buffer.concat([ints(id, index), pickleString(url, 'utf8'), pickleString(title, 'utf16le'), ints(0, 0)]);
  return record(6, Buffer.concat([ints(body.length), body]));
}

export function chromiumImportFixture(root: string, visitedAt: number): DatabaseSync {
  fs.mkdirSync(path.join(root, 'Sessions'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Bookmarks'), JSON.stringify({ roots: { bookmark_bar: {
    name: 'Favorites', type: 'folder', children: [{ type: 'url', name: 'Été', url: 'https://bookmarked.example/' },
      { type: 'url', name: 'Local', url: 'file:///tmp/local' }],
  } } }));
  fs.writeFileSync(path.join(root, 'AccountBookmarks'), JSON.stringify({ roots: { bookmark_bar: {
    name: 'Favorites', type: 'folder', children: [{ type: 'url', name: 'Synced', url: 'https://synced-bookmark.example/' }],
  } } }));
  fs.writeFileSync(path.join(root, 'Sessions', 'Session_1234'), Buffer.concat([
    Buffer.from('SNSS'), ints(3), record(0, ints(10, 20)), record(2, ints(20, 0)),
    navigation(20, 0, 'https://active-tab.example/', 'Active tab'), navigation(20, 1, 'https://forward.example/', 'Forward'),
    record(7, ints(20, 0)), record(0, ints(10, 21)), navigation(21, 0, 'https://closed-tab.example/', 'Closed'),
    record(16, ints(21, 0, 0, 0)), record(255, Buffer.alloc(0)),
  ]));
  const db = new DatabaseSync(path.join(root, 'History'));
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE urls(url TEXT, title TEXT, hidden INT, last_visit_time INT, visit_count INT)');
  const insert = db.prepare('INSERT INTO urls VALUES (?, ?, ?, ?, ?)');
  const windowsMicros = (BigInt(visitedAt) + 11644473600000n) * 1000n;
  insert.run('https://visited.example/', 'Recent visit', 0, windowsMicros, 3);
  insert.run('https://hidden.example/', 'Hidden visit', 1, windowsMicros, 1);
  return db;
}

export function firefoxImportFixture(root: string, visitedAt: number): void {
  fs.mkdirSync(root, { recursive: true });
  const db = new DatabaseSync(path.join(root, 'places.sqlite'));
  try {
    db.exec(`CREATE TABLE moz_places(id INT, url TEXT, title TEXT, hidden INT, last_visit_date INT, visit_count INT);
      CREATE TABLE moz_bookmarks(id INT, parent INT, title TEXT, fk INT, type INT, position INT);
      INSERT INTO moz_bookmarks VALUES (10, 0, 'Travel', NULL, 2, 0), (11, 10, 'Plan', 1, 1, 0);`);
    db.prepare('INSERT INTO moz_places VALUES (1, ?, ?, 0, ?, 2)').run('https://firefox.example/', 'Visited in Firefox', visitedAt * 1000);
  } finally {
    db.close();
  }
  const bytes = Buffer.from(JSON.stringify({ windows: [
    { tabs: [{ index: 2, entries: [{ url: 'https://old.example/' }, { url: 'https://firefox-tab.example/', title: 'Open page' }] }] },
    { isPrivate: true, tabs: [{ index: 1, entries: [{ url: 'https://private.example/' }] }] },
  ] }));
  const lengths = [];
  let remaining = bytes.length - 15;
  while (remaining >= 255) { lengths.push(255); remaining -= 255; }
  lengths.push(remaining);
  fs.writeFileSync(path.join(root, 'sessionstore.jsonlz4'), Buffer.concat([
    Buffer.from('mozLz40\0'), ints(bytes.length), Buffer.from([240, ...lengths]), bytes,
  ]));
}
