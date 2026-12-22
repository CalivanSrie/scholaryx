import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t, pick, requiredLanguage } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { addImportButton } from '../components/import-panel.js';
import { emptyState, errorState, skeletons } from '../components/states.js';
import {
  field, input, pairFields, openForm, rowCard, smallButton, unitSelect, unitName, canManageUnit, manageable, toolbar, list,
} from './academics-ui.js';

const view = { list: null };

export function setUpCurricula(root) {
  view.list = list();
  const tools = toolbar();
  if (manageable()) tools.append(smallButton(t('academics.curricula.add'), () => openCurriculum(null), { tone: 'btn--primary', iconName: 'cap' }));
  root.replaceChildren(h('div', { class: 'ac-filters ac-filters--end' }, tools), view.list);
  if (manageable()) addImportButton({ type: 'curricula', place: (b) => tools.prepend(b), onDone: load });
  load();
}

async function load() {
  view.list.replaceChildren(...skeletons(2));
  try {
    const { curricula } = await api('/academics/curricula');
    view.list.replaceChildren(...(curricula.length ? curricula.map(row) : [emptyState(t('academics.curricula.empty'))]));
  } catch (err) {
    view.list.replaceChildren(errorState(load, err));
  }
}

function row(c) {
  const actions = canManageUnit(c.unitId) ? [smallButton(t('academics.edit'), () => openCurriculum(c))] : [];
  return rowCard({
    title: `${c.code} ${pick(c.name)}`,
    tags: [c.active === false ? t('academics.courses.inactive') : ''],
    sub: [
      [pick(c.degree), t('academics.curricula.yearOf', { year: c.year }), t('academics.curricula.totalOf', { n: c.totalCredits })].filter(Boolean).join(' · '),
      `${unitName(c.unitId)} · ${t('academics.curricula.coursesOf', { n: c.courses.length })}`,
      c.categories.length ? c.categories.map((k) => `${pick(k.name)} ≥ ${k.minCredits}`).join(' · ') : '',
    ],
    actions,
  });
}

function categoryEditor(initial) {
  const box = h('div', { class: 'ac-rows' });
  const rows = [];
  let n = 0;
  const onChange = { fn: () => {} };
  const add = (cat = {}) => {
    const i = n++;
    const key = input(`ac-cat-${i}-key`, cat.key, { maxlength: 30, spellcheck: 'false', placeholder: 'core' });
    const name = pairFields(`ac-cat-${i}-name`, cat.name, t('academics.curricula.categoryName'), { max: 160 });
    const min = input(`ac-cat-${i}-min`, cat.minCredits == null ? '' : cat.minCredits, { type: 'number', inputmode: 'decimal', min: 0, max: 999, step: 0.5 });
    const remove = h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm' }, icon('trash'), h('span', {}, t('academics.remove')));
    const el = h('fieldset', { class: 'ac-subrow' },
      h('legend', { class: 'visually-hidden' }, t('academics.curricula.category')),
      field(`ac-cat-${i}-key`, t('academics.curricula.categoryKey'), key),
      ...name.nodes,
      field(`ac-cat-${i}-min`, t('academics.curricula.minCredits'), min),
      h('div', { class: 'ac-subrow__end' }, remove));
    const entry = { el, value: () => ({ key: key.value.trim().toLowerCase(), name: name.value(), minCredits: Number(min.value) || 0 }) };
    remove.addEventListener('click', () => { rows.splice(rows.indexOf(entry), 1); el.remove(); onChange.fn(); });
    key.addEventListener('change', () => onChange.fn());
    rows.push(entry);
    box.append(el);
  };
  (initial || []).forEach(add);
  const more = smallButton(t('academics.curricula.addCategory'), () => { add(); onChange.fn(); }, { iconName: 'grid' });
  return {
    node: h('div', { class: 'ac-form-wide ac-group' }, h('h3', { class: 'ac-group__title' }, t('academics.curricula.categories')), box, more),
    value: () => rows.map((r) => r.value()),
    keys: () => rows.map((r) => r.value().key).filter(Boolean),
    onChange,
  };
}

function courseEditor(initial, categories) {
  const box = h('div', { class: 'ac-rows' });
  const rows = [];
  let n = 0;
  const options = (selected) => categories.keys().map((k) => h('option', { value: k, selected: k === selected }, k));
  const add = (c = {}) => {
    const i = n++;
    const code = input(`ac-cc-${i}-code`, c.courseCode, { maxlength: 20, spellcheck: 'false' });
    const cat = h('select', { class: 'field__input', id: `ac-cc-${i}-cat` }, options(c.categoryKey));
    const required = h('input', { type: 'checkbox', id: `ac-cc-${i}-req`, checked: c.required !== false });
    const remove = h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm' }, icon('trash'), h('span', {}, t('academics.remove')));
    const el = h('fieldset', { class: 'ac-subrow ac-subrow--course' },
      h('legend', { class: 'visually-hidden' }, t('academics.curricula.course')),
      field(`ac-cc-${i}-code`, t('academics.courses.code'), code),
      field(`ac-cc-${i}-cat`, t('academics.curricula.category'), cat),
      h('label', { class: 'check' }, required, h('span', {}, t('academics.curricula.required'))),
      h('div', { class: 'ac-subrow__end' }, remove));
    const entry = {
      el,
      refresh: () => { const v = cat.value; cat.replaceChildren(...options(v)); },
      value: () => ({ courseCode: code.value.trim().toUpperCase(), categoryKey: cat.value, required: required.checked }),
    };
    remove.addEventListener('click', () => { rows.splice(rows.indexOf(entry), 1); el.remove(); });
    rows.push(entry);
    box.append(el);
  };
  (initial || []).forEach(add);
  categories.onChange.fn = () => rows.forEach((r) => r.refresh());
  const more = smallButton(t('academics.curricula.addCourse'), () => add(), { iconName: 'book' });
  return {
    node: h('div', { class: 'ac-form-wide ac-group' }, h('h3', { class: 'ac-group__title' }, t('academics.curricula.courses')), box, more),
    value: () => rows.map((r) => r.value()).filter((r) => r.courseCode),
  };
}

function openCurriculum(c) {
  const isNew = !c;
  const code = input('ac-cur-code', c && c.code, { maxlength: 40, spellcheck: 'false' });
  const unit = unitSelect('ac-cur-unit', c ? c.unitId : '');
  const name = pairFields('ac-cur-name', c && c.name, t('academics.name'));
  const degree = pairFields('ac-cur-degree', c && c.degree, t('academics.curricula.degree'), { need: 'optional' });
  const year = input('ac-cur-year', c ? c.year : '', { type: 'number', inputmode: 'numeric', min: 1900, max: 2800, step: 1 });
  const total = input('ac-cur-total', c ? c.totalCredits : '', { type: 'number', inputmode: 'decimal', min: 0, max: 999, step: 0.5 });
  const active = h('input', { type: 'checkbox', id: 'ac-cur-on', checked: !c || c.active !== false });
  const categories = categoryEditor(c ? c.categories : [{}]);
  const courses = courseEditor(c ? c.courses : [], categories);
  openForm({
    title: isNew ? t('academics.curricula.add') : t('academics.curricula.edit', { code: c.code }),
    wide: true,
    fields: [
      field('ac-cur-code', t('academics.curricula.code'), code),
      field('ac-cur-unit', t('academics.curricula.unit'), unit),
      ...name.nodes,
      ...degree.nodes,
      field('ac-cur-year', t('academics.curricula.year'), year),
      field('ac-cur-total', t('academics.curricula.total'), total),
      h('label', { class: 'check ac-form-wide' }, active, h('span', {}, t('academics.curricula.activeLabel'))),
      categories.node,
      courses.node,
    ],
    errorMap: { code: 'ac-cur-code', unitId: 'ac-cur-unit', name: `ac-cur-name-${requiredLanguage()}`, degree: `ac-cur-degree-${requiredLanguage()}`, year: 'ac-cur-year', totalCredits: 'ac-cur-total' },
    onSubmit: async () => {
      const body = {
        code: code.value.trim(), unitId: unit.value, name: name.value(), degree: degree.value(), year: Number(year.value),
        totalCredits: total.value === '' ? '' : Number(total.value), active: active.checked, categories: categories.value(), courses: courses.value(),
      };
      if (isNew) await api('/academics/curricula', { method: 'POST', body });
      else await api(`/academics/curricula/${encodeURIComponent(c.id)}`, { method: 'POST', body });
      toast(t('academics.saved'));
      await load();
    },
  });
}
