import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';

export function wireSelectAll(all, boxes) {
  const watched = new WeakSet();
  const live = () => boxes().filter((b) => b && !b.disabled);
  const sync = () => {
    const list = live();
    const on = list.filter((b) => b.checked).length;
    all.checked = on > 0 && on === list.length;
    all.indeterminate = on > 0 && on < list.length;
    all.disabled = !list.length;
    for (const b of list) {
      if (watched.has(b)) continue;
      watched.add(b);
      b.addEventListener('change', sync);
    }
  };
  all.addEventListener('change', () => {
    const want = all.checked;
    for (const b of live()) {
      if (b.checked === want) continue;
      b.checked = want;
      b.dispatchEvent(new Event('change', { bubbles: true }));
    }
    sync();
  });
  sync();
  return sync;
}

export function selectAllBox(boxes) {
  const all = h('input', { type: 'checkbox', 'aria-label': t('inbox.selectAll') });
  all.sync = wireSelectAll(all, boxes);
  return all;
}
