import { dialog, type MenuItemConstructorOptions } from 'electron';
import { SitePermissions, siteCapabilityLabels, type SiteCapability } from './sitePermissions';
import { mediaStatus, openMediaSettings } from './mediaAccess';
export function sitePermissionMenu(sites: SitePermissions, origin: string, current: () => boolean, reload: () => void): MenuItemConstructorOptions[] {
  return (Object.keys(siteCapabilityLabels) as SiteCapability[]).map(capability => ({
    label: `${siteCapabilityLabels[capability]}: ${sites.decision(origin, capability) === 'ask' ? capability === 'popups' ? 'Browser default' : 'Ask' : sites.decision(origin, capability) === 'allow' ? 'Allowed' : 'Blocked'}`,
    submenu: [
      ...(['ask', 'allow', 'block'] as const).map(value => ({
        label: value === 'ask' ? capability === 'popups' ? 'Use browser default' : 'Ask each time' : value === 'allow' ? 'Allow on this site' : 'Block on this site',
        type: 'radio' as const, checked: sites.decision(origin, capability) === value,
        click: () => { if (current()) { try { sites.set(origin, capability, value); reload(); } catch { dialog.showErrorBox('Website permission', 'Could not save this permission. Try again.'); } } },
      })),
      ...(capability === 'camera' || capability === 'microphone' || capability === 'location' ? [
        { type: 'separator' as const },
        { label: capability === 'location' ? 'Location Services must also allow Nabsun' : `System access: ${mediaStatus(capability)}`, enabled: false },
        { label: 'Open system privacy settings', enabled: process.platform === 'darwin' || process.platform === 'win32', click: () => { void openMediaSettings(capability).catch(() => dialog.showErrorBox('System settings', 'Could not open system privacy settings.')); } },
      ] : []),
    ],
  }));
}
