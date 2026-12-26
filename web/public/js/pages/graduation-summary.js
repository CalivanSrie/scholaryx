import { h, icon } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { cardTable } from '../components/table-cards.js';

export const num = (value, decimals = 1) => {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '-';
  const n = Number(value);
  return decimals === 1 && Number.isInteger(n) ? String(n) : n.toFixed(decimals);
};

export const gpaText = (value, decimals = 2) => {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '-';
  const f = 10 ** decimals;
  return (Math.floor(Number(value) * f + 1e-7) / f).toFixed(decimals);
};

export function verdict(ok, { yes = 'graduation.result.pass', no = 'graduation.result.fail' } = {}) {
  return h('span', { class: `gd-verdict gd-verdict--${ok ? 'ok' : 'no'}` }, icon(ok ? 'check' : 'x', 'icon--sm'), h('span', {}, t(ok ? yes : no)));
}

function line(label, ...value) {
  return h('div', { class: 'gd-line' }, h('dt', {}, label), h('dd', {}, ...value));
}

export function flatten(categories, depth = 0, out = []) {
  for (const c of categories || []) {
    out.push({ ...c, depth });
    flatten(c.children, depth + 1, out);
  }
  return out;
}

export function renderHeader(data, { advisor = false } = {}) {
  const s = data.summary || {};
  const credits = s.credits || {};
  const lines = [
    line(t('graduation.summary.result'), verdict(s.passed === true, { yes: 'graduation.result.ready', no: 'graduation.result.notReady' })),
    line(t('graduation.summary.credits'), h('span', {}, t('graduation.summary.creditsLine', {
      total: num(credits.total), registered: num(credits.registered), passed: num(credits.passed), waiting: num(credits.waiting), missing: num(credits.missing),
    }))),
    line(t('graduation.summary.gpax'), h('span', {}, advisor ? t('graduation.summary.gpaxMin', { min: gpaText(s.gpax && s.gpax.min) })
      : t('graduation.summary.gpaxLine', { min: gpaText(s.gpax && s.gpax.min), actual: gpaText(s.gpax && s.gpax.actual) })), verdict(Boolean(s.gpax && s.gpax.passed))),
  ];
  for (const test of s.tests || []) lines.push(line(pick(test.name), verdict(test.passed, { yes: 'graduation.result.testPassed', no: 'graduation.result.testMissing' })));
  if (s.activities) lines.push(line(t('graduation.summary.activities'), h('span', {}, `${s.activities.code ? '-' : num(s.activities.done)} / ${num(s.activities.required)}`), verdict(s.activities.passed === true)));
  const years = s.years || {};
  lines.push(line(t('graduation.summary.years'), h('span', {}, t('graduation.summary.yearsLine', { year: years.yearOfStudy == null ? '-' : years.yearOfStudy, normal: years.normalYears, max: years.maxYears }))));
  if (!advisor && s.major) {
    lines.push(line(t('graduation.summary.major'), h('span', {}, t('graduation.summary.majorLine', { registered: num(s.major.registered), passed: num(s.major.passed), gpa: gpaText(s.major.gpa) }))));
  }
  if (data.standing) lines.push(line(t('graduation.summary.standing'), h('span', {}, `${t(`standing.status.${data.standing.status}`)} · ${data.standing.termId}`)));
  if (data.honours !== undefined) lines.push(line(t('graduation.summary.honours'), h('span', {}, data.honours ? t(`graduation.honours.${data.honours}`) : t('graduation.honours.none'))));
  return h('dl', { class: 'gd-summary' }, lines);
}

const LINK_HREF = /^\/(?!\/)[A-Za-z0-9\-._~/?=&%#]{0,200}$/;

export function renderLinks(data) {
  const links = (Array.isArray(data.links) ? data.links : []).filter((l) => l && typeof l.href === 'string' && LINK_HREF.test(l.href) && l.label).slice(0, 3);
  if (!links.length) return null;
  return h('div', { class: 'gd-links' }, links.map((l) => h('a', { class: 'btn btn--outline btn--sm', href: l.href }, pick(l.label))));
}

export function renderCategories(data, { advisor = false } = {}) {
  const rows = flatten(data.categories);
  const head = advisor
    ? ['graduation.col.number', 'graduation.col.category', 'graduation.col.credits', 'graduation.col.cs', 'graduation.col.cw', 'graduation.col.status']
    : ['graduation.col.number', 'graduation.col.category', 'graduation.col.credits', 'graduation.col.ca', 'graduation.col.cs', 'graduation.col.cw', 'graduation.col.cg', 'graduation.col.pt', 'graduation.col.gpa', 'graduation.col.status'];
  const body = rows.map((c) => {
    const cells = advisor
      ? [c.number, h('span', { class: 'gd-indent', style: `--depth:${c.depth}` }, pick(c.name)), num(c.credits), num(c.cs), num(c.cw)]
      : [c.number, h('span', { class: 'gd-indent', style: `--depth:${c.depth}` }, pick(c.name), c.free ? h('span', { class: 'gd-tag' }, t('graduation.free')) : null), num(c.credits), num(c.ca), num(c.cs), num(c.cw), num(c.cg), num(c.pt, 2), gpaText(c.gpa)];
    return h('tr', { class: c.depth ? '' : 'gd-top' }, cells.map((v) => h('td', {}, v)), h('td', {}, verdict(c.passed)));
  });
  return h('div', { class: 'table-scroll gd-scroll', tabindex: '0', role: 'region', 'aria-label': t('graduation.view.summary') },
    cardTable(h('table', { class: 'data-table gd-table' },
      h('thead', {}, h('tr', {}, head.map((k) => h('th', { scope: 'col' }, t(k))))),
      h('tbody', {}, body.length ? body : h('tr', {}, h('td', { colspan: head.length }, t('graduation.noCategories')))))));
}
