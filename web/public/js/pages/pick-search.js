// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { h, debounce } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { errorText } from '../core/errors.js';

const MIN = 2;

export function pickSearch({ id, label, search, text, onPick }) {
  const input = h('input', { type: 'search', class: 'field__input', id, autocomplete: 'off', maxlength: '40' });
  const results = h('ul', { class: 'pick-list', 'aria-live': 'polite' });
  let seq = 0;
  const choose = (item) => {
    seq += 1;
    input.value = '';
    results.replaceChildren();
    onPick(item);
  };
  const run = debounce(async () => {
    const q = input.value.trim();
    seq += 1;
    const mine = seq;
    if (q.length < MIN) {
      results.replaceChildren();
      return;
    }
    let items;
    try {
      items = await search(q);
    } catch (err) {
      if (mine === seq) results.replaceChildren(h('li', { class: 'form-error', role: 'alert' }, errorText(err)));
      return;
    }
    if (mine !== seq) return;
    results.replaceChildren(...(items.length ? items.map((item) => {
      const b = h('button', { type: 'button', class: 'btn btn--outline btn--sm pick-list__item' }, text(item));
      b.addEventListener('click', () => choose(item));
      return h('li', {}, b);
    }) : [h('li', { class: 'field__hint' }, t('pick.none'))]));
  }, 300);
  input.addEventListener('input', run);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') event.preventDefault();
  });
  return h('div', { class: 'field pick' }, h('label', { class: 'field__label', for: id }, label), input, results);
}

export const sectionChoice = (s) => [`${s.courseCode} ${pick(s.name)}`, t('pick.section', { no: s.section }), (s.teachers || []).join(', ')].filter(Boolean).join(' · ');
