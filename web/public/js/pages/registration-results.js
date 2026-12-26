import { h, icon } from '../core/dom.js';
import { t, pick, getLang } from '../core/i18n.js';
import { api } from '../core/api.js';
import { errorText } from '../core/errors.js';
import { formatDateTime } from '../core/format.js';
import { actionText } from './registration-cart.js';

const creditsKnown = (r) => Number(r.credits) > 0 || Boolean(r.creditPattern);
const creditsCell = (r) => {
  if (r.creditPattern) return r.creditPattern.includes('(') ? r.creditPattern : `${r.credits} (${r.creditPattern})`;
  return creditsKnown(r) ? String(r.credits) : '-';
};

export function setUpResults({ state }) {
  return async (box) => {
    const rows = state.data.enrolled.filter((r) => r.status === 'enrolled' || r.status === 'audit');
    if (!rows.length) {
      box.replaceChildren(h('p', { class: 'rg-note' }, t('registration.results.none')));
      return;
    }
    const table = h('div', { class: 'table-scroll rg-table-wrap', tabindex: '0' }, h('table', { class: 'data-table rg-table' },
      h('caption', { class: 'visually-hidden' }, t('registration.results.title')),
      h('thead', {}, h('tr', {}, ['code', 'name', 'type', 'credits', 'section', 'classCode'].map((k) => h('th', { scope: 'col' }, t(`registration.col.${k}`))))),
      h('tbody', {}, rows.map((r) => h('tr', {},
        h('td', { 'data-label': t('registration.col.code') }, r.courseCode),
        h('td', { 'data-label': t('registration.col.name') }, pick(r.courseName)),
        h('td', { 'data-label': t('registration.col.type') }, h('abbr', { title: t(`registration.studyType.${r.studyType}`) }, r.studyType)),
        h('td', { 'data-label': t('registration.col.credits') }, creditsCell(r)),
        h('td', { 'data-label': t('registration.col.section') }, r.section),
        h('td', { 'data-label': t('registration.col.classCode') }, r.classCode || '-')))),
      h('tfoot', {}, h('tr', {}, h('th', { scope: 'row', colspan: '3' }, t('registration.results.total')), h('td', {}, rows.filter((r) => r.status === 'enrolled').every(creditsKnown) ? String(state.data.totalCredits) : '-'), h('td', { colspan: '2' })))));
    const pdf = h('a', { class: 'btn btn--outline btn--sm', href: `/api/registration/me/result.pdf?termId=${encodeURIComponent(state.termId)}&lang=${encodeURIComponent(getLang())}`, download: '' }, icon('print'), h('span', {}, t('registration.results.print')));
    const parts = [h('h2', { class: 'section-title' }, t('registration.results.title')), table, h('div', { class: 'rg-actions' }, pdf,
      state.data.invoiceLink ? h('a', { class: 'btn btn--primary btn--sm', href: state.data.invoiceLink.href }, icon('coins'), h('span', {}, pick(state.data.invoiceLink.label))) : null)];
    if (state.data.classroomGuide) {
      parts.push(h('section', { class: 'rg-card' },
        h('h3', { class: 'section-title' }, t('registration.classroom.title')),
        h('ol', { class: 'rg-steps' }, h('li', {}, t('registration.classroom.step1')), h('li', {}, t('registration.classroom.step2')), h('li', {}, t('registration.classroom.step3')))));
    }
    box.replaceChildren(...parts);
  };
}

export function setUpHistory({ state }) {
  return async (box) => {
    let out;
    try {
      out = await api(`/registration/me/history?termId=${encodeURIComponent(state.termId)}`);
    } catch (err) {
      box.replaceChildren(h('p', { class: 'rg-note', role: 'alert' }, errorText(err)));
      return;
    }
    if (!out.batches.length) {
      box.replaceChildren(h('p', { class: 'rg-note' }, t('registration.history.none')));
      return;
    }
    box.replaceChildren(h('h2', { class: 'section-title' }, t('registration.history.title')), ...out.batches.map((b) => h('section', { class: 'rg-card' },
      h('h3', { class: 'rg-batch' }, `${formatDateTime(b.at)} · ${t(`registration.source.${b.source || 'staff'}`)}`),
      h('div', { class: 'table-scroll rg-table-wrap', tabindex: '0' }, h('table', { class: 'data-table rg-table' },
        h('thead', {}, h('tr', {}, ['seq', 'date', 'code', 'action', 'name', 'credits', 'section'].map((k) => h('th', { scope: 'col' }, t(`registration.col.${k}`))))),
        h('tbody', {}, b.rows.map((r) => h('tr', {},
          h('td', { 'data-label': t('registration.col.seq') }, String(r.seq)),
          h('td', { 'data-label': t('registration.col.date') }, formatDateTime(r.at)),
          h('td', { 'data-label': t('registration.col.code') }, r.courseCode),
          h('td', { 'data-label': t('registration.col.action') }, actionText(r.action)),
          h('td', { 'data-label': t('registration.col.name') }, pick(r.courseName)),
          h('td', { 'data-label': t('registration.col.credits') }, creditsCell(r)),
          h('td', { 'data-label': t('registration.col.section') }, r.section || '-')))))))),
    h('p', { class: 'rg-note' }, t('registration.history.printedAt', { at: formatDateTime(new Date().toISOString()) })));
  };
}
