import { h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { flatten, num, gpaText, verdict } from './graduation-summary.js';
import { cardTable } from '../components/table-cards.js';

const ATTEMPTS = 8;

function creditsText(c) {
  const pattern = /^\d{1,2}(?:\.\d)?\((\d{1,2}-\d{1,2}-\d{1,2})\)$/.exec(String(c.creditPattern || ''));
  return pattern ? `${num(c.credits)} (${pattern[1]})` : num(c.credits);
}

function courseRow(c) {
  const attempts = Array.from({ length: ATTEMPTS }, (_, i) => {
    const a = (c.attempts || [])[i];
    return h('td', { class: a && a.letter === '-LOCK-' ? 'gd-lock' : '' }, a ? a.letter || '-' : '');
  });
  return h('tr', {},
    h('td', {}, c.courseCode),
    h('td', {}, pick(c.name)),
    h('td', {}, creditsText(c)),
    h('td', {}, num(c.ca)),
    h('td', {}, num(c.pt, 2)),
    h('td', {}, gpaText(c.avg)),
    h('td', {}, gpaText(c.max)),
    ...attempts);
}

function table(list) {
  const head = ['graduation.col.code', 'graduation.col.course', 'graduation.col.credits', 'graduation.col.ca', 'graduation.col.pt', 'graduation.col.avg', 'graduation.col.max'].map((k) => t(k));
  for (let i = 1; i <= ATTEMPTS; i += 1) head.push([h('span', { class: 'visually-hidden' }, `${t('graduation.col.attempt')} `), String(i)]);
  return h('div', { class: 'table-scroll gd-scroll', tabindex: '0', role: 'region', 'aria-label': t('graduation.view.courses') },
    cardTable(h('table', { class: 'data-table gd-table gd-table--courses' },
      h('thead', {}, h('tr', {}, head.map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', {}, list.length ? list.map(courseRow) : h('tr', {}, h('td', { colspan: head.length }, t('graduation.noCourses')))))));
}

export function renderCourses(data) {
  const byCategory = new Map();
  for (const c of data.courses || []) {
    if (!byCategory.has(c.categoryKey)) byCategory.set(c.categoryKey, []);
    byCategory.get(c.categoryKey).push(c);
  }
  const parts = flatten(data.categories).map((cat) => {
    const own = byCategory.get(cat.key) || [];
    const facts = h('p', { class: 'gd-catline' },
      verdict(cat.passed),
      h('span', {}, t('graduation.catLine', { min: num(cat.credits), passed: num(cat.cs), gpa: gpaText(cat.gpa) })));
    return h('details', { class: 'gd-cat', open: true },
      h('summary', { class: 'gd-cat__title' }, `${cat.number} ${pick(cat.name)}`),
      facts,
      own.length ? table(own) : h('p', { class: 'gd-note' }, t('graduation.noCourses')));
  });
  if ((data.notCounted || []).length) {
    parts.push(h('details', { class: 'gd-cat' },
      h('summary', { class: 'gd-cat__title' }, t('graduation.notCounted')),
      h('p', { class: 'gd-note' }, t('graduation.notCountedIntro')),
      table(data.notCounted)));
  }
  return h('div', { class: 'gd-courses' }, parts);
}
