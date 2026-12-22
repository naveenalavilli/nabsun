import { parse, type DefaultTreeAdapterTypes } from 'parse5';

type Child = DefaultTreeAdapterTypes.ChildNode;

/** Read a browser's Netscape bookmark export without executing its HTML or fetching its resources. */
export function parseBookmarkExport(html: string): { url: string; title: string }[] {
  if (!/<!DOCTYPE\s+NETSCAPE-Bookmark-file-1\b/i.test(html)) throw Error('Choose an HTML bookmark export from your browser.');
  const result: { url: string; title: string }[] = [];
  const pending: Child[] = [...parse(html).childNodes].reverse();
  while (pending.length && result.length < 10_000) {
    const node = pending.pop()!;
    if ('tagName' in node && node.tagName === 'a') {
      const href = node.attrs.find(attr => attr.name === 'href')?.value ?? '';
      const parsed = href.length <= 8192 ? URL.parse(href) : null;
      if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) continue;
      const title = node.childNodes.map(child => child.nodeName === '#text' && 'value' in child ? child.value : '').join('').trim().slice(0, 240);
      result.push({ url: parsed.href, title: title || parsed.href });
    } else if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]);
    }
  }
  return result;
}
