export const browserImportCategories = ['bookmarks', 'history', 'tabs'] as const;
export type BrowserImportCategory = typeof browserImportCategories[number];
export type ImportBrowser = 'Chrome' | 'Edge' | 'Firefox' | 'Brave' | 'Vivaldi';

export interface BrowserImportProfile {
  id: string;
  browser: ImportBrowser;
  name: string;
}

export interface BrowserImportResult {
  bookmarks: number;
  history: number;
  tabs: number;
  unavailable: BrowserImportCategory[];
  failed: BrowserImportCategory[];
  tabsLimited: boolean;
}

export interface PasswordImportResult {
  added: number;
  duplicates: number;
  conflicts: number;
  invalid: number;
}
