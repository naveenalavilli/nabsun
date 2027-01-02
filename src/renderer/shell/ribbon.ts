import { t } from './i18n';
import type { WindowState } from '../../shared/types';
import type { RibbonAction } from '../../shared/browserRibbon';
const root = () => document.querySelector<HTMLElement>('#browser-ribbon')!;
let state: WindowState | null = null;
let busy = false;
export function renderRibbon(next: WindowState) {
  state = next;
  root().hidden = !next.ribbonVisible;
  const zoom = root().querySelector<HTMLButtonElement>('[data-ribbon=zoom-reset]')!;
  zoom.textContent = `${next.pageZoom ?? 100}%`;
  zoom.setAttribute('aria-label', t('Reset page zoom to default (currently {zoom}%)').replace('{zoom}', String(next.pageZoom ?? 100)));
  for (const button of root().querySelectorAll<HTMLButtonElement>('[data-ribbon]')) button.disabled = busy || !next.pageActionsAvailable;
}
export function startRibbon(find: () => void) {
  const status = root().querySelector<HTMLElement>('[role=status]')!;
  root().addEventListener('click', async event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!button || button.disabled || busy) return;
    const action = button.dataset.ribbon;
    status.textContent = '';
    if (action === 'find') { find(); return; }
    busy = true; if (state) renderRibbon(state);
    try {
      if (button.id === 'ribbon-hide') await window.nabsun.settings.set({ browserRibbonVisible: false });
      else if (action) status.textContent = (await window.nabsun.window.ribbonAction(action as RibbonAction)).message;
    } catch (error) { status.textContent = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : 'Could not complete the browser action.'; }
    finally { busy = false; if (state) renderRibbon(state); }
  });
}
