import fs from 'node:fs';

export interface ImportedPage { url: string; title: string }

export function importedPage(rawUrl: unknown, title: unknown): ImportedPage | undefined {
  if (typeof rawUrl !== 'string' || rawUrl.length > 8192) return;
  const url = URL.parse(rawUrl);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href.length > 8192) return;
  return { url: url.href, title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 240) : url.href };
}

export function regularProfileFile(file: string): fs.Stats | undefined {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error('Unexpected profile file.');
  return stat;
}

export function readProfileFile(file: string, limit: number): Buffer | undefined {
  if (!regularProfileFile(file)) return;
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile() || stat.size > limit) throw new Error('Profile file is too large.');
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const read = fs.readSync(descriptor, buffer, offset, buffer.length - offset, null);
      if (!read) break;
      offset += read;
    }
    return buffer.subarray(0, offset);
  } finally {
    fs.closeSync(descriptor);
  }
}
