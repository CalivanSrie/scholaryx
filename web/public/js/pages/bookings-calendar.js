import { h, icon } from '../core/dom.js';
import { t, hasText, pick, formatDate, getLang } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { pager as pagerBar } from '../components/pager.js';

export const enc = encodeURIComponent;

export function pager(offset, size, total, go) {
  return pagerBar({ offset, size, total, go, keys: { prev: 'bookings.prev', next: 'bookings.next', of: 'bookings.pageOf' } });
}
const STEP = 15;
const DAY = 864e5;

export const minutes = (v) => (/^\d{2}:\d{2}$/.test(v || '') ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3)) : NaN);
export const clock = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const weekday = (date) => {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
};
export const dayText = (date, { weekday: named, ...opts } = {}) => {
  const text = formatDate(`${date}T12:00:00`, { month: 'short', ...opts });
  return named ? `${new Intl.DateTimeFormat(getLang(), { weekday: named, timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`))} ${text}` : text;
};

export function bkError(err) {
  const code = err && err.code;
  if (code && hasText(`bookings.error.${code}`)) {
    const base = t(`bookings.error.${code}`);
    if ((code === 'class_clash' || code === 'exam_clash') && err.data && err.data.detail) {
      try {
        const d = JSON.parse(err.data.detail);
        return `${base} ${t('bookings.clashWith', { course: d.courseCode || '', section: d.section || '', start: d.start || '', end: d.end || '' })}`;
      } catch {
        return base;
      }
    }
    return base;
  }
  return errorText(err);
}

export function whenText(b) {
  if (b.kind === 'room') return `${dayText(b.date, { weekday: 'short' })} ${b.start}–${b.end}`;
  return b.fromDate === b.toDate ? dayText(b.fromDate, { weekday: 'short' }) : `${dayText(b.fromDate)} – ${dayText(b.toDate)}`;
}

export function statusBadge(b) {
  const key = b.overdue ? 'overdue' : b.status;
  return h('span', { class: `status-tag bk-status bk-status--${key}` }, icon(key === 'approved' || key === 'returned' ? 'check-square' : key === 'pending' ? 'clock' : 'alert'), t(`bookings.status.${key}`));
}

export function resourceName(r) {
  return r ? `${r.code} · ${pick(r.name) || r.code}` : '-';
}

function cellState(key, date, time, data) {
  const inSpan = (s) => s.from <= key && key < s.to;
  const busy = data.busy.find(inSpan);
  if (busy) return busy.status === 'pending' ? 'pending' : 'held';
  if (time) {
    const m = minutes(time);
    if (data.exams.some((x) => x.date === date && minutes(x.start) <= m && m < minutes(x.end))) return 'exam';
    if (data.classes.some((x) => x.date === date && minutes(x.start) <= m && m < minutes(x.end))) return 'class';
  }
  return '';
}

export function weekGrid({ data, from, picked, onPick }) {
  const r = data.resource;
  const rules = r.rules || {};
  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const open = (d) => (rules.days || []).includes(weekday(d)) && d >= data.today;
  const isPicked = (date, time) => Boolean(picked) && (r.kind === 'room'
    ? picked.date === date && minutes(picked.start) <= minutes(time) && minutes(time) < minutes(picked.end)
    : picked.fromDate <= date && date <= picked.toDate);
  const cell = (date, time, row, col) => {
    const key = time ? `${date}T${time}` : date;
    const state = cellState(key, date, time, data);
    const label = `${dayText(date, { weekday: 'long' })}${time ? ` ${time}` : ''}`;
    if (state) return h('td', { class: `bk-cell bk-cell--${state}` }, h('span', { class: 'bk-cell__text' }, t(`bookings.cell.${state}`)));
    if (!open(date)) return h('td', { class: 'bk-cell bk-cell--closed' }, h('span', { class: 'bk-cell__text', 'aria-label': `${label} ${t('bookings.cell.closed')}` }, '–'));
    const chosen = isPicked(date, time);
    const b = h('button', {
      type: 'button', class: `bk-cell__button${chosen ? ' bk-cell__button--picked' : ''}`, 'aria-pressed': String(chosen), 'aria-label': `${label} ${t(chosen ? 'bookings.cell.picked' : 'bookings.cell.free')}`,
      dataset: { r: String(row), c: String(col) }, tabindex: '-1',
    }, chosen ? t('bookings.cell.picked') : '');
    b.addEventListener('click', () => onPick(date, time));
    return h('td', { class: 'bk-cell' }, b);
  };
  const head = h('thead', {}, h('tr', {}, h('th', { scope: 'col', class: 'bk-grid__corner' }, r.kind === 'room' ? t('bookings.time') : ''),
    ...days.map((d) => h('th', { scope: 'col' }, dayText(d, { weekday: 'short', year: false })))));
  const rows = [];
  if (r.kind === 'room') {
    for (let m = minutes(rules.opensAt || '08:00'), i = 0; m < minutes(rules.closesAt || '18:00'); m += STEP, i += 1) {
      const time = clock(m);
      rows.push(h('tr', {}, h('th', { scope: 'row', class: 'bk-grid__time' }, m % 60 === 0 ? time : h('span', { class: 'bk-grid__minor' }, time)), ...days.map((d, j) => cell(d, time, i, j))));
    }
  } else {
    rows.push(h('tr', {}, h('th', { scope: 'row', class: 'bk-grid__time' }, t('bookings.day')), ...days.map((d, j) => cell(d, '', 0, j))));
  }
  const table = h('table', { class: 'bk-grid' }, h('caption', { class: 'bk-sr' }, t(r.kind === 'room' ? 'bookings.gridHelpRoom' : 'bookings.gridHelpDays')), head, h('tbody', {}, ...rows));
  const buttons = () => [...table.querySelectorAll('.bk-cell__button')];
  const first = buttons().find((b) => b.getAttribute('aria-pressed') === 'true') || buttons()[0];
  if (first) first.tabIndex = 0;
  table.addEventListener('keydown', (event) => {
    const at = event.target.closest && event.target.closest('.bk-cell__button');
    if (!at) return;
    const move = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[event.key];
    if (!move) return;
    event.preventDefault();
    const row = Number(at.dataset.r);
    const col = Number(at.dataset.c);
    const list = buttons();
    let best = null;
    for (const b of list) {
      const dr = Number(b.dataset.r) - row;
      const dc = Number(b.dataset.c) - col;
      if ((move[0] && Math.sign(dr) !== move[0]) || (move[1] && Math.sign(dc) !== move[1])) continue;
      const cost = move[0] ? Math.abs(dr) * 100 + Math.abs(dc) : Math.abs(dc) * 100 + Math.abs(dr);
      if (!best || cost < best.cost) best = { b, cost };
    }
    if (best) {
      list.forEach((b) => { b.tabIndex = -1; });
      best.b.tabIndex = 0;
      best.b.focus();
    }
  });
  const legend = h('ul', { class: 'bk-legend' }, ...['free', 'picked', 'held', 'pending', 'class', 'exam', 'closed'].map((k) => h('li', {},
    h('span', { class: `bk-swatch bk-cell--${k}`, 'aria-hidden': 'true' }), t(`bookings.legend.${k}`))));
  return h('div', { class: 'bk-calendar' }, legend, h('div', { class: 'bk-scroll', tabindex: '0', role: 'region', 'aria-label': t('bookings.gridLabel') }, table));
}
