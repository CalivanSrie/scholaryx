import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, getLang, enabledLanguages } from '../core/i18n.js';
import { skeletons, errorState } from '../components/states.js';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const offsetMinutes = () => -new Date().getTimezoneOffset();

const state = { month: '', months: [], rows: [], retentionDays: 0 };

function formatter(options) {
  const entry = enabledLanguages().find((l) => l.code === getLang()) || {};
  const era = entry.era || (getLang() === 'th' ? 'BE' : 'CE');
  const locale = entry.locale || (getLang() === 'th' ? 'th-TH' : 'en-GB');
  try {
    return new Intl.DateTimeFormat(`${locale}-u-ca-${era === 'BE' ? 'buddhist' : 'gregory'}`, options);
  } catch {
    return new Intl.DateTimeFormat(locale, options);
  }
}

function monthName(key) {
  const [y, m] = key.split('-').map(Number);
  return formatter({ month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 15)));
}

const shift = (key, by) => {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

function resultText(row) {
  if (row.ok) return t(`signins.ok.${row.method}`);
  const key = `signins.fail.${row.reason}`;
  const text = t(key);
  return text === key ? t('signins.fail.failed') : text;
}

start(async () => {
  await boot({ page: 'sign-ins', titleKey: 'signins.pageTitle' });
  const wanted = new URLSearchParams(location.search).get('month') || '';
  $('#si-prev').addEventListener('click', () => go(shift(state.month, -1)));
  $('#si-next').addEventListener('click', () => go(shift(state.month, 1)));
  await load(MONTH.test(wanted) ? wanted : '');
});

function go(month) {
  history.replaceState(null, '', `${location.pathname}?month=${month}`);
  return load(month);
}

async function load(month) {
  const body = $('#si-body');
  body.replaceChildren(h('ul', { class: 'staff-list' }, skeletons(3)));
  try {
    const data = await api(`/me/sign-ins?offset=${offsetMinutes()}${month ? `&month=${month}` : ''}`);
    Object.assign(state, { month: data.month || month, months: data.months, rows: data.signIns, retentionDays: data.retentionDays });
  } catch (err) {
    body.replaceChildren(h('ul', { class: 'staff-list' }, errorState(() => load(month), err)));
    return;
  }
  draw();
}

function draw() {
  const body = $('#si-body');
  const oldest = state.months[state.months.length - 1];
  const newest = state.months[0];
  $('#si-month').textContent = state.month ? monthName(state.month) : '';
  $('#si-prev').disabled = !state.month || !oldest || state.month <= oldest;
  $('#si-next').disabled = !state.month || !newest || state.month >= newest;
  $('#si-note').textContent = state.retentionDays ? t('signins.retention', { days: state.retentionDays }) : '';
  if (!state.month) {
    body.replaceChildren(h('p', { class: 'signins__empty' }, t('signins.none')));
    return;
  }
  if (!state.rows.length) {
    body.replaceChildren(h('p', { class: 'signins__empty' }, t('signins.empty')));
    return;
  }
  const dayOf = formatter({ day: 'numeric', month: 'short', year: 'numeric' });
  const timeOf = formatter({ hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const dayKey = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  let lastDay = '';
  const total = state.rows.length;
  const rows = state.rows.map((row, i) => {
    const at = new Date(row.at);
    const key = dayKey(at);
    const dayCell = key === lastDay ? '' : dayOf.format(at);
    lastDay = key;
    return h('tr', {},
      h('td', {}, String(total - i)),
      h('td', {}, dayCell),
      h('td', {}, timeOf.format(at)),
      h('td', { 'data-ok': String(row.ok) }, resultText(row)),
      h('td', {}, row.ip || ''),
      h('td', {}, row.device || ''));
  });
  body.replaceChildren(h('div', { class: 'signins__wrap', role: 'region', tabindex: '0', 'aria-label': t('signins.pageTitle') },
    h('table', { class: 'signins__table' },
      h('thead', {}, h('tr', {}, ...['no', 'date', 'time', 'result', 'from', 'device'].map((c) => h('th', { scope: 'col' }, t(`signins.col.${c}`))))),
      h('tbody', {}, ...rows))));
}
