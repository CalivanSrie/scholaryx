import { h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { cumulative } from '../core/gpa-math.js';
import { creditText, decimalsOf, sumTable, termName } from './grades-terms.js';

export const FUTURE = '~remaining';
const GROUPS = ['locked', 'ungraded', 'remaining'];

export function choosable(scale) {
  return (scale || []).filter((s) => s && typeof s.letter === 'string' && s.letter !== 'I' && (s.gpa === true || s.earn === true || s.letter === 'U'));
}

function gradeRow({ termId, courseCode, credits, letter }, scale) {
  const s = letter ? (scale || []).find((x) => x.letter === letter) : null;
  if (!s) return { termId, courseCode, letter: null, credits: Number(credits) || 0, points: null, gpa: false, earn: false, register: true };
  return {
    termId, courseCode, letter: s.letter, credits: Number(credits) || 0, points: Number.isFinite(s.points) ? s.points : null, gpa: s.gpa === true, earn: s.earn === true, register: s.register === true,
  };
}

export function candidates(data, plan) {
  const out = [];
  for (const term of data.terms || []) {
    for (const r of term.rows || []) {
      if (r.locked) out.push({ key: `locked:${r.gradeId}`, group: 'locked', termId: term.termId, termLabel: termName(term), courseCode: r.courseCode, name: r.courseName, credits: r.credits });
    }
  }
  for (const u of (plan && plan.ungraded) || []) {
    const known = (data.terms || []).find((term) => term.termId === u.termId);
    out.push({ key: `section:${u.sectionId}`, group: 'ungraded', termId: u.termId, termLabel: known ? termName(known) : u.termId, courseCode: u.courseCode, name: u.name, credits: u.credits });
  }
  const taken = new Set(out.map((c) => c.courseCode));
  for (const c of (plan && plan.remaining) || []) {
    if (taken.has(c.courseCode)) continue;
    out.push({ key: `course:${c.courseCode}`, group: 'remaining', termId: FUTURE, termLabel: '', courseCode: c.courseCode, name: c.name, credits: c.credits, required: c.required === true });
  }
  return out;
}

export function termOrder(data, plan) {
  const ids = (data.terms || []).map((term) => term.termId);
  for (const u of (plan && plan.ungraded) || []) if (!ids.includes(u.termId)) ids.push(u.termId);
  ids.push(FUTURE);
  return ids;
}

export function simulationRows(data, plan, choices = {}) {
  const scale = data.scale || [];
  const rows = [];
  for (const term of data.terms || []) {
    for (const r of term.rows || []) {
      const letter = r.locked ? choices[`locked:${r.gradeId}`] || null : r.letter;
      rows.push(gradeRow({ termId: term.termId, courseCode: r.courseCode, credits: r.credits, letter }, scale));
    }
  }
  for (const c of candidates(data, plan)) {
    if (c.group === 'locked' || !choices[c.key]) continue;
    rows.push(gradeRow({ termId: c.termId, courseCode: c.courseCode, credits: c.credits, letter: choices[c.key] }, scale));
  }
  return rows;
}

export function simulate(data, plan, choices = {}) {
  const list = cumulative(termOrder(data, plan), simulationRows(data, plan, choices), { repeat: data.repeat || 'latest', decimals: decimalsOf(data), scale: data.scale || [] });
  return Array.isArray(list) && list.length ? list[list.length - 1].cumulative : null;
}

function letterSelect(c, letters, choices, onChange) {
  const id = `gp-wi-${c.key.replace(/[^\w-]/g, '_')}`;
  const select = h('select', { class: 'field__input gp-wi__select', id, 'aria-label': t('gradepage.whatif.pickFor', { course: `${c.courseCode} ${pick(c.name)}` }) },
    h('option', { value: '' }, t('gradepage.whatif.none')),
    letters.map((s) => h('option', { value: s.letter, selected: choices[c.key] === s.letter }, Number.isFinite(s.points) ? `${s.letter} (${s.points.toFixed(2)})` : s.letter)));
  select.addEventListener('change', () => {
    if (select.value) choices[c.key] = select.value;
    else delete choices[c.key];
    onChange();
  });
  return select;
}

function groupTable(group, list, letters, choices, onChange) {
  return h('div', { class: 'gp-wi__group' },
    h('h3', { class: 'gp-wi__title' }, t(`gradepage.whatif.group.${group}`)),
    h('table', { class: 'gp-courses gp-courses--whatif' },
      h('caption', { class: 'visually-hidden' }, t(`gradepage.whatif.group.${group}`)),
      h('thead', {}, h('tr', {},
        h('th', { scope: 'col' }, t('gradepage.col.term')),
        h('th', { scope: 'col' }, t('gradepage.col.code')),
        h('th', { scope: 'col' }, t('gradepage.col.course')),
        h('th', { scope: 'col' }, t('gradepage.col.credits')),
        h('th', { scope: 'col' }, t('gradepage.whatif.try')))),
      h('tbody', {}, list.map((c) => h('tr', { class: 'gp-row' },
        h('td', { 'data-label': t('gradepage.col.term') }, c.group === 'remaining' ? t('gradepage.whatif.later') : c.termLabel),
        h('td', { class: 'gp-code', 'data-label': t('gradepage.col.code') }, c.courseCode || ''),
        h('td', { class: 'gp-course', 'data-label': t('gradepage.col.course') }, pick(c.name), c.required ? h('span', { class: 'status-tag gp-tag' }, t('gradepage.whatif.required')) : null),
        h('td', { class: 'gp-credits', 'data-label': t('gradepage.col.credits') }, creditText(c.credits)),
        h('td', { class: 'gp-wi__pick', 'data-label': t('gradepage.whatif.try') }, letterSelect(c, letters, choices, onChange)))))));
}

export function setUpWhatIf(section, data, plan) {
  const list = candidates(data, plan);
  section.hidden = !list.length;
  if (!list.length) return;
  const letters = choosable(data.scale);
  const choices = {};
  const d = decimalsOf(data);
  const result = section.querySelector('#gp-whatif-result');
  const listBox = section.querySelector('#gp-whatif-list');
  const update = () => {
    let simulated = null;
    try {
      simulated = simulate(data, plan, choices);
    } catch {
      simulated = null;
    }
    const count = Object.keys(choices).length;
    result.replaceChildren(
      sumTable([[t('gradepage.whatif.now'), data.overall], [t('gradepage.whatif.with'), simulated || data.overall]], d, t('gradepage.whatif.resultCaption')),
      h('p', { class: 'gp-note' }, count ? t('gradepage.whatif.count', { n: count }) : t('gradepage.whatif.pickSome')),
      h('p', { class: 'gp-note gp-note--small' }, t('gradepage.whatif.notSent')));
  };
  const drawList = () => {
    listBox.replaceChildren(...GROUPS.map((g) => [g, list.filter((c) => c.group === g)]).filter(([, l]) => l.length).map(([g, l]) => groupTable(g, l, letters, choices, update)));
  };
  const fill = h('select', { class: 'field__input', id: 'gp-wi-fill' }, letters.map((s) => h('option', { value: s.letter }, s.letter)));
  const tools = section.querySelector('#gp-whatif-tools');
  tools.replaceChildren(
    h('div', { class: 'field gp-wi__fill' }, h('label', { class: 'field__label', for: 'gp-wi-fill' }, t('gradepage.whatif.fillLabel')), fill),
    h('button', { type: 'button', class: 'btn btn--outline', onclick: () => { list.forEach((c) => { if (!choices[c.key]) choices[c.key] = fill.value; }); drawList(); update(); } }, t('gradepage.whatif.fill')),
    h('button', { type: 'button', class: 'btn btn--soft', onclick: () => { Object.keys(choices).forEach((k) => delete choices[k]); drawList(); update(); } }, t('gradepage.whatif.clear')));
  drawList();
  update();
}
