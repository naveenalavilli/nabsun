import { createHash, randomInt, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseDelimited } from './delimited';

export interface LoginInput { origin: string; username: string; password: string }

export function loginOrigin(value: string): string | null {
  const url = URL.parse(value);
  return url && (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password ? url.origin : null;
}

export function parsePasswordCsv(text: string): { entries: LoginInput[]; skipped: number } {
  const [header = [], ...rows] = parseDelimited(text.replace(/^\uFEFF/, ''));
  const fields = header.map(value => value.trim().toLowerCase());
  const url = fields.indexOf('url');
  const username = fields.indexOf('username');
  const password = fields.indexOf('password');
  if (Math.min(url, username, password) < 0 || new Set(fields).size !== fields.length) {
    throw Error('Choose a password CSV with url, username and password columns.');
  }
  const entries: LoginInput[] = [];
  for (const row of rows) {
    // An unquoted comma can shift or truncate a password. Never save a guess.
    if (row.length !== fields.length) continue;
    const origin = loginOrigin(row[url] ?? '');
    const user = row[username];
    const secret = row[password];
    if (origin && user !== undefined && user.length <= 1024 && secret && secret.length <= 4096) {
      entries.push({ origin, username: user, password: secret });
    }
  }
  return { entries, skipped: rows.length - entries.length };
}

export function passwordCsv(entries: LoginInput[]): string {
  const field = (value: string) => '"' + value.replaceAll('"', '""') + '"';
  return ['name,url,username,password', ...entries.map(entry =>
    [new URL(entry.origin).hostname, entry.origin, entry.username, entry.password].map(field).join(',')), ''].join('\r\n');
}

/** Do not truncate an existing export if writing the replacement fails. */
export async function writePasswordCsv(file: string, content: string): Promise<void> {
  const temporary = path.join(path.dirname(file), `.nabsun-passwords-${randomUUID()}.tmp`);
  const handle = await fs.open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(content, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temporary, file);
  } finally {
    await fs.unlink(temporary).catch(() => {});
  }
}

export function generatePassword(): string {
  const groups = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%^&*-_=+'];
  const pick = (pool: string) => pool[randomInt(pool.length)];
  const all = groups.join('');
  const chars = [...groups.map(pick), ...Array.from({ length: 20 }, () => pick(all))];
  for (let index = chars.length - 1; index > 0; index--) {
    const other = randomInt(index + 1);
    [chars[index], chars[other]] = [chars[other], chars[index]];
  }
  return chars.join('');
}

/** Have I Been Pwned range queries never transmit the password or its full hash. */
export async function passwordWasExposed(
  password: string, request: (url: string, options: RequestInit) => Promise<Response> = fetch,
): Promise<boolean> {
  const hash = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
  const response = await request(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`, {
    headers: { 'Add-Padding': 'true', 'User-Agent': 'Nabsun' },
    redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(8000),
  });
  if (!response.ok || !response.body) throw Error('Password check unavailable.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 128 * 1024) throw Error('Password check returned too much data.');
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
  }
  const lines = text.trim().split(/\r?\n/);
  if (!lines.length || lines.some(line => !/^[A-F0-9]{35}:\d+$/i.test(line))) throw Error('Password check response was invalid.');
  const suffix = hash.slice(5);
  return lines.some(line => line.slice(0, 35).toUpperCase() === suffix && Number(line.slice(36)) > 0);
}
