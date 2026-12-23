import type { WebContents } from 'electron';

const leases = new WeakMap<WebContents, { count: number; restore: boolean }>();

/** Keep Chromium responsive while this page has work, including overlapping calls. */
export function keepPageResponsive(contents: WebContents): () => void {
  if (contents.isDestroyed()) return () => {};
  let lease = leases.get(contents);
  if (!lease) {
    lease = { count: 0, restore: contents.getBackgroundThrottling() };
    if (lease.restore) contents.setBackgroundThrottling(false);
    leases.set(contents, lease);
  }
  lease.count++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--lease.count !== 0) return;
    leases.delete(contents);
    if (lease.restore && !contents.isDestroyed()) contents.setBackgroundThrottling(true);
  };
}

export async function withResponsivePage<T>(contents: WebContents, action: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw new Error('Stopped before accessing the page.');
  const release = keepPageResponsive(contents);
  signal?.addEventListener('abort', release, { once: true });
  try {
    return await action();
  } finally {
    signal?.removeEventListener('abort', release);
    release();
  }
}
