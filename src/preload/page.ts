import { enableWheelZoom } from './wheelZoom';

// The sandboxed preload also runs in frames so a wheel gesture over an iframe
// zooms the whole tab. Selection and password features remain top-frame only.
if (process.isMainFrame) require('./pageFeatures');

enableWheelZoom();
