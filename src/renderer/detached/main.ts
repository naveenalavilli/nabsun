import { detachedTabDragType } from '../../shared/tabDrag';

const tabId = location.hash.slice(1);
document.querySelector<HTMLElement>('#tab')?.addEventListener('dragstart', event => {
  if (!event.dataTransfer || !tabId) return;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData(detachedTabDragType, tabId);
});
