import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick, formatDate } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { pager as pagerBar } from '../components/pager.js';
import { cardTable } from '../components/table-cards.js';

const PAGE = 50;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const ready = (me) => Boolean(me && me.accessLog && me.accessLog.own);

function viewerText(v) {
  if (!v) return t('accesslog.viewer.unknown');
  if (v.system === 'apikey') return v.name ? t('accesslog.viewer.apikey', { name: v.name }) : t('accesslog.viewer.apikeyUnnamed');
  if (v.system) return t('accesslog.viewer.job');
  const name = v.name || t('accesslog.viewer.unknown');
  return v.role ? `${name} · ${pick(v.role)}` : name;
}

function field(label, input) {
  const id = `pv-${Math.random().toString(36).slice(2, 10)}`;
  input.id = id;
  input.classList.add('field__input');
  return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), input);
}

function pager(offset, total, go) {
  return pagerBar({ offset, size: PAGE, total, go, keys: { prev: 'accesslog.prev', next: 'accesslog.next', of: 'accesslog.pageOf' } });
}

export async function render(box) {
  const params = new URLSearchParams(location.search);
  const day = (k) => (DAY.test(params.get(k) || '') ? params.get(k) : '');
  const state = { from: day('from'), to: day('to'), offset: 0 };
  const from = h('input', { type: 'date', value: state.from });
  const to = h('input', { type: 'date', value: state.to });
  const form = h('form', { class: 'pv-bar', role: 'search' }, field(t('accesslog.from'), from), field(t('accesslog.to'), to),
    h('button', { type: 'submit', class: 'btn btn--outline' }, t('accesslog.show')));
  const results = h('div', { class: 'pv-results', 'aria-live': 'polite' });
  box.replaceChildren(
    h('div', { class: 'pv-panel' },
      h('h2', { class: 'pv-title' }, t('accesslog.views.title')),
      h('p', { class: 'pv-hint' }, t('accesslog.views.intro')),
      h('details', { class: 'pv-more' }, h('summary', {}, t('accesslog.views.whatTitle')),
        h('ul', { class: 'pv-list' }, ...['grades', 'records', 'services', 'notLogged'].map((k) => h('li', {}, t(`accesslog.views.what.${k}`)))))),
    form, results);
  async function load() {
    results.replaceChildren(h('p', { class: 'pv-hint' }, t('common.loading')));
    const qs = new URLSearchParams({ limit: String(PAGE), offset: String(state.offset) });
    if (state.from) qs.set('from', state.from);
    if (state.to) qs.set('to', state.to);
    let data;
    try {
      data = await api(`/privacy/views?${qs}`);
    } catch (err) {
      results.replaceChildren(h('p', { class: 'pv-warn', role: 'alert' }, errorText(err)));
      return;
    }
    if (!data.items.length) {
      results.replaceChildren(h('p', { class: 'pv-empty' }, state.from || state.to ? t('accesslog.views.noneInRange') : t('accesslog.views.none')));
      return;
    }
    const rows = data.items.map((v) => h('tr', {},
      h('td', {}, h('time', { datetime: v.at }, formatDate(v.at, { withTime: true }))),
      h('td', {}, pick(v.label)),
      h('td', {}, viewerText(v.viewer))));
    results.replaceChildren(
      h('div', { class: 'table-scroll pv-scroll', tabindex: '0' },
        cardTable(h('table', { class: 'data-table pv-table' },
          h('caption', { class: 'pv-caption' }, t('accesslog.views.total', { n: data.total })),
          h('thead', {}, h('tr', {}, ...['when', 'what', 'who'].map((c) => h('th', { scope: 'col' }, t(`accesslog.col.${c}`))))),
          h('tbody', {}, ...rows)))),
      pager(state.offset, data.total, (offset) => {
        state.offset = offset;
        load();
      }));
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    Object.assign(state, { from: from.value, to: to.value, offset: 0 });
    load();
  });
  await load();
}
