import { boot, start } from '../core/boot.js';
import { $, h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { featureOn } from '../core/features.js';
import { errorText } from '../core/errors.js';
import { PRIVACY_PARTS } from './privacy-parts.js';

const ID = /^[a-z][a-z0-9-]{1,30}$/;

async function partsFor(me) {
  const out = [];
  for (const part of PRIVACY_PARTS) {
    if (!ID.test(part.id) || !featureOn(part.feature)) continue;
    try {
      const mod = await import(part.module);
      if (typeof mod.ready === 'function' && typeof mod.render === 'function' && mod.ready(me)) out.push({ ...part, mod });
    } catch (err) {
      console.error(err);
    }
  }
  return out;
}

start(async () => {
  const { me } = await boot({ page: 'privacy', titleKey: 'privacy.nav' });
  const parts = await partsFor(me);
  const tabs = $('#pv-tabs');
  const views = $('#pv-views');
  const message = $('#pv-message');
  if (!parts.length) {
    views.replaceChildren(h('p', { class: 'pv-empty' }, t('accesslog.privacy.none')));
    return;
  }
  const boxes = new Map(parts.map((p) => [p.id, h('section', { class: 'pv-view', id: `pv-view-${p.id}`, role: 'tabpanel', hidden: true })]));
  const drawn = new Set();
  views.replaceChildren(...boxes.values());
  const current = () => {
    const asked = location.hash.slice(1);
    return parts.some((p) => p.id === asked) ? asked : parts[0].id;
  };
  let show = async () => {};
  const buttons = parts.map((p) => {
    const b = h('button', { type: 'button', role: 'tab', 'data-view': p.id, 'aria-selected': 'false', 'aria-controls': `pv-view-${p.id}` }, t(p.label));
    b.addEventListener('click', () => {
      history.replaceState(null, '', `/privacy${location.search}#${p.id}`);
      show();
    });
    return b;
  });
  tabs.replaceChildren(...buttons);
  tabs.hidden = parts.length < 2;
  show = async () => {
    const name = current();
    message.hidden = true;
    for (const b of buttons) b.setAttribute('aria-selected', String(b.dataset.view === name));
    for (const [id, box] of boxes) box.hidden = id !== name;
    if (drawn.has(name)) return;
    drawn.add(name);
    const part = parts.find((p) => p.id === name);
    try {
      await part.mod.render(boxes.get(name), me);
    } catch (err) {
      drawn.delete(name);
      message.textContent = errorText(err);
      message.hidden = false;
    }
  };
  await show();
  window.addEventListener('hashchange', show);
});
