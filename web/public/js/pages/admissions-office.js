import { boot, start } from '../core/boot.js';
import { $, h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { errorText } from '../core/errors.js';

const MODULE = /^\.\/admissions-office-[a-z-]{2,30}\.js$/;

function say(text) {
  const box = $('#ao-message');
  box.textContent = text || '';
  box.hidden = !text;
}

async function loadViews(me) {
  const out = {};
  for (const tab of document.querySelectorAll('#ao-tabs [role="tab"][data-module]')) {
    const file = tab.dataset.module;
    if (!MODULE.test(file)) continue;
    try {
      const mod = await import(file);
      if (typeof mod.ready === 'function' && typeof mod.render === 'function' && mod.ready(me)) out[tab.dataset.view] = (box) => mod.render(box, me, { say });
    } catch (err) {
      console.error(err);
    }
  }
  return out;
}

start(async () => {
  const { me } = await boot({ page: 'admissions-office', titleKey: 'admissions.office.title' });
  const views = me ? await loadViews(me) : {};
  const names = [...document.querySelectorAll('#ao-tabs [role="tab"]')].map((b) => b.dataset.view).filter((v) => views[v]);
  if (!names.length) {
    say(t('admissions.office.noRight'));
    return;
  }
  const holder = $('#ao-views');
  const boxes = new Map(names.map((n) => [n, h('section', { class: 'ao-view ae-view', id: `ao-view-${n}`, role: 'tabpanel', hidden: true })]));
  holder.replaceChildren(...boxes.values());
  const current = () => (names.includes(location.hash.slice(1)) ? location.hash.slice(1) : names[0]);
  const show = async () => {
    say('');
    const name = current();
    document.querySelectorAll('#ao-tabs [role="tab"]').forEach((tab) => {
      tab.hidden = !names.includes(tab.dataset.view);
      tab.setAttribute('aria-selected', String(tab.dataset.view === name));
      tab.setAttribute('aria-controls', `ao-view-${tab.dataset.view}`);
    });
    for (const [n, box] of boxes) box.hidden = n !== name;
    try {
      await views[name](boxes.get(name));
    } catch (err) {
      say(errorText(err));
    }
  };
  document.querySelectorAll('#ao-tabs [role="tab"]').forEach((tab) => {
    tab.addEventListener('click', () => {
      history.replaceState(null, '', `/admissions-office#${tab.dataset.view}`);
      show();
    });
  });
  await show();
  window.addEventListener('hashchange', show);
});
