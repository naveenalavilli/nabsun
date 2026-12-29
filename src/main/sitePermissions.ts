import { dialog, type WebContents } from 'electron';
import { JsonStore } from './store';
import { requestMediaAccess, type MediaDevice } from './mediaAccess';
export type SiteCapability = 'camera' | 'microphone' | 'location' | 'notifications' | 'clipboard-read' | 'popups';
interface SiteDecision { origin: string; capability: SiteCapability; allowed: boolean }
interface PermissionFile { decisions: SiteDecision[] }
export type PermissionPrompt = (origin: string, capabilities: SiteCapability[]) => Promise<'once' | 'remember' | 'deny'>;
export const siteCapabilityLabels: Record<SiteCapability, string> = {
  camera: 'Camera', microphone: 'Microphone', location: 'Location', notifications: 'Notifications', 'clipboard-read': 'Clipboard', popups: 'Pop-ups',
};
const valid = new Set(Object.keys(siteCapabilityLabels));
export function permissionOrigin(url: string) {
  try { const parsed = new URL(url); return ['http:', 'https:'].includes(parsed.protocol) ? parsed.origin : null; } catch { return null; }
}
/** Native prompts cannot be answered by assistant tools. Private choices remain in memory. */
export class SitePermissions {
  private store?: JsonStore<PermissionFile>;
  private memory: SiteDecision[] = [];
  private pending = new Set<string>();
  private transient = new Map<number, { origin: string; capabilities: Set<SiteCapability> }>();
  private epochs = new Map<number, number>();
  private revision = 0;
  private readonly prompt: PermissionPrompt;
  private readonly mediaAccess: (devices: MediaDevice[]) => Promise<boolean>;
  constructor(prompt?: PermissionPrompt, options: { persistent?: boolean; mediaAccess?: (devices: MediaDevice[]) => Promise<boolean> } = {}) {
    if (options.persistent !== false) this.store = new JsonStore<PermissionFile>('site-permissions.json', { decisions: [] });
    this.mediaAccess = options.mediaAccess ?? requestMediaAccess;
    this.prompt = prompt ?? (async (origin, capabilities) => {
      const result = await dialog.showMessageBox({ type: 'question', title: 'Site permission',
        message: `Allow ${origin} to use ${capabilities.map(cap => siteCapabilityLabels[cap].toLowerCase()).join(' and ')}?`,
        detail: options.persistent === false ? 'Choices apply only to this private window and are discarded when it closes.' : 'Change remembered choices using Site controls beside the address bar or Website permissions in Settings.',
        buttons: ['Block', 'Allow once', options.persistent === false ? 'Allow in this private window' : 'Always allow on this site'],
        defaultId: 0, cancelId: 0, noLink: true });
      return result.response === 2 ? 'remember' : result.response === 1 ? 'once' : 'deny';
    });
  }
  list(): SiteDecision[] {
    const decisions = this.store?.get().decisions ?? this.memory;
    return Array.isArray(decisions) ? decisions.filter(item => item && typeof item.origin === 'string' &&
      permissionOrigin(item.origin) === item.origin && valid.has(item.capability) && typeof item.allowed === 'boolean').map(item => ({ ...item })) : [];
  }
  private commit(decisions: SiteDecision[]) {
    if (this.store) this.store.commit({ decisions }); else this.memory = decisions;
    this.revision++;
  }
  decision(origin: string, capability: SiteCapability): 'ask' | 'allow' | 'block' {
    const decision = this.list().find(item => item.origin === origin && item.capability === capability);
    return decision ? decision.allowed ? 'allow' : 'block' : 'ask';
  }
  set(origin: string, capability: SiteCapability, value: 'ask' | 'allow' | 'block') {
    if (typeof origin !== 'string' || permissionOrigin(origin) !== origin || !valid.has(capability) || !['ask', 'allow', 'block'].includes(value)) throw Error('Choose a valid website and permission.');
    const decisions = this.list().filter(item => item.origin !== origin || item.capability !== capability);
    this.commit(value === 'ask' ? decisions : [...decisions, { origin, capability, allowed: value === 'allow' }].slice(-1000));
    for (const grant of this.transient.values()) if (grant.origin === origin) grant.capabilities.delete(capability);
  }
  revoke(origin?: string) {
    this.commit(origin ? this.list().filter(item => item.origin !== origin) : []);
    for (const [id, grant] of this.transient) if (!origin || grant.origin === origin) this.transient.delete(id);
  }
  allowed(origin: string, capability: SiteCapability, wc?: WebContents | null) {
    const decision = this.decision(origin, capability);
    if (decision !== 'ask') return decision === 'allow';
    const grant = wc ? this.transient.get(wc.id) : undefined;
    return grant?.origin === origin && grant.capabilities.has(capability) || false;
  }
  private track(wc: WebContents) {
    if (this.epochs.has(wc.id)) return;
    const id = wc.id;
    this.epochs.set(id, 0);
    wc.on('did-start-navigation', details => {
      if (details.isMainFrame && !details.isSameDocument) { this.transient.delete(id); this.epochs.set(id, (this.epochs.get(id) ?? 0) + 1); }
    });
    wc.once('destroyed', () => { this.transient.delete(id); this.epochs.delete(id); });
  }
  async request(wc: WebContents | null, requestingUrl: string, capabilities: SiteCapability[]) {
    const origin = permissionOrigin(requestingUrl);
    if (!wc || wc.isDestroyed() || !origin || !capabilities.length || capabilities.some(cap => !valid.has(cap)) || permissionOrigin(wc.getURL()) !== origin) return false;
    this.track(wc);
    const epoch = this.epochs.get(wc.id), revision = this.revision;
    const current = () => !wc.isDestroyed() && permissionOrigin(wc.getURL()) === origin && this.epochs.get(wc.id) === epoch;
    if (capabilities.some(cap => this.decision(origin, cap) === 'block')) return false;
    const missing = [...new Set(capabilities)].filter(cap => !this.allowed(origin, cap, wc));
    // Only unanswered site prompts are deduplicated. Already-approved camera
    // and microphone requests must not share an empty key while OS consent waits.
    const key = missing.length ? origin + '|' + [...missing].sort().join(',') : undefined;
    if (key && this.pending.has(key)) return false;
    if (key) this.pending.add(key);
    try {
      if (missing.length) {
        const decision = await this.prompt(origin, missing);
        if (!current() || this.revision !== revision) return false;
        if (decision === 'once') {
          const grant = this.transient.get(wc.id) ?? { origin, capabilities: new Set<SiteCapability>() };
          for (const cap of missing) grant.capabilities.add(cap);
          this.transient.set(wc.id, grant);
        } else {
          const decisions = this.list().filter(item => item.origin !== origin || !missing.includes(item.capability));
          this.commit([...decisions, ...missing.map(capability => ({ origin, capability, allowed: decision === 'remember' }))].slice(-1000));
        }
        if (decision === 'deny') return false;
      }
      const systemAllowed = await this.mediaAccess(capabilities.filter((cap): cap is MediaDevice => cap === 'camera' || cap === 'microphone'));
      return systemAllowed && current() && capabilities.every(cap => this.allowed(origin, cap, wc));
    } finally { if (key) this.pending.delete(key); }
  }
}
