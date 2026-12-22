import { h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';

export function pager({ offset = 0, size, total = null, more = false, go, shown = null, keys, label = '', format = String }) {
  const box = label ? h('nav', { class: 'pager', 'aria-label': t(label) }) : h('div', { class: 'pager' });
  const known = total !== null;
  const after = known ? offset + size < total : Boolean(more);
  if (!after && offset <= 0) return box;
  const count = shown === null ? size : shown;
  const to = known ? Math.min(total, offset + count) : offset + count;
  const from = to ? offset + 1 : 0;
  const step = (label, where, off, before) => {
    const b = h('button', { type: 'button', class: 'btn btn--outline btn--sm pager__step', disabled: off },
      before ? icon('chevron-left') : null, h('span', {}, label), before ? null : icon('chevron-right'));
    b.addEventListener('click', async () => {
      b.setAttribute('aria-busy', 'true');
      try {
        await go(where);
      } finally {
        b.removeAttribute('aria-busy');
      }
    });
    return b;
  };
  box.append(
    step(t(keys.prev), Math.max(0, offset - size), offset <= 0, true),
    h('span', { class: 'pager__count', 'aria-live': 'polite' }, t(keys.of, { from: format(from), to: format(to), total: known ? format(total) : '' })),
    step(t(keys.next), offset + size, !after, false),
  );
  return box;
}
