import { ipcRenderer, webFrame } from 'electron';

// The sandboxed preload also runs in frames so a wheel gesture over an iframe
// zooms the whole tab. Selection and password features remain top-frame only.
if (process.isMainFrame) require('./pageFeatures');

let pending: WheelEvent[] = [];
let timer: number | undefined;
let distance = 0;
let lastGesture = -Infinity;

window.addEventListener('wheel', event => {
  const zoomModifier = event.ctrlKey || (process.platform === 'darwin' && event.metaKey);
  if (!event.isTrusted || !zoomModifier || event.altKey || !event.deltaY) return;
  if (pending.length < 32) pending.push(event);
  if (timer !== undefined) return;
  const initialZoom = webFrame.getZoomFactor();
  const initialVisualScale = window.visualViewport?.scale;
  timer = window.setTimeout(() => {
    timer = undefined;
    const now = performance.now();
    if (window.visualViewport?.scale !== initialVisualScale) {
      // Chromium already handled a native pinch. Avoid also changing page zoom.
      pending = [];
      distance = 0;
      return;
    }
    if (now - lastGesture > 180) distance = 0;
    // Run after website listeners and leave any consumed gesture alone.
    for (const wheel of pending) {
      if (!wheel.defaultPrevented) {
        const unit = wheel.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 1 : 40;
        distance += wheel.deltaY * unit;
        lastGesture = now;
      }
    }
    pending = [];
    if (Math.abs(distance) < 40) return;
    ipcRenderer.send('page:wheel-zoom', distance < 0 ? 'in' : 'out', initialZoom);
    distance = 0;
  }, 45);
}, { capture: true, passive: true });
