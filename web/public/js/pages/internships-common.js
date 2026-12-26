import { h } from '../core/dom.js';
import { t, hasText, pick, formatDate } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { tell } from '../core/page-message.js';
import { pager as pagerBar } from '../components/pager.js';

export const enc = encodeURIComponent;
export const PAGE = 20;

export function inError(err) {
  const code = err && err.code;
  if (code && hasText(`internships.error.${code}`)) return t(`internships.error.${code}`);
  return errorText(err);
}

export const say = (id, text, how) => tell(document.getElementById(id), text, how);

export const companyInputs = (f) => ({
  'company.name.en': f.nameEn, 'company.name.th': f.nameTh, 'company.registrationNo': f.registrationNo, 'company.country': f.country, 'company.address.region': f.region, 'company.address.city': f.city,
  'company.address.postalCode': f.postalCode, 'company.address.line1': f.line1, 'company.address.line2': f.line2, 'company.website': f.website,
  'company.contact.name': f.contactName, 'company.contact.email': f.contactEmail, 'company.contact.phone': f.contactPhone,
});

export function field(label, input, hint = '') {
  const id = `in-f-${Math.random().toString(36).slice(2, 10)}`;
  input.id = id;
  if (input.type !== 'checkbox') input.classList.add('field__input');
  return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), input, hint ? h('p', { class: 'in-hint' }, hint) : null);
}

export function btn(label, onClick, kind = 'btn--outline', onError = null) {
  const b = h('button', { type: 'button', class: `btn ${kind} btn--sm` }, label);
  b.addEventListener('click', async () => {
    b.setAttribute('aria-busy', 'true');
    try {
      await onClick();
    } catch (err) {
      if (onError) onError(inError(err));
    } finally {
      b.removeAttribute('aria-busy');
    }
  });
  return b;
}

export function pager(offset, total, go, size = PAGE) {
  return pagerBar({ offset, size, total, go, keys: { prev: 'internships.prev', next: 'internships.next', of: 'internships.pageOf' } });
}

export const day = (date) => (date ? formatDate(`${date}T12:00:00`, { month: 'short' }) : '-');
export const span = (a, b) => `${day(a)} – ${day(b)}`;
export const when = (iso) => (iso ? formatDate(iso, { month: 'short', withTime: true }) : '-');

export function badge(status) {
  return h('span', { class: `in-status in-status--${status}` }, t(`internships.status.${status}`));
}

export function resultBadge(result) {
  return result ? h('span', { class: `in-status in-status--${result}` }, t(`internships.result.${result}`)) : '-';
}

export function facts(rows) {
  return h('dl', { class: 'in-facts' }, ...rows.filter(Boolean).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v === null || v === undefined || v === '' ? '-' : v)]));
}

export const nameOf = (c) => (c ? pick(c.name) : '-');

export function placeText(c) {
  if (!c) return '-';
  const city = c.city || (c.address && c.address.city) || '';
  return [city, c.country].filter(Boolean).join(', ');
}

export function safeLink(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return null;
    return h('a', { href: u.href, target: '_blank', rel: 'noopener noreferrer' }, u.hostname);
  } catch {
    return null;
  }
}

export function scoreForm(criteria, given = {}) {
  const groups = criteria.map((c) => {
    const name = `in-score-${c.key}-${Math.random().toString(36).slice(2, 7)}`;
    const options = Array.from({ length: c.max + 1 }, (_, n) => {
      const input = h('input', { type: 'radio', name, value: String(n), checked: given[c.key] === n, required: true });
      return h('label', { class: 'in-radio' }, input, h('span', {}, String(n)));
    });
    return { key: c.key, name, node: h('fieldset', { class: 'in-score' }, h('legend', {}, `${pick(c.name)} (0–${c.max})`), h('div', { class: 'in-radios' }, ...options)) };
  });
  const read = () => {
    const out = {};
    for (const g of groups) {
      const hit = document.querySelector(`input[name="${g.name}"]:checked`);
      if (!hit) return null;
      out[g.key] = Number(hit.value);
    }
    return out;
  };
  return { node: h('div', { class: 'in-scores' }, ...groups.map((g) => g.node)), read };
}

export function evaluationBlock(e, title) {
  if (!e) return null;
  return h('div', { class: 'in-card' }, h('h4', { class: 'in-subtitle' }, title),
    h('p', { class: 'in-hint' }, t('internships.scoreTotal', { total: e.total, max: e.max })),
    e.name ? h('p', { class: 'in-hint' }, t('internships.evaluatedBy', { name: e.name })) : null,
    e.comment ? h('p', { class: 'in-text' }, e.comment) : null);
}

export function counter(input, max) {
  const out = h('span', { class: 'in-hint', 'aria-live': 'polite' }, `${Array.from(input.value).length}/${max}`);
  input.addEventListener('input', () => { out.textContent = `${Array.from(input.value).length}/${max}`; });
  return out;
}
