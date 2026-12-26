import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t, langLabel } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { skeletons, errorState } from '../components/states.js';
import { withProof } from '../components/proof-dialog.js';
import { gradeError, busy, field } from './grade-staff-common.js';
import { cardTable } from '../components/table-cards.js';

const SPECIAL = ['S', 'U', 'I', 'W', 'AU'];
const LETTER = /^[A-Z][A-Z+-]{0,3}$/;
const POINTS = /^\d{1,2}(\.\d{1,2})?$/;
const MIN = /^\d{1,3}(\.\d{1,2})?$/;
const WHOLE = /^\d{1,3}$/;
const MAX_ROWS = 20;

function scaleRow(entry, onChange, remove) {
  const special = SPECIAL.includes(entry.letter);
  const make = (cls, value, extra = {}) => {
    const el = h('input', { class: `gs-input ${cls}`, type: 'text', autocomplete: 'off', value: value == null ? '' : String(value), ...extra });
    el.addEventListener('input', onChange);
    return el;
  };
  const letter = make('gs-input--letter', entry.letter, { maxlength: 4, 'aria-label': t('gradestaff.settings.letter'), readonly: special ? true : null });
  const en = make('gs-input--reason', entry.name && entry.name.en, { maxlength: 60, 'aria-label': langLabel(t('gradestaff.setup.name'), 'en', { need: 'required' }) });
  const th = make('gs-input--reason', entry.name && entry.name.th, { maxlength: 60, 'aria-label': langLabel(t('gradestaff.setup.name'), 'th', { need: 'optional' }) });
  const points = make('gs-input--num', entry.points, { inputmode: 'decimal', maxlength: 5, 'aria-label': t('gradestaff.settings.points'), disabled: special ? true : null });
  const min = make('gs-input--num', entry.min, { inputmode: 'decimal', maxlength: 6, 'aria-label': t('gradestaff.settings.min'), disabled: special ? true : null });
  const flag = (key) => {
    const box = h('input', { type: 'checkbox', checked: Boolean(entry[key]), disabled: special ? true : null, 'aria-label': t(`gradestaff.settings.${key}`) });
    box.addEventListener('change', onChange);
    return box;
  };
  const gpa = flag('gpa');
  const earn = flag('earn');
  const register = flag('register');
  const graded = () => {
    points.disabled = special || !gpa.checked;
    min.disabled = special || !gpa.checked;
  };
  gpa.addEventListener('change', () => {
    graded();
    onChange();
  });
  graded();
  const drop = special ? null : h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm', 'aria-label': t('gradestaff.settings.removeRow') }, icon('trash'));
  if (drop) drop.addEventListener('click', remove);
  return {
    special,
    original: entry,
    el: h('tr', {},
      h('td', {}, letter), h('td', { 'data-lang': 'en' }, en), h('td', { 'data-lang': 'th' }, th), h('td', {}, points), h('td', {}, min),
      h('td', { class: 'go-flag' }, gpa), h('td', { class: 'go-flag' }, earn), h('td', { class: 'go-flag' }, register), h('td', {}, drop)),
    raw: () => ({ letter: letter.value.trim(), en: en.value.trim(), th: th.value.trim(), points: points.value.trim(), min: min.value.trim(), gpa: gpa.checked, earn: earn.checked, register: register.checked }),
    build() {
      const r = this.raw();
      if (special) return { ...entry, name: { en: r.en, th: r.th } };
      return { letter: r.letter, name: { en: r.en, th: r.th }, points: r.gpa ? Number(r.points) : null, min: r.gpa ? Number(r.min) : null, gpa: r.gpa, earn: r.earn, register: r.register };
    },
  };
}

export function setUpSettings(root) {
  const body = h('tbody', {});
  const rows = [];
  const errors = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const save = h('button', { type: 'submit', class: 'btn btn--primary' }, t('gradestaff.settings.save'));
  const version = h('p', { class: 'job__who' });
  const select = (id, options, value) => h('select', { class: 'field__input', id }, options.map((o) => h('option', { value: String(o), selected: String(value) === String(o) }, t(`gradestaff.settings.${id}.${o}`))));
  const decimals = select('decimals', [2, 3], 2);
  const repeat = select('repeat', ['latest', 'best', 'all'], 'latest');
  const deadline = select('deadline', ['next_term_end', 'days'], 'next_term_end');
  const num = (id, value, max) => h('input', { class: 'field__input', id, type: 'text', inputmode: 'numeric', maxlength: String(max).length + 1, value: String(value), autocomplete: 'off' });
  const appeal = num('appealDays', 14, 60);
  const remind = num('remindDaysBefore', 3, 14);
  const days = num('incompleteDays', 120, 365);
  const toF = h('input', { type: 'checkbox', id: 'toF', checked: true });
  let current = null;
  const form = h('form', { method: 'post', class: 'go-settings', novalidate: true });
  const addRow = h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, icon('check-square'), h('span', {}, t('gradestaff.settings.addRow')));

  function problems() {
    const out = [];
    const list = rows.map((r) => r.raw());
    const letters = list.map((r) => r.letter);
    if (new Set(letters).size !== letters.length) out.push(t('gradestaff.settings.err.duplicate'));
    if (list.some((r, i) => !rows[i].special && (!LETTER.test(r.letter) || !r.en))) out.push(t('gradestaff.settings.err.letter'));
    const regular = list.filter((r, i) => !rows[i].special);
    const graded = regular.filter((r) => r.gpa);
    if (graded.some((r) => !POINTS.test(r.points) || Number(r.points) > 10)) out.push(t('gradestaff.settings.err.points'));
    if (!graded.length || graded.some((r) => !MIN.test(r.min) || Number(r.min) > 100)) out.push(t('gradestaff.settings.err.min'));
    else {
      const byPoints = [...graded].sort((a, b) => Number(b.points) - Number(a.points));
      if (byPoints.some((r, i) => i > 0 && Number(r.min) >= Number(byPoints[i - 1].min)) || Number(byPoints[byPoints.length - 1].min) !== 0) out.push(t('gradestaff.settings.err.order'));
      if (!graded.some((r) => !r.earn && Number(r.points) === 0)) out.push(t('gradestaff.settings.err.fail'));
    }
    if (!WHOLE.test(appeal.value.trim()) || Number(appeal.value) > 60) out.push(t('gradestaff.settings.err.appeal'));
    if (!WHOLE.test(remind.value.trim()) || Number(remind.value) > 14) out.push(t('gradestaff.settings.err.remind'));
    if (deadline.value === 'days' && (!WHOLE.test(days.value.trim()) || Number(days.value) < 7 || Number(days.value) > 365)) out.push(t('gradestaff.settings.err.days'));
    return out;
  }

  function update() {
    const list = problems();
    errors.textContent = list.join(' ');
    errors.hidden = !list.length;
    save.disabled = Boolean(list.length);
    days.disabled = deadline.value !== 'days';
    addRow.disabled = rows.length >= MAX_ROWS;
  }

  function add(entry) {
    const row = scaleRow(entry, update, () => {
      rows.splice(rows.indexOf(row), 1);
      row.el.remove();
      update();
    });
    rows.push(row);
    body.append(row.el);
  }

  function fill(settings) {
    current = settings;
    rows.length = 0;
    body.replaceChildren();
    settings.scale.forEach(add);
    decimals.value = String(settings.decimals);
    repeat.value = settings.repeat;
    appeal.value = String(settings.appealDays);
    remind.value = String(settings.remindDaysBefore);
    toF.checked = Boolean(settings.incomplete && settings.incomplete.toF);
    deadline.value = settings.incomplete ? settings.incomplete.deadline : 'next_term_end';
    days.value = String(settings.incomplete ? settings.incomplete.days : 120);
    version.textContent = t('gradestaff.settings.version', { version: settings.scaleVersion });
    update();
  }

  addRow.addEventListener('click', () => {
    if (rows.length >= MAX_ROWS) return;
    add({ letter: '', name: { en: '', th: '' }, points: '', min: '', gpa: true, earn: true, register: true });
    update();
  });
  for (const el of [decimals, repeat, deadline, appeal, remind, days, toF]) el.addEventListener('input', update);

  form.append(
    h('p', { class: 'sheet__intro' }, t('gradestaff.settings.intro')),
    version,
    h('section', { 'aria-labelledby': 'go-scale-title' },
      h('h3', { class: 'case-decide__title', id: 'go-scale-title' }, t('gradestaff.settings.scale')),
      h('p', { class: 'field__hint' }, t('gradestaff.settings.scaleHint')),
      h('div', { class: 'table-scroll gs-scroll' }, cardTable(h('table', { class: 'data-table data-table--compact gs-table' },
        h('thead', {}, h('tr', {},
          h('th', { scope: 'col' }, t('gradestaff.settings.letter')),
          h('th', { scope: 'col', 'data-lang': 'en' }, langLabel(t('gradestaff.setup.name'), 'en', { need: 'required' })),
          h('th', { scope: 'col', 'data-lang': 'th' }, langLabel(t('gradestaff.setup.name'), 'th', { need: 'optional' })),
          h('th', { scope: 'col' }, t('gradestaff.settings.points')),
          h('th', { scope: 'col' }, t('gradestaff.settings.min')),
          h('th', { scope: 'col' }, t('gradestaff.settings.gpa')),
          h('th', { scope: 'col' }, t('gradestaff.settings.earn')),
          h('th', { scope: 'col' }, t('gradestaff.settings.register')),
          h('th', { scope: 'col' }, ''))),
        body))),
      addRow),
    h('section', { class: 'go-grid2' },
      field('decimals', t('gradestaff.settings.decimalsLabel'), decimals),
      field('repeat', t('gradestaff.settings.repeatLabel'), repeat, t('gradestaff.settings.repeatHint')),
      field('appealDays', t('gradestaff.settings.appealLabel'), appeal, t('gradestaff.settings.appealHint')),
      field('remindDaysBefore', t('gradestaff.settings.remindLabel'), remind)),
    h('section', { class: 'go-grid2', 'aria-labelledby': 'go-inc-title' },
      h('h3', { class: 'case-decide__title go-span', id: 'go-inc-title' }, t('gradestaff.settings.incomplete')),
      h('label', { class: 'check go-span' }, toF, h('span', {}, t('gradestaff.settings.toF'))),
      field('deadline', t('gradestaff.settings.deadlineLabel'), deadline),
      field('incompleteDays', t('gradestaff.settings.daysLabel'), days)),
    errors,
    h('div', { class: 'sheet__actions' }, save));

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (problems().length || !current) return;
    const incomplete = { toF: toF.checked, deadline: deadline.value, days: Number(days.value) || current.incomplete.days };
    const settings = {
      scale: rows.map((r) => r.build()),
      decimals: Number(decimals.value),
      repeat: repeat.value,
      appealDays: Number(appeal.value),
      remindDaysBefore: Number(remind.value),
      incomplete,
    };
    busy(save, true);
    try {
      const out = await withProof((proof) => api('/admin/grades/settings', { method: 'POST', body: { ...settings, scaleVersion: current.scaleVersion, ...proof } }));
      toast(t('gradestaff.settings.saved'));
      fill(out.settings);
    } catch (err) {
      if (err.code === 'cancelled') return;
      errors.textContent = gradeError(err);
      errors.hidden = false;
    } finally {
      busy(save, false);
    }
  });

  async function load() {
    root.replaceChildren(h('ul', { class: 'staff-list' }, skeletons(3)));
    try {
      const out = await api('/admin/grades/settings');
      root.replaceChildren(form);
      fill(out.settings);
    } catch (err) {
      root.replaceChildren(h('ul', { class: 'staff-list' }, errorState(load, err)));
    }
  }

  return { load };
}
