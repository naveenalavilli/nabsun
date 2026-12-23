import type { MenuItemConstructorOptions } from 'electron';
import { interfaceText } from '../shared/interfaceMessages';
import type { InterfaceLanguage } from '../shared/interfaceLanguage';

export function localizedMenu(items: MenuItemConstructorOptions[], locale: InterfaceLanguage): MenuItemConstructorOptions[] {
  return items.map(item => ({
    ...item,
    ...(item.label ? { label: interfaceText(locale, item.label) } : {}),
    ...(Array.isArray(item.submenu) ? { submenu: localizedMenu(item.submenu, locale) } : {}),
  }));
}
