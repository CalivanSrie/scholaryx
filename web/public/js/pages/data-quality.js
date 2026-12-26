import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDate, formatDateTime } from '../core/format.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { tell } from '../core/page-message.js';
import { pager as pagerBar } from '../components/pager.js';
import { unitLabeller } from './unit-label.js';

const PAGE = 50;
const enc = encodeURIComponent;
const SEVERITIES = ['high', 'medium', 'low'];
const SEVERITY_ICON = { high: 'alert', medium: 'info', low: 'minus' };
const REASONS = ['intended', 'external', 'later'];
const state = { unitId: '', checks: [], scanned: false, open: null, offset: 0, ignored: false };

const say = (text) => tell($('#dq-message'), text);

const labelOf = (v) => (v && typeof v === 'object' ? pick(v) : String(v || ''));
const detailText = (codes, names) => codes.map((c) => (names[c] ? pick(names[c]) : /^[a-z_]{2,40}$/.test(c) ? t(`quality.detail.${c}`) : c)).join(', ');

function severityTag(severity) {
  return h('span', { class: `dq-severity dq-severity--${severity}` }, icon(SEVERITY_ICON[severity]), t(`quality.severity.${severity}`));
}

function setUrl() {
  const url = new URL(location.href);
  url.searchParams.set('unitId', state.unitId);
  if (state.open) url.searchParams.set('check', state.open.key);
  else url.searchParams.delete('check');
  history.replaceState(null, '', url);
}

function fillUnits(units) {
  const select = $('#dq-unit');
  const label = unitLabeller(units);
  select.replaceChildren(...units.map((u) => h('option', { value: u.id, selected: u.id === state.unitId }, label(u))));
}

function checkRow(c) {
  const show = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('quality.showList'));
  show.addEventListener('click', () => openCheck(c.key).catch((err) => say(errorText(err))));
  const fix = h('a', { class: 'btn btn--soft btn--sm', href: c.fix.href, 'aria-label': t('quality.fixAt', { page: pick(c.fix.label) }) }, t('quality.fix'));
  return h('li', { class: 'dq-check-row' },
    h('div', { class: 'dq-check-row__main' },
      h('span', { class: 'dq-check-row__name' }, pick(c.name)),
      state.scanned ? h('span', { class: 'dq-hint' }, c.live ? t('quality.liveCount') : t('quality.fromScan')) : null),
    h('span', { class: `dq-count${c.count ? '' : ' dq-count--none'}` }, c.count ? t('quality.count', { n: c.count }) : t('quality.none')),
    c.count ? h('div', { class: 'dq-actions' }, show, fix) : null);
}

const problemsFirst = (list) => [...list].sort((a, b) => Number(b.count > 0) - Number(a.count > 0));

function renderGroups() {
  const box = $('#dq-groups');
  const groups = problemsFirst(SEVERITIES.map((s) => {
    const list = problemsFirst(state.checks.filter((c) => c.severity === s));
    return { s, list, count: list.reduce((n, c) => n + c.count, 0) };
  }).filter((g) => g.list.length));
  box.replaceChildren(...groups.map(({ s, list }) => h('section', { class: 'dq-panel', 'aria-labelledby': `dq-group-${s}` },
    h('h2', { class: 'dq-title dq-group-title', id: `dq-group-${s}` }, severityTag(s)),
    h('ul', { class: 'dq-list' }, ...list.map(checkRow)))));
  if (!groups.length) box.append(h('p', { class: 'dq-panel dq-hint' }, t('quality.noChecks')));
}

async function load() {
  const data = await api(`/quality${state.unitId ? `?unitId=${enc(state.unitId)}` : ''}`);
  state.unitId = data.unitId;
  state.checks = data.checks;
  state.scanned = Boolean(data.scannedAt);
  fillUnits(data.units);
  $('#dq-scanned').textContent = data.scannedAt ? t('quality.scannedAt', { when: formatDateTime(data.scannedAt) }) : t('quality.notScanned');
  renderGroups();
  setUrl();
}

function ignoreForm(item, done) {
  const reason = h('select', { class: 'field__input' }, ...REASONS.map((r) => h('option', { value: r }, t(`quality.reason.${r}`))));
  const until = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  const max = new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10);
  const date = h('input', { class: 'field__input', type: 'date', value: until, max, required: true });
  const send = h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, t('quality.ignoreSave'));
  const form = h('form', { class: 'dq-ignore' },
    h('div', { class: 'field' }, h('label', { class: 'field__label' }, t('quality.reasonLabel'), reason)),
    h('div', { class: 'field' }, h('label', { class: 'field__label' }, t('quality.untilLabel'), date)),
    h('div', { class: 'dq-actions' }, send));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    send.setAttribute('aria-busy', 'true');
    try {
      await api(`/quality/${enc(state.open.key)}/ignore`, { method: 'POST', body: { ref: item.ref, reason: reason.value, until: date.value } });
      toast(t('quality.ignored'));
      done();
    } catch (err) {
      say(errorText(err));
    } finally {
      send.removeAttribute('aria-busy');
    }
  });
  return form;
}

function itemRow(item, names) {
  const li = h('li', { class: 'dq-item' },
    h('span', { class: 'dq-item__label' }, labelOf(item.label) || item.ref),
    item.detail.length ? h('span', { class: 'dq-hint' }, detailText(item.detail, names)) : null);
  const actions = h('div', { class: 'dq-actions' });
  if (item.ignore) {
    li.append(h('span', { class: 'dq-hint' }, t('quality.ignoredUntil', { reason: t(`quality.reason.${item.ignore.reason}`), date: formatDate(item.ignore.until) })));
    const undo = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('quality.unignore'));
    undo.addEventListener('click', async () => {
      undo.setAttribute('aria-busy', 'true');
      try {
        await api(`/quality/ignores/${enc(item.ignore.id)}/remove`, { method: 'POST', body: { version: item.ignore.version } });
        toast(t('quality.unignored'));
        await listItems();
      } catch (err) {
        say(errorText(err));
        undo.removeAttribute('aria-busy');
      }
    });
    actions.append(undo);
  } else {
    const ignore = h('button', { type: 'button', class: 'btn btn--outline btn--sm', 'aria-expanded': 'false' }, t('quality.ignore'));
    ignore.addEventListener('click', () => {
      const open = li.querySelector('.dq-ignore');
      if (open) {
        open.remove();
        ignore.setAttribute('aria-expanded', 'false');
        return;
      }
      ignore.setAttribute('aria-expanded', 'true');
      li.append(ignoreForm(item, () => listItems().catch((err) => say(errorText(err)))));
    });
    actions.append(ignore);
  }
  li.append(actions);
  return li;
}

function pager(total) {
  $('#dq-pager').replaceChildren(pagerBar({ offset: state.offset, size: PAGE, total, keys: { prev: 'quality.prev', next: 'quality.next', of: 'quality.pageOf' },
    go: (to) => { state.offset = to; return listItems().catch((err) => say(errorText(err))); } }));
}

async function listItems() {
  const c = state.open;
  const data = await api(`/quality/${enc(c.key)}?unitId=${enc(state.unitId)}&limit=${PAGE}&offset=${state.offset}${state.ignored ? '&ignored=1' : ''}`);
  $('#dq-detail-meta').textContent = t(state.ignored ? 'quality.ignoredTotal' : 'quality.liveTotal', { n: data.total });
  const box = $('#dq-items');
  box.replaceChildren(...data.items.map((item) => itemRow(item, data.names || {})));
  if (!data.items.length) box.append(h('li', { class: 'dq-hint' }, t(state.ignored ? 'quality.noIgnored' : 'quality.noItems')));
  pager(data.total);
}

async function openCheck(key) {
  const c = state.checks.find((x) => x.key === key);
  if (!c) return;
  say('');
  state.open = c;
  state.offset = 0;
  state.ignored = false;
  $('#dq-show-ignored').checked = false;
  $('#dq-detail-title').replaceChildren(severityTag(c.severity), ' ', pick(c.name));
  $('#dq-detail').hidden = false;
  await listItems();
  setUrl();
  $('#dq-detail-title').focus();
}

function close() {
  state.open = null;
  $('#dq-detail').hidden = true;
  setUrl();
}

async function scan() {
  const button = $('#dq-scan');
  button.setAttribute('aria-busy', 'true');
  try {
    const out = await api('/quality/scan', { method: 'POST', body: {} });
    toast(out.queued ? t('quality.scanQueued') : t('quality.scanRunning'));
  } catch (err) {
    say(errorText(err));
  } finally {
    button.removeAttribute('aria-busy');
  }
}

start(async () => {
  await boot({ page: 'data-quality', titleKey: 'quality.pageTitle' });
  const params = new URLSearchParams(location.search);
  state.unitId = params.get('unitId') || '';
  $('#dq-unit').addEventListener('change', (event) => {
    state.unitId = event.target.value;
    close();
    load().catch((err) => say(errorText(err)));
  });
  $('#dq-scan').addEventListener('click', () => scan());
  $('#dq-back').addEventListener('click', close);
  $('#dq-show-ignored').addEventListener('change', (event) => {
    state.ignored = event.target.checked;
    state.offset = 0;
    listItems().catch((err) => say(errorText(err)));
  });
  try {
    await load();
  } catch (err) {
    if (!state.unitId) throw err;
    state.unitId = '';
    await load();
  }
  const asked = params.get('check');
  if (asked) await openCheck(asked).catch((err) => say(errorText(err)));
});
