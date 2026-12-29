import { dialog, shell, systemPreferences } from 'electron';
export type MediaDevice = 'camera' | 'microphone';
export function mediaStatus(device: MediaDevice): string {
  if (!['camera', 'microphone'].includes(device)) throw Error('Unknown media device.');
  return process.platform === 'darwin' || process.platform === 'win32' ? systemPreferences.getMediaAccessStatus(device) : 'system-managed';
}
export async function openMediaSettings(device: MediaDevice) {
  if (!['camera', 'microphone'].includes(device)) throw Error('Unknown media device.');
  if (process.platform === 'darwin') await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?Privacy_${device === 'camera' ? 'Camera' : 'Microphone'}`);
  else if (process.platform === 'win32') await shell.openExternal(device === 'camera' ? 'ms-settings:privacy-webcam' : 'ms-settings:privacy-microphone');
}
export async function requestMediaAccess(devices: MediaDevice[]): Promise<boolean> {
  for (const device of [...new Set(devices)]) {
    let status = mediaStatus(device);
    if (process.platform === 'darwin' && status === 'not-determined') {
      if (!await systemPreferences.askForMediaAccess(device)) status = 'denied';
      else status = 'granted';
    }
    if (status === 'denied' || status === 'restricted') {
      const response = await dialog.showMessageBox({ type: 'info', title: `${device === 'camera' ? 'Camera' : 'Microphone'} access`,
        message: `Your operating system is blocking Nabsun’s ${device} access.`,
        detail: 'Allow Nabsun in your system privacy settings, then restart Nabsun and retry the call. Your site permission is separate from this system setting.',
        buttons: ['Cancel', 'Open system settings'], defaultId: 0, cancelId: 0, noLink: true });
      if (response.response === 1) await openMediaSettings(device);
      return false;
    }
  }
  return true;
}
