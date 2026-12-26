import { h } from '../core/dom.js';
import { t, pick, formatDate } from '../core/i18n.js';
import { truncate } from '../core/gpa-math.js';

export const LOCK = '-LOCK-';
export const SUM_KEYS = ['register', 'earn', 'ca', 'gp', 'gpa'];
const FOLLOWED = { pending: 'filed', changed: 'changed', closed: 'closed' };
const SUM_LABELS = { register: 'C.Register', earn: 'C.Earn', ca: 'CA', gp: 'GP', gpa: 'GPA' };

export const decimalsOf = (data) => (data && (data.decimals === 3 || data.decimals === 2) ? data.decimals : 2);

export function fixed(n, d) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '–';
  return truncate(Number(n), d).toFixed(d);
}

export function creditText(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '0';
  return String(Math.round(Number(n) * 10) / 10);
}

const creditsWithHours = (r) => (!r.creditPattern ? creditText(r.credits) : r.creditPattern.includes('(') ? r.creditPattern : `${creditText(r.credits)} (${r.creditPattern})`);
export const sumValue = (sum, key, d) => (key === 'gp' || key === 'gpa' ? fixed((sum || {})[key], d) : creditText((sum || {})[key]));
export const sumLabel = (key) => SUM_LABELS[key];
export const termName = (term) => pick(term.name) || term.termId;

export function sumTable(rows, d, caption) {
  return h('table', { class: 'gp-sum' },
    caption ? h('caption', { class: 'gp-sum__caption' }, caption) : null,
    h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, h('span', { class: 'visually-hidden' }, t('gradepage.sum.set'))), SUM_KEYS.map((k) => h('th', { scope: 'col', title: t(`gradepage.sum.${k}`) }, sumLabel(k))))),
    h('tbody', {}, rows.map(([label, sum]) => h('tr', {},
      h('th', { scope: 'row', class: 'gp-sum__label' }, label),
      SUM_KEYS.map((k) => h('td', { 'data-label': sumLabel(k) }, sumValue(sum, k, d)))))));
}

function appealState(row) {
  const a = row.appeal;
  if (!a || typeof a !== 'object' || row.locked) return null;
  if (a.status) return { status: String(a.status), follow: a.follow, note: typeof a.note === 'string' ? a.note : '' };
  const until = a.until ? Date.parse(a.until) : NaN;
  if (a.canAppeal === false || !(until > Date.now())) return null;
  return { open: true, until: a.until };
}

function gradeCell(row) {
  if (row.locked) return h('td', { class: 'gp-grade gp-grade--locked', 'data-label': t('gradepage.col.grade') }, h('span', { title: t('gradepage.lock.cell') }, LOCK));
  const letter = String(row.letter || '');
  if (row.repeat === 'superseded') {
    return h('td', { class: 'gp-grade gp-grade--old', 'data-label': t('gradepage.col.grade') }, `(${letter})`, h('span', { class: 'visually-hidden' }, ` ${t('gradepage.superseded')}`));
  }
  return h('td', { class: 'gp-grade', 'data-label': t('gradepage.col.grade') }, letter,
    row.status === 'incomplete' ? h('span', { class: 'status-tag gp-tag' }, t('gradepage.incomplete')) : null);
}

function appealCell(row, onAppeal) {
  const state = appealState(row);
  if (!state) return h('td', { class: 'gp-appeal gp-appeal--none' });
  const cell = h('td', { class: 'gp-appeal', 'data-label': t('gradepage.col.review') });
  if (state.open) {
    cell.append(h('button', { type: 'button', class: 'btn btn--soft btn--sm', onclick: () => onAppeal(row) }, t('gradepage.appeal.ask')),
      h('span', { class: 'gp-note gp-note--small' }, t('gradepage.appeal.until', { date: formatDate(state.until) })));
    return cell;
  }
  const status = state.status === 'applied' ? FOLLOWED[state.follow] || 'accepted' : state.status;
  const known = ['pending', 'accepted', 'filed', 'changed', 'closed', 'rejected', 'withdrawn'].includes(status) ? status : 'pending';
  cell.append(h('span', { class: `status-tag gp-tag gp-tag--${known}` }, t(`gradepage.appeal.status.${known}`)));
  if (state.note) cell.append(h('span', { class: 'gp-note gp-note--small' }, state.note));
  return cell;
}

function termCard(term, data, onAppeal) {
  const d = decimalsOf(data);
  const anyAppeal = (term.rows || []).some((r) => appealState(r));
  const head = [t('gradepage.col.code'), t('gradepage.col.course'), t('gradepage.col.credits'), t('gradepage.col.grade')];
  if (anyAppeal) head.push(t('gradepage.col.review'));
  const rows = (term.rows || []).map((r) => h('tr', { class: r.locked ? 'gp-row gp-row--locked' : 'gp-row' },
    h('td', { class: 'gp-code', 'data-label': t('gradepage.col.code') }, r.courseCode || ''),
    h('td', { class: 'gp-course', 'data-label': t('gradepage.col.course') }, pick(r.courseName)),
    h('td', { class: 'gp-credits', 'data-label': t('gradepage.col.credits') }, creditsWithHours(r)),
    gradeCell(r),
    anyAppeal ? appealCell(r, onAppeal) : null));
  const calculated = term.state !== 'not_calculated';
  const id = `gp-term-${String(term.termId).replace(/[^\w-]/g, '_')}`;
  return h('article', { class: 'gp-card gp-term', 'aria-labelledby': id },
    h('header', { class: 'gp-term__head' },
      h('h3', { class: 'gp-term__title', id }, termName(term)),
      h('span', { class: `status-tag gp-tag ${calculated ? 'gp-tag--ok' : 'gp-tag--wait'}` }, `${t('gradepage.terms.result')}: ${t(calculated ? 'gradepage.terms.calculated' : 'gradepage.terms.notCalculated')}`)),
    h('table', { class: `gp-courses${anyAppeal ? ' gp-courses--review' : ''}` },
      h('caption', { class: 'visually-hidden' }, termName(term)),
      h('thead', {}, h('tr', {}, head.map((label) => h('th', { scope: 'col' }, label)))),
      h('tbody', {}, rows)),
    (term.rows || []).some((r) => !r.locked && r.repeat === 'superseded') ? h('p', { class: 'gp-note gp-note--small', 'aria-hidden': 'true' }, `( ) = ${t('gradepage.superseded')}`) : null,
    sumTable([[t('gradepage.sum.thisSemester'), term.term], [t('gradepage.sum.cumulative'), term.cumulative]], d, ''));
}

export function renderTerms(box, data, { onAppeal = () => {} } = {}) {
  box.replaceChildren(...(data.terms || []).map((term) => termCard(term, data, onAppeal)));
}
