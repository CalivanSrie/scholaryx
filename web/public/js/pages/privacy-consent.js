import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick, formatDate } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { privacyMe } from './privacy-notice-part.js';
import { cardTable } from '../components/table-cards.js';

export const ready = (me) => Boolean(me && me.privacy);

function systemRow(p) {
  return h('li', { class: 'pv-panel' },
    h('h3', { class: 'pv-title' }, pick(p.name)),
    h('p', { class: 'pv-hint' }, pick(p.description)),
    h('p', { class: 'pv-hint', role: 'status' }, p.given ? t('privacy.consent.givenOn', { date: p.at ? formatDate(p.at) : '-' }) : t('privacy.consent.notGiven')),
    h('div', { class: 'pv-actions' }, h('a', { class: 'btn btn--outline btn--sm', href: p.href }, t('privacy.consent.manageThere'))));
}

function customRow(p, reload) {
  const id = `pv-consent-${p.key.replace(/[^a-z0-9]/g, '-')}`;
  const input = h('input', { type: 'checkbox', role: 'switch', id, checked: p.given, 'aria-describedby': `${id}-hint` });
  const message = h('p', { class: 'pv-warn', role: 'alert', hidden: true });
  input.addEventListener('change', async () => {
    input.disabled = true;
    message.hidden = true;
    try {
      await api('/privacy/consents', { method: 'POST', body: { purposeKey: p.key, given: input.checked } });
      await reload();
    } catch (err) {
      input.checked = !input.checked;
      input.disabled = false;
      message.textContent = errorText(err);
      message.hidden = false;
    }
  });
  return h('li', { class: 'pv-panel' },
    h('h3', { class: 'pv-title' }, pick(p.name)),
    h('p', { class: 'pv-hint', id: `${id}-hint` }, pick(p.description)),
    h('div', { class: 'pv-actions' }, input, h('label', { for: id }, p.given ? t('privacy.consent.on') : t('privacy.consent.off'))),
    p.outdated ? h('p', { class: 'pv-hint' }, t('privacy.consent.outdated')) : '',
    p.given && p.at ? h('p', { class: 'pv-hint' }, t('privacy.consent.givenOn', { date: formatDate(p.at, { withTime: true }) })) : '',
    message);
}

function history(list) {
  if (!list.length) return '';
  return h('details', { class: 'pv-more' }, h('summary', {}, t('privacy.consent.history')),
    h('div', { class: 'table-scroll pv-scroll', tabindex: '0' },
      cardTable(h('table', { class: 'data-table pv-table' },
        h('thead', {}, h('tr', {}, ...['when', 'purpose', 'choice'].map((c) => h('th', { scope: 'col' }, t(`privacy.consent.col.${c}`))))),
        h('tbody', {}, ...list.map((r) => h('tr', {},
          h('td', {}, h('time', { datetime: r.at }, formatDate(r.at, { withTime: true }))),
          h('td', {}, r.name ? pick(r.name) : r.purposeKey),
          h('td', {}, r.given ? t('privacy.consent.gave') : t('privacy.consent.withdrew')))))))));
}

export async function render(box) {
  const draw = async (fresh) => {
    const data = await privacyMe(fresh);
    const purposes = Array.isArray(data.purposes) ? data.purposes : [];
    const system = purposes.filter((p) => p.source === 'system');
    const custom = purposes.filter((p) => p.source === 'custom');
    box.replaceChildren(
      h('div', { class: 'pv-panel' },
        h('h2', { class: 'pv-title' }, t('privacy.consent.title')),
        h('p', { class: 'pv-hint' }, t('privacy.consent.intro')),
        h('p', { class: 'pv-hint' }, t('privacy.consent.withdrawAnyTime'))),
      purposes.length ? h('ul', { class: 'pv-views', role: 'list' }, ...system.map(systemRow), ...custom.map((p) => customRow(p, () => draw(true))))
        : h('p', { class: 'pv-empty' }, t('privacy.consent.none')),
      history(Array.isArray(data.history) ? data.history : []));
  };
  await draw(false);
}
