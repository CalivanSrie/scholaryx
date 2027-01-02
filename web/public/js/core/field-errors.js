// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { h } from './dom.js';
import { t, hasText } from './i18n.js';
import { errorText } from './errors.js';

const SHOWN = 4;
const EMPTY = ['required', 'name_required', 'text_required'];
let seq = 0;

export function inSight(el) {
  if (!el || !el.isConnected || typeof el.getBoundingClientRect !== 'function') return true;
  const box = el.getBoundingClientRect();
  return box.height > 0 && box.top >= 0 && box.bottom <= innerHeight;
}

export function bringIntoSight(el) {
  if (!inSight(el) && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center' });
}

export const refused = (fields) => Object.assign(new Error('invalid_fields'), { code: 'invalid_fields', data: { fields } });

const GROUP = 'fieldset, [role="group"]';

function controlFor(key, inputs) {
  for (let at = key; at; at = at.includes('.') ? at.slice(0, at.lastIndexOf('.')) : '') if (inputs[at]) return { control: inputs[at], whole: at === key };
  return {};
}

function nameOf(control) {
  const label = (control.labels && control.labels[0]) || (control.matches('fieldset') ? control.querySelector('legend') : null);
  return (control.getAttribute('aria-label') || (label && label.textContent) || '').trim().replace(/[\s:*]+$/, '');
}

function reasonFor(code, control, whole) {
  const group = control.matches(GROUP);
  const blank = group ? whole : !String(control.value || '').trim();
  if (EMPTY.includes(code) || (code === 'invalid' && blank)) return t((group && whole) || control.matches('select, [type="file"], [type="checkbox"]') ? 'error.field.choose' : 'error.field.required');
  const { min, max } = control;
  if (code === 'before_start' && control.type === 'date') return t('error.field.before_start_day');
  if (code === 'over_capacity' && max) return t('error.field.max', { max });
  if (code === 'invalid' && control.type === 'number' && min && max) return t('error.field.range', { min, max });
  return hasText(`error.field.${code}`) ? t(`error.field.${code}`) : t('error.field.invalid');
}

function unmark(control) {
  const note = document.getElementById(control.dataset.refusal);
  if (note && note.matches('.field__error')) note.remove();
  const rest = (control.getAttribute('aria-describedby') || '').split(' ').filter((id) => id && id !== control.dataset.refusal).join(' ');
  if (rest) control.setAttribute('aria-describedby', rest);
  else control.removeAttribute('aria-describedby');
  control.removeAttribute('aria-invalid');
  delete control.dataset.refusal;
}

function noteBy(control, reason) {
  const note = h('p', { class: 'field__error', id: `refusal-${(seq += 1)}` }, reason);
  const room = control.matches(GROUP) ? control : control.closest('.field');
  if (room) room.append(note);
  else (control.closest('label') || control).after(note);
  return note.id;
}

function mark(control, reason, box) {
  if (control.dataset.refusal) unmark(control);
  if (box && !box.id) box.id = `refusal-${(seq += 1)}`;
  const id = box ? box.id : noteBy(control, reason);
  control.dataset.refusal = id;
  control.setAttribute('aria-invalid', 'true');
  control.setAttribute('aria-describedby', `${control.getAttribute('aria-describedby') || ''} ${id}`.trim());
  const mended = () => {
    control.removeEventListener('input', mended);
    control.removeEventListener('change', mended);
    if (control.dataset.refusal === id) unmark(control);
  };
  control.addEventListener('input', mended);
  control.addEventListener('change', mended);
}

export function clearRefusal(inputs, box = null) {
  for (const control of new Set(Object.values(inputs))) if (control && control.dataset.refusal) unmark(control);
  if (box) box.hidden = true;
}

export function showRefusal({ inputs = {}, err, box = null, text = errorText }) {
  clearRefusal(inputs);
  const fields = err && err.at ? { [err.at]: '' } : (err && err.code === 'invalid_fields' && err.data && err.data.fields) || {};
  const found = new Map();
  for (const [key, code] of Object.entries(fields)) {
    const { control, whole } = controlFor(key, inputs);
    if (control && !found.has(control)) found.set(control, err.at ? text(err) : reasonFor(String(code), control, whole));
  }
  const wrong = [...found].sort(([a], [b]) => (a.compareDocumentPosition(b) & 4 ? -1 : 1));
  const named = wrong.filter(([control]) => nameOf(control)).map(([control, reason]) => `${nameOf(control)} (${reason})`);
  const words = err && err.at ? text(err)
    : named.length ? t('error.fields', { list: `${named.slice(0, SHOWN).join(' · ')}${named.length > SHOWN ? ' …' : ''}` })
      : text(err);
  for (const [control, reason] of wrong) mark(control, reason, err.at ? box : null);
  if (box) {
    box.textContent = words;
    box.hidden = !words;
  }
  if (wrong.length) {
    const first = wrong[0][0];
    const target = first.matches(GROUP) ? first.querySelector('input:not([disabled]), select, textarea') || first : first;
    target.focus({ preventScroll: true });
    bringIntoSight(target);
  } else if (box && words) bringIntoSight(box);
  return words;
}
