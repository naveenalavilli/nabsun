import path from 'node:path';
import { app, nativeImage, type BaseWindow, type NativeImage } from 'electron';

// Match the installer shortcut or Electron's Start-menu entry for dev toasts.
export function windowsAppId(): string {
  return app.isPackaged ? 'com.nabsun.app' : process.execPath;
}
let windowIcon: NativeImage | undefined;

export function brandWindow(window: BaseWindow): void {
  if (process.platform !== 'win32') return;
  windowIcon ??= nativeImage.createFromPath(path.join(__dirname, '..', 'window-icon.png')).resize({ width: 128 });
  if (!windowIcon.isEmpty()) window.setIcon(windowIcon);
  if (!app.isPackaged) return;

  // The portable launcher stays on disk after its extracted runtime is removed.
  const launcher = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  window.setAppDetails({
    appId: windowsAppId(),
    appIconPath: launcher,
    relaunchCommand: `"${launcher}"`,
    relaunchDisplayName: app.getName(),
  });
}
