// Staff: the questions of an online form (item.fields). Each question has a Thai and/or English label, a type,
// "required", and for a list its choices (one per line, one part per language that is on). The server cleans the list again.
import { h, icon } from '../core/dom.js';
import { t, requiredLanguage, langLabel, lineFormat, textLine, readLines } from '../core/i18n.js';

const TYPES = ['text', 'textarea', 'number', 'date', 'select', 'checkbox'];
const MAX = 30;
let seq = 0;

const filledOnly = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v));
const parseOptions = (text, earlier = []) => readLines(text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 20), earlier.map((name) => ({ name })))
  .map((line) => filledOnly(line.text)).filter((o) => Object.keys(o).length);

export function fieldBuilder() {
  const list = h('ol', { class: 'fb__list' });
  const add = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('fb.add'));
  const el = h('div', { class: 'fb' }, list, add);
  let rows = [];

  function row(f = {}) {
    const n = ++seq;
    const id = (k) => `fb${n}-${k}`;
    const th = h('input', { class: 'field__input', id: id('th'), maxlength: 200, value: (f.label && f.label.th) || '' });
    const en = h('input', { class: 'field__input', id: id('en'), maxlength: 200, value: (f.label && f.label.en) || '' });
    const type = h('select', { class: 'field__input', id: id('type') },
      TYPES.map((x) => h('option', { value: x, selected: (f.type || 'text') === x }, t(`fb.type.${x}`))));
    const required = h('input', { type: 'checkbox', id: id('req'), checked: f.required === true });
    const options = h('textarea', { class: 'field__input field__input--area', id: id('opt'), rows: 3, placeholder: lineFormat() });
    options.value = (f.options || []).map((o) => textLine(o)).join('\n');
    const optWrap = h('div', { class: 'field fb__options' }, h('label', { class: 'field__label', for: id('opt') }, t('fb.options')), options);
    const up = h('button', { type: 'button', class: 'icon-btn icon-btn--light', 'aria-label': t('fb.up') }, icon('chevron-down', 'icon--flip'));
    const down = h('button', { type: 'button', class: 'icon-btn icon-btn--light', 'aria-label': t('fb.down') }, icon('chevron-down'));
    const remove = h('button', { type: 'button', class: 'icon-btn icon-btn--light', 'aria-label': t('fb.remove') }, icon('trash'));
    const li = h('li', { class: 'fb__row' },
      h('div', { class: 'fb__grid' },
        h('div', { class: 'field', 'data-lang': 'th' }, h('label', { class: 'field__label', for: id('th') }, langLabel(t('langpolish.question'), 'th', { need: 'required' })), th),
        h('div', { class: 'field', 'data-lang': 'en' }, h('label', { class: 'field__label', for: id('en') }, langLabel(t('langpolish.question'), 'en', { need: 'required' })), en),
        h('div', { class: 'field' }, h('label', { class: 'field__label', for: id('type') }, t('fb.type')), type),
        h('label', { class: 'check fb__req', for: id('req') }, required, h('span', {}, t('fb.required')))),
      optWrap,
      h('div', { class: 'fb__tools' }, up, down, remove));
    const r = { li, id: f.id || '', th, en, type, required, options, optWrap, before: f.options || [] };
    const showOptions = () => { optWrap.hidden = type.value !== 'select'; };
    type.addEventListener('change', showOptions);
    showOptions();
    up.addEventListener('click', () => move(r, -1));
    down.addEventListener('click', () => move(r, 1));
    remove.addEventListener('click', () => {
      rows = rows.filter((x) => x !== r);
      draw();
    });
    return r;
  }

  function move(r, step) {
    const i = rows.indexOf(r);
    const j = i + step;
    if (j < 0 || j >= rows.length) return;
    [rows[i], rows[j]] = [rows[j], rows[i]];
    draw();
    (step < 0 ? r.li.querySelector('[aria-label]') : r.li.querySelectorAll('[aria-label]')[1]).focus();
  }

  function draw() {
    list.replaceChildren(...rows.map((r) => r.li));
    add.hidden = rows.length >= MAX;
  }

  add.addEventListener('click', () => {
    const r = row();
    rows.push(r);
    draw();
    (requiredLanguage() === 'th' ? r.th : r.en).focus();
  });

  return {
    el,
    set(fields) {
      rows = (fields || []).map(row);
      draw();
    },
    /** The questions as the server takes them; empty rows (no label) are left out. */
    get() {
      return rows
        .map((r) => ({
          ...(r.id ? { id: r.id } : {}),
          type: r.type.value,
          label: { ...(r.th.value.trim() ? { th: r.th.value.trim() } : {}), ...(r.en.value.trim() ? { en: r.en.value.trim() } : {}) },
          required: r.required.checked,
          ...(r.type.value === 'select' ? { options: parseOptions(r.options.value, r.before) } : {}),
        }))
        .filter((f) => f.label.th || f.label.en);
    },
  };
}
