import { h } from '../core/dom.js';
import { errorText } from '../core/errors.js';

let seq = 0;
const nextId = (prefix) => `${prefix}-${(seq += 1)}`;

export function table(head, rows, { caption = '' } = {}) {
  return h('div', { class: 'table-scroll rg-wrap', tabindex: '0' },
    h('table', { class: 'data-table rg-table' },
      caption ? h('caption', { class: 'rg-caption' }, caption) : null,
      h('thead', {}, h('tr', {}, ...head.map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((c) => h('td', {}, c ?? '')))))));
}

export function field(label, control, hint = '') {
  const id = control.id || nextId('rg');
  control.id = id;
  if (!control.classList.contains('field__input')) control.classList.add('field__input');
  return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), control, hint ? h('p', { class: 'field__hint' }, hint) : null);
}

export function input(props = {}) {
  return h('input', { class: 'field__input', type: 'text', ...props });
}

export function select(options, value = '', props = {}) {
  const el = h('select', { class: 'field__input', ...props }, ...options.map((o) => h('option', { value: o.value }, o.label)));
  if (options.some((o) => String(o.value) === String(value))) el.value = value;
  return el;
}

export function textarea(props = {}) {
  return h('textarea', { class: 'field__input', rows: '4', ...props });
}

export function notice(text, kind = 'info') {
  return h('p', { class: `rg-notice rg-notice--${kind}`, role: kind === 'bad' ? 'alert' : 'status' }, text);
}

export function card(title, ...children) {
  return h('section', { class: 'rg-card' }, title ? h('h2', { class: 'rg-card__title' }, title) : null, ...children);
}

export function chip(text, kind = '') {
  return h('span', { class: `status-tag rg-chip${kind ? ` rg-chip--${kind}` : ''}` }, text);
}

export function button(label, onClick, kind = 'outline') {
  const b = h('button', { type: 'button', class: `btn btn--${kind} btn--sm` }, label);
  b.addEventListener('click', async () => {
    if (b.getAttribute('aria-busy') === 'true') return;
    b.setAttribute('aria-busy', 'true');
    try {
      await onClick();
    } finally {
      b.removeAttribute('aria-busy');
    }
  });
  return b;
}

export function errorLine(err) {
  return notice(errorText(err), 'bad');
}

export function tabs(list, current, onPick) {
  return h('div', { class: 'chips rg-tabs', role: 'group' }, ...list.map((x) => {
    const b = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(x.id === current) }, x.label);
    b.addEventListener('click', () => onPick(x.id));
    return b;
  }));
}

export const caseHref = (caseId) => `/inbox?open=${encodeURIComponent(caseId)}`;
