import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick, formatDate } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { withProof } from '../components/proof-dialog.js';
import { setUpTabs, field, say } from './office-tabs.js';
import { pager as pagerBar } from '../components/pager.js';
import { cardTable } from '../components/table-cards.js';

const P = 'al';
const PAGE = 50;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const search = { subject: '', viewer: '', what: '', from: '', to: '', offset: 0 };

function person(p) {
  if (!p) return '-';
  const name = p.name || t('accesslog.viewer.unknown');
  return p.studentId ? `${name} (${p.studentId})` : name;
}

function viewerCell(v) {
  if (!v) return '-';
  if (v.kind === 'apikey') return v.name ? t('accesslog.viewer.apikey', { name: v.name }) : t('accesslog.viewer.apikeyUnnamed');
  if (v.kind === 'system') return t('accesslog.viewer.job');
  return h('span', { class: 'al-who' }, h('span', {}, person(v)), v.role ? h('span', { class: 'al-role' }, pick(v.role)) : '');
}

function table(columns, rows, caption) {
  return h('div', { class: 'table-scroll al-scroll', tabindex: '0' },
    cardTable(h('table', { class: 'data-table al-table' },
      caption ? h('caption', { class: 'al-caption' }, caption) : '',
      h('thead', {}, h('tr', {}, ...columns.map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((cell) => h('td', {}, cell === null || cell === undefined || cell === '' ? '-' : cell))))))));
}

function pager(offset, total, go) {
  return pagerBar({ offset, size: PAGE, total, go, keys: { prev: 'accesslog.prev', next: 'accesslog.next', of: 'accesslog.pageOf' } });
}

const queryOf = (f, extra = {}) => {
  const qs = new URLSearchParams(extra);
  for (const k of ['subject', 'viewer', 'what', 'from', 'to']) if (f[k]) qs.set(k, f[k]);
  return qs;
};

async function searchView(box) {
  const data = await api(`/access-log?${queryOf(search, { limit: String(PAGE), offset: String(search.offset) })}`);
  const input = (k, type = 'text') => h('input', { type, value: search[k], maxlength: '80', autocomplete: 'off' });
  const subject = input('subject');
  const viewer = input('viewer');
  const from = input('from', 'date');
  const to = input('to', 'date');
  const what = h('select', {}, h('option', { value: '' }, t('accesslog.allKinds')),
    ...data.kinds.map((k) => h('option', { value: k.what, selected: k.what === search.what }, pick(k.name))));
  const bar = h('form', { class: 'al-bar' },
    field(t('accesslog.subject'), subject), field(t('accesslog.viewerField'), viewer), field(t('accesslog.kind'), what),
    field(t('accesslog.from'), from), field(t('accesslog.to'), to),
    h('button', { type: 'submit', class: 'btn btn--outline' }, t('accesslog.search')));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    Object.assign(search, { subject: subject.value.trim(), viewer: viewer.value.trim(), what: what.value, from: from.value, to: to.value, offset: 0 });
    searchView(box).catch((err) => say(P, errorText(err)));
  });
  const rows = data.items.map((r) => [
    h('time', { datetime: r.at }, formatDate(r.at, { withTime: true })), person(r.subject), viewerCell(r.viewer), pick(r.label), h('span', { class: 'al-ref' }, r.ref || '-'),
  ]);
  const csv = h('a', { class: 'btn btn--outline btn--sm', href: `/api/access-log.csv?${queryOf(search)}`, download: '' }, t('accesslog.csv'));
  box.replaceChildren(
    h('p', { class: 'al-hint' }, t('accesslog.searchNote')),
    bar,
    data.items.length ? h('div', { class: 'al-actions' }, csv) : '',
    data.items.length ? table([t('accesslog.col.when'), t('accesslog.col.subject'), t('accesslog.col.who'), t('accesslog.col.what'), t('accesslog.col.ref')], rows, t('accesslog.found', { n: data.total }))
      : h('p', { class: 'empty' }, t('accesslog.noneFound')),
    pager(search.offset, data.total, (offset) => {
      search.offset = offset;
      searchView(box).catch((err) => say(P, errorText(err)));
    }),
  );
}

async function heavyView(box, asked = '') {
  const params = new URLSearchParams(location.search);
  const want = asked || (DAY.test(params.get('day') || '') ? params.get('day') : '');
  const data = await api(`/access-log/heavy${want ? `?day=${want}` : ''}`);
  const day = h('input', { type: 'date', value: data.day });
  const bar = h('form', { class: 'al-bar' }, field(t('accesslog.day'), day), h('button', { type: 'submit', class: 'btn btn--outline' }, t('accesslog.show')));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    heavyView(box, day.value).catch((err) => say(P, errorText(err)));
  });
  const open = (v) => {
    if (v.kind !== 'user' || !v.studentId) return '';
    const b = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('accesslog.openReads'));
    b.addEventListener('click', () => {
      Object.assign(search, { subject: '', viewer: v.studentId, what: '', from: data.day, to: data.day, offset: 0 });
      location.hash = '#search';
    });
    return b;
  };
  const rows = data.items.map((r) => [viewerCell(r.viewer), String(r.subjects), String(r.reads), open(r.viewer)]);
  box.replaceChildren(
    h('p', { class: 'al-hint' }, t('accesslog.heavyNote', { n: data.minSubjects })),
    bar,
    data.items.length ? table([t('accesslog.col.who'), t('accesslog.col.people'), t('accesslog.col.reads'), ''], rows, t('accesslog.heavyFound', { n: data.items.length, day: formatDate(`${data.day}T12:00:00Z`) }))
      : h('p', { class: 'empty' }, t('accesslog.heavyNone')),
  );
}

async function settingsView(box) {
  const data = await api('/access-log/settings');
  const min = h('input', { type: 'number', step: '1', min: '10', max: '1000', inputmode: 'numeric', value: String(data.settings.heavyMinSubjects) });
  const error = h('p', { class: 'al-warn', role: 'alert', hidden: true });
  const form = h('form', { class: 'al-form' }, field(t('accesslog.setting.heavyMinSubjects'), min), h('p', { class: 'field__hint' }, t('accesslog.setting.heavyHint')), error,
    h('div', { class: 'al-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('accesslog.save'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    try {
      await withProof((proof) => api('/access-log/settings', { method: 'POST', body: { heavyMinSubjects: Number(min.value), ...proof } }));
      say(P, t('accesslog.saved'));
    } catch (err) {
      error.textContent = err && err.code === 'invalid_fields' ? t('accesslog.setting.invalid') : errorText(err);
      error.hidden = false;
    }
  });
  box.replaceChildren(form);
}

start(async () => {
  const { me } = await boot({ page: 'access-log', titleKey: 'accesslog.pageTitle' });
  const audit = Boolean(me && me.accessLog && me.accessLog.audit);
  const root = Boolean(me && me.accessLog && me.accessLog.root);
  if (!audit) {
    say(P, t('accesslog.noRight'));
    return;
  }
  const show = setUpTabs(P, 'access-log', ['search', 'heavy', root && document.documentElement.dataset.siteMode !== 'demo' ? 'settings' : ''], {
    search: (box) => searchView(box),
    heavy: (box) => heavyView(box),
    settings: (box) => settingsView(box),
  });
  await show();
  window.addEventListener('hashchange', show);
});
