import { randomUUID } from 'node:crypto';
import type { SavedWorkspace, TabState } from '../shared/types';
import { JsonStore } from './store';
import type { TabManager } from './tabs';

const maxTabs = 30;
const maxWorkspaces = 100;

function webUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 8192) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password;
  } catch {
    return false;
  }
}

function workspaceName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 80) throw new Error('Enter a workspace name of 1–80 characters.');
  return name;
}

export class SavedWorkspaces {
  private readonly store = new JsonStore<{ entries: SavedWorkspace[] }>('saved-workspaces.json', { entries: [] });

  list(): SavedWorkspace[] {
    const { entries } = this.store.get();
    return Array.isArray(entries) ? entries.filter(entry =>
      entry && typeof entry.id === 'string' && typeof entry.name === 'string' &&
      Array.isArray(entry.pages) && entry.pages.length > 0 && entry.pages.length <= maxTabs &&
      entry.pages.every(page => page && webUrl(page.url) && typeof page.title === 'string')) : [];
  }

  candidates(tabs: TabManager): TabState[] {
    return tabs.states.filter(tab => webUrl(tab.url));
  }

  save(value: unknown, ids: unknown, tabs: TabManager, chatId?: string): SavedWorkspace {
    const name = workspaceName(value);
    if (!Array.isArray(ids) || !ids.length || ids.length > maxTabs || ids.some(id => typeof id !== 'string')) {
      throw new Error('Select between 1 and 30 website tabs.');
    }
    const requested = new Set(ids);
    const selected = this.candidates(tabs).filter(tab => requested.has(tab.id));
    if (selected.length !== requested.size) throw new Error('Some tabs are no longer available. Refresh the list and try again.');
    const entries = this.list();
    if (entries.length >= maxWorkspaces) throw new Error('Remove a saved workspace before adding another.');
    const pages = selected.map(tab => ({ url: tab.url, title: tab.title.slice(0, 240) }));
    const entry = { id: randomUUID(), name, pages, ...(chatId ? { chatId } : {}), activeIndex: Math.max(0, selected.findIndex(tab => tab.id === tabs.active?.id)) };
    this.store.commit({ entries: [entry, ...entries] });
    return entry;
  }

  rename(id: unknown, value: unknown): void {
    const name = workspaceName(value);
    const entry = this.get(id);
    this.store.commit({ entries: this.list().map(item => item.id === entry.id ? { ...item, name } : item) });
  }

  importTabs(name: string, pages: SavedWorkspace['pages']): { count: number; limited: boolean } {
    const entries = this.list();
    const added: SavedWorkspace[] = [];
    let count = 0;
    let limited = false;
    for (let start = 0; start < pages.length; start += maxTabs) {
      const chunk = pages.slice(start, start + maxTabs);
      const label = pages.length > maxTabs ? `${name.slice(0, 72)} ${start / maxTabs + 1}` : name.slice(0, 80);
      const urls = JSON.stringify(chunk.map(page => page.url));
      if (entries.some(entry => entry.name === label && JSON.stringify(entry.pages.map(page => page.url)) === urls)) continue;
      if (entries.length + added.length >= maxWorkspaces) {
        limited = true;
        break;
      }
      added.push({ id: randomUUID(), name: label, pages: chunk, activeIndex: 0 });
      count += chunk.length;
    }
    if (added.length) this.store.commit({ entries: [...added, ...entries] });
    return { count, limited };
  }

  remove(id: unknown): void {
    const entry = this.get(id);
    this.store.commit({ entries: this.list().filter(item => item.id !== entry.id) });
  }

  removePage(id: unknown, index: unknown, expectedPages: unknown): SavedWorkspace {
    const entry = this.get(id);
    if (expectedPages !== JSON.stringify(entry.pages)) {
      throw new Error('The saved tabs changed. Refresh the workspace and try again.');
    }
    if (entry.pages.length <= 1 || typeof index !== 'number' ||
        !Number.isInteger(index) || index < 0 || index >= entry.pages.length) {
      throw new Error('A workspace must keep at least one saved tab.');
    }
    const pages = entry.pages.filter((_page, position) => position !== index);
    const activeIndex = Number.isInteger(entry.activeIndex) ? entry.activeIndex : 0;
    const updated = {
      ...entry,
      pages,
      activeIndex: Math.max(0, Math.min(pages.length - 1, activeIndex - Number(index < activeIndex))),
    };
    this.store.commit({ entries: this.list().map(item => item.id === entry.id ? updated : item) });
    return updated;
  }

  open(id: unknown, tabs: TabManager): string[] {
    const entry = this.get(id);
    const opened = entry.pages.map(page => tabs.create(page.url, { background: true }).id);
    const activeIndex = Number.isInteger(entry.activeIndex) ? entry.activeIndex : 0;
    tabs.activate(opened[activeIndex] ?? opened[0], false);
    return opened;
  }

  private get(id: unknown): SavedWorkspace {
    const entry = this.list().find(item => item.id === id);
    if (!entry) throw new Error('This workspace is no longer available.');
    return entry;
  }
}
