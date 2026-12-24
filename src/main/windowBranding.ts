import path from 'node:path';
import { app, nativeImage, type BaseWindow, type NativeImage } from 'electron';

// The installed ID matches the installer shortcuts. Source runs use a
// separate taskbar group so Windows never picks up their Electron executable.
export function windowsAppId(): string {
  return app.isPackaged ? 'com.nabsun.app' : 'com.nabsun.app.dev';
}
let windowIcon: NativeImage | undefined;

export function brandWindow(window: BaseWindow): void {
  if (process.platform !== 'win32') return;
  windowIcon ??= nativeImage.createFromPath(path.join(__dirname, '..', 'window-icon.png')).resize({ width: 128 });
  window.setIcon(windowIcon);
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
