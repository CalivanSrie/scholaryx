import { h, icon } from '../core/dom.js';
import { t, hasText, pick, formatDate } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { pager as pagerBar } from '../components/pager.js';

export const enc = encodeURIComponent;
export const newKey = () => crypto.randomUUID().replace(/-/g, '');

export function acError(err) {
  const code = err && err.code;
  if (code && hasText(`activities.error.${code}`)) return t(`activities.error.${code}`);
  return errorText(err);
}

export const dayText = (date) => formatDate(`${date}T12:00:00`, { month: 'short' });
export const sessionText = (s) => `${dayText(s.date)} ${s.start}–${s.end}`;

export function sessionCounts(sessions, counts) {
  const byId = new Map((sessions || []).map((s) => [s.id, sessionText(s)]));
  return counts.map((c) => `${byId.get(c.sessionId) || '-'}: ${c.count}`).join(' · ');
}

export function categoryName(categories, key) {
  const c = (categories || []).find((x) => x.key === key);
  return c ? pick(c.name) || key : key;
}

export function statusBadge(status, label) {
  const marks = { signed_up: 'check', approved: 'check', confirmed: 'check', counted: 'check', open: 'check', attended: 'check', waitlisted: 'clock', pending: 'clock', draft: 'clock', closed: 'clock', rejected: 'alert', cancelled: 'alert', revoked: 'alert', withdrawn: 'alert' };
  return h('span', { class: `status-tag ac-status ac-status--${status}` }, icon(marks[status] || 'clock'), label || t(`activities.status.${status}`));
}

export function pager(prefix, offset, size, total, go) {
  return pagerBar({ offset, size, total, go, keys: { prev: 'activities.prev', next: 'activities.next', of: 'activities.pageOf' } });
}

export function field(label, input, hint = '') {
  const id = `ac-f-${Math.random().toString(36).slice(2, 10)}`;
  input.id = id;
  input.classList.add('field__input');
  return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), input, hint ? h('p', { class: 'ac-hint' }, hint) : null);
}

export function check(label, input) {
  return h('label', { class: 'ac-check' }, input, label);
}

export function btn(label, onClick, onError, kind = 'btn--outline') {
  const b = h('button', { type: 'button', class: `btn ${kind} btn--sm` }, label);
  b.addEventListener('click', async () => {
    b.setAttribute('aria-busy', 'true');
    try {
      await onClick();
    } catch (err) {
      onError(acError(err));
    } finally {
      b.removeAttribute('aria-busy');
    }
  });
  return b;
}

export function selectOf(items, value, { empty = '' } = {}) {
  return h('select', {}, empty ? h('option', { value: '' }, empty) : null, ...items.map((i) => h('option', { value: i.value, selected: i.value === value }, i.label)));
}

export const timeText = (minutes) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;

export function unitName(units, id) {
  const u = (units || []).find((x) => x.id === id);
  return u ? pick(u.name) || id : '-';
}

export function fieldNote(err) {
  const fields = err && err.data && err.data.fields ? Object.keys(err.data.fields).join(', ') : '';
  return fields ? `${acError(err)} (${fields})` : acError(err);
}
