import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t, langLabel } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { distributionBars, letterOrder } from './grade-staff-chart.js';
import { gradeError, scaleList, busy, field, openSheetDialog } from './grade-staff-common.js';

const NUMBER = /^\d{1,4}(\.\d{1,2})?$/;
const COMPONENT_LIMIT = 20;

const cents = (value) => Math.round(Number(value) * 100);

function componentRow(c, index, onChange, remove) {
  const input = (suffix, props) => h('input', { class: 'field__input gs-setup-input', id: `gs-c${index}-${suffix}`, autocomplete: 'off', ...props });
  const en = input('en', { maxlength: 60, value: (c.name && c.name.en) || '' });
  const th = input('th', { maxlength: 60, value: (c.name && c.name.th) || '' });
  const weight = input('weight', { inputmode: 'decimal', maxlength: 6, value: c.weight == null ? '' : String(c.weight) });
  const max = input('max', { inputmode: 'decimal', maxlength: 7, value: c.max == null ? '' : String(c.max) });
  for (const el of [en, th, weight, max]) el.addEventListener('input', onChange);
  const drop = h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm', 'aria-label': t('gradestaff.setup.removeComponent') }, icon('trash'));
  drop.addEventListener('click', remove);
  return {
    id: c.id,
    el: h('li', { class: 'gs-setup-row' },
      h('div', { class: 'field', 'data-lang': 'en' }, h('label', { class: 'field__label', for: en.id }, langLabel(t('gradestaff.setup.name'), 'en', { need: 'required' })), en),
      h('div', { class: 'field', 'data-lang': 'th' }, h('label', { class: 'field__label', for: th.id }, langLabel(t('gradestaff.setup.name'), 'th', { need: 'optional' })), th),
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: weight.id }, t('gradestaff.setup.weight')), weight),
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: max.id }, t('gradestaff.setup.max')), max),
      drop),
    read: () => ({ id: c.id, name: { en: en.value.trim(), th: th.value.trim() }, weight: weight.value.trim(), max: max.value.trim() }),
  };
}

export function openSetup({ sheet, scale, grid, done }) {
  const list = scaleList(scale);
  const gpaLetters = list.filter((s) => s.gpa);
  const rows = [];
  const body = h('ul', { class: 'gs-setup-list' });
  const total = h('p', { class: 'gs-setup-total', role: 'status' });
  const errors = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const chartBox = h('div', { class: 'ge-distribution' });
  const mode = h('select', { class: 'field__input', id: 'gs-mode' },
    h('option', { value: 'letter', selected: sheet.mode === 'letter' }, t('gradestaff.mode.letter')),
    h('option', { value: 'su', selected: sheet.mode === 'su' }, t('gradestaff.mode.su')));
  const showScores = h('input', { type: 'checkbox', id: 'gs-show', checked: sheet.showScores });
  const cutBox = h('div', { class: 'gs-cutoffs' });
  const cutInputs = new Map();

  const cutValue = (letter, fallback) => {
    const own = sheet.cutoffs && sheet.cutoffs[letter];
    return own != null ? own : fallback;
  };

  function drawCutoffs() {
    cutInputs.clear();
    const letters = mode.value === 'su' ? [{ letter: 'S', min: 50 }] : gpaLetters;
    cutBox.replaceChildren(...letters.map((s, i) => {
      const lowest = mode.value !== 'su' && i === letters.length - 1;
      const input = h('input', { class: 'field__input gs-setup-input', id: `gs-cut-${s.letter}`, inputmode: 'decimal', maxlength: 6, value: lowest ? '0' : String(cutValue(s.letter, s.min == null ? 0 : s.min)), disabled: lowest });
      input.addEventListener('input', update);
      cutInputs.set(s.letter, input);
      return h('div', { class: 'field' }, h('label', { class: 'field__label', for: input.id }, t('gradestaff.setup.cutoff', { letter: s.letter })), input);
    }));
  }

  function cutoffs() {
    const out = {};
    for (const [letter, input] of cutInputs) out[letter] = input.value.trim();
    return out;
  }

  function check() {
    const problems = [];
    const read = rows.map((r) => r.read());
    if (read.length) {
      const bad = read.some((c) => !c.name.en || !NUMBER.test(c.weight) || !NUMBER.test(c.max) || cents(c.weight) < 1 || cents(c.weight) > 10000 || Number(c.max) < 1 || Number(c.max) > 1000);
      if (bad) problems.push(t('gradestaff.setup.rowsInvalid'));
      const sum = read.reduce((n, c) => n + (NUMBER.test(c.weight) ? cents(c.weight) : 0), 0);
      if (sum !== 10000) problems.push(t('gradestaff.field.weightsTotal'));
    }
    const cuts = cutoffs();
    const values = [...cutInputs.keys()].map((l) => cuts[l]);
    if (values.some((v) => !NUMBER.test(v) || Number(v) > 100)) problems.push(t('gradestaff.setup.cutoffsInvalid'));
    else if (mode.value !== 'su') {
      const nums = values.map(Number);
      if (nums.some((n, i) => i > 0 && n >= nums[i - 1])) problems.push(t('gradestaff.field.cutoffsOrder'));
    }
    return { problems, read, cuts };
  }

  function update() {
    const { problems, read, cuts } = check();
    const sum = read.reduce((n, c) => n + (NUMBER.test(c.weight) ? cents(c.weight) : 0), 0) / 100;
    total.textContent = read.length ? t('gradestaff.setup.total', { sum: sum.toFixed(2) }) : t('gradestaff.setup.noComponents');
    total.className = `gs-setup-total${read.length && sum !== 100 ? ' gs-setup-total--bad' : ''}`;
    errors.textContent = problems.join(' ');
    errors.hidden = !problems.length;
    save.disabled = Boolean(problems.length);
    const numeric = Object.fromEntries(Object.entries(cuts).map(([l, v]) => [l, Number(v)]));
    if (!problems.length || !problems.some((p) => p === t('gradestaff.field.cutoffsOrder') || p === t('gradestaff.setup.cutoffsInvalid'))) {
      const counts = grid.previewCounts(numeric, mode.value);
      chartBox.replaceChildren(h('h3', { class: 'case-decide__title' }, t('gradestaff.setup.preview')),
        distributionBars(counts, letterOrder(list, counts), t('gradestaff.setup.preview')),
        h('p', { class: 'job__who' }, t('gradestaff.setup.previewNote')));
    }
  }

  function addRow(c) {
    const index = rows.length + Math.floor(Math.random() * 1000);
    const row = componentRow(c, index, update, () => {
      rows.splice(rows.indexOf(row), 1);
      row.el.remove();
      addBtn.disabled = false;
      update();
    });
    rows.push(row);
    body.append(row.el);
  }

  const nextId = () => {
    const used = new Set(rows.map((r) => r.id));
    for (let i = 1; i <= COMPONENT_LIMIT + 1; i += 1) if (!used.has(`c${i}`)) return `c${i}`;
    return `c${Date.now() % 100000}`;
  };

  const addBtn = h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, icon('check-square'), h('span', {}, t('gradestaff.setup.addComponent')));
  addBtn.addEventListener('click', () => {
    if (rows.length >= COMPONENT_LIMIT) return;
    addRow({ id: nextId(), name: { en: '', th: '' }, weight: '', max: '' });
    addBtn.disabled = rows.length >= COMPONENT_LIMIT;
    update();
  });
  const save = h('button', { type: 'button', class: 'btn btn--primary' }, t('gradestaff.setup.save'));
  const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, t('common.cancel'));
  mode.addEventListener('change', () => { drawCutoffs(); update(); });

  (sheet.components || []).forEach(addRow);
  drawCutoffs();

  const dialog = openSheetDialog(t('gradestaff.setup.title'),
    h('p', { class: 'sheet__intro' }, t('gradestaff.setup.intro')),
    field('gs-mode', t('gradestaff.setup.mode'), mode),
    h('section', { 'aria-labelledby': 'gs-comp-title' },
      h('h3', { class: 'case-decide__title', id: 'gs-comp-title' }, t('gradestaff.setup.components')),
      h('p', { class: 'field__hint' }, t('gradestaff.setup.componentsHint')),
      body, total, addBtn),
    h('section', { 'aria-labelledby': 'gs-cut-title' },
      h('h3', { class: 'case-decide__title', id: 'gs-cut-title' }, t('gradestaff.setup.cutoffs')),
      h('p', { class: 'field__hint' }, t('gradestaff.setup.cutoffsHint')),
      cutBox),
    h('label', { class: 'check' }, showScores, h('span', {}, t('gradestaff.setup.showScores'))),
    chartBox,
    errors,
    h('div', { class: 'sheet__actions' }, cancel, save));
  cancel.addEventListener('click', () => dialog.close());
  save.addEventListener('click', async () => {
    const { problems, read, cuts } = check();
    if (problems.length) return;
    busy(save, true);
    try {
      await api(`/grades/sheets/${encodeURIComponent(sheet.sectionId)}`, {
        method: 'PUT',
        body: {
          version: sheet.version,
          mode: mode.value,
          components: read.map((c) => ({ id: c.id, name: c.name, weight: Number(c.weight), max: Number(c.max) })),
          cutoffs: Object.fromEntries(Object.entries(cuts).map(([l, v]) => [l, Number(v)])),
          showScores: showScores.checked,
        },
      });
      toast(t('gradestaff.setup.saved'));
      dialog.close();
      done();
    } catch (err) {
      errors.textContent = gradeError(err);
      errors.hidden = false;
      if (err.code === 'sheet_changed' || err.code === 'sheet_locked') done();
    } finally {
      busy(save, false);
    }
  });
  update();
}
