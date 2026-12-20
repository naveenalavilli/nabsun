import type { WebContents } from 'electron';

export function bindWheelZoom(
  contents: WebContents,
  zoom: (direction: 'in' | 'out') => void,
  isActive: () => boolean,
) {
  // Electron disables native trackpad and touchscreen pinch by default.
  contents.on('dom-ready', () => {
    void contents.setVisualZoomLevelLimits(1, 3).catch(error => {
      if (!contents.isDestroyed()) console.warn('[zoom] Could not enable pinch zoom:', error);
    });
  });

  let lastWheelZoom = -Infinity;
  const apply = (direction: 'in' | 'out') => {
    if (contents.isDestroyed() || !isActive()) return;
    const now = performance.now();
    if (now - lastWheelZoom < 105) return;
    lastWheelZoom = now;
    zoom(direction);
  };
  contents.on('zoom-changed', (_event, direction) => apply(direction));
  contents.ipc.on('page:wheel-zoom', (_event, direction: unknown, initialZoom: unknown) => {
    if (contents.isDestroyed() || (direction !== 'in' && direction !== 'out') ||
      typeof initialZoom !== 'number' || !Number.isFinite(initialZoom)) return;
    // The preload covers views where Electron does not emit a native wheel event.
    if (Math.abs(contents.getZoomFactor() - initialZoom) <= 0.001) apply(direction);
  });
}
