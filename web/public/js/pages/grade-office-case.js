import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t, pick, hasText } from '../core/i18n.js';
import { formatDateTime } from '../core/format.js';
import { skeletons, errorState } from '../components/states.js';
import { caseTimeline, caseStatus } from '../components/case-timeline.js';
import { caseRows } from '../components/case-facts.js';
import { createGrid } from './grade-entry-grid.js';
import { distributionBars, letterOrder } from './grade-staff-chart.js';
import { scaleList, statusChip, notice, fact, openCaseDialog } from './grade-staff-common.js';

export const sectionOfCase = (c) => {
  const found = c.type === 'grades.sheet' ? (c.details || []).find((d) => d.key === 'sectionId' && typeof d.value === 'string') : null;
  return found ? found.value : '';
};

const short = (value) => String(value || '').slice(0, 12);

function stateLine(ok, yes, no) {
  return h('li', { class: `go-check go-check--${ok ? 'ok' : 'bad'}` }, icon(ok ? 'check' : 'alert', 'icon--sm'), h('span', {}, ok ? yes : no));
}

function signatureList(sheet) {
  const items = sheet.signatures || [];
  if (!items.length) return null;
  return h('section', { class: 'ge-details' },
    h('h3', { class: 'case-decide__title' }, t('gradestaff.case.signatures')),
    h('ul', { class: 'gs-history' }, items.map((s) => h('li', {},
      h('time', { datetime: s.at }, formatDateTime(s.at)),
      h('span', {}, [hasText(`gradestaff.case.step.${s.step}`) ? t(`gradestaff.case.step.${s.step}`) : s.step, s.byName].filter(Boolean).join(' · ')),
      h('span', { class: 'case-history__note' }, `${t('gradestaff.case.seal')} ${short(s.seal)}…  ${t('gradestaff.case.digest')} ${short(s.digest)}…${s.beforeKeyChange ? `  ${t('sign.beforeKeyChange')}` : ''}`)))));
}

export async function showCase(root, caseId, { back, decided = false }) {
  root.replaceChildren(h('ul', { class: 'staff-list' }, skeletons(3)));
  let c;
  try {
    c = (await api(`/workflow/cases/${encodeURIComponent(caseId)}`)).case;
  } catch (err) {
    root.replaceChildren(h('ul', { class: 'staff-list' }, errorState(() => showCase(root, caseId, { back }), err)), back());
    return;
  }
  const decide = h('button', { type: 'button', class: 'btn btn--primary btn--sm' }, icon('check'), h('span', {}, t('gradestaff.office.decide')));
  decide.addEventListener('click', () => openCaseDialog(caseId, { done: () => showCase(root, caseId, { back, decided: true }) }));
  const head = h('div', { class: 'ge-sheet-head' },
    h('div', {}, h('h2', { class: 'section-title' }, pick(c.title)), h('p', { class: 'job__who' }, `${pick(c.typeName)} · ${c.reference}`)),
    caseStatus(c.status));
  const parts = [back(), head, h('dl', { class: 'go-facts' }, caseRows(c).map(([label, value]) => fact(label, value)))];
  if (c.can.decide) parts.push(h('div', { class: 'job__actions' }, decide));
  const sectionId = sectionOfCase(c);
  if (sectionId) {
    try {
      const data = await api(`/grades/sheets/${encodeURIComponent(sectionId)}`);
      const grid = createGrid({ sheet: data.sheet, entries: data.entries, scale: data.scale });
      const checks = data.checks || {};
      const counts = grid.counts();
      parts.push(
        h('section', { class: 'ge-distribution' },
          h('div', { class: 'ge-sheet-head' }, h('h3', { class: 'case-decide__title' }, t('gradestaff.case.sheet')), statusChip(data.sheet.status)),
          h('ul', { class: 'go-checks' },
            stateLine(checks.digestOk === true, t('gradestaff.case.digestOk'), t('gradestaff.case.digestBad')),
            stateLine(checks.sealsOk === true, t('gradestaff.case.sealsOk'), t('gradestaff.case.sealsBad'))),
          checks.digestOk === false ? notice(t('gradestaff.case.digestWarn'), 'bad') : null,
          h('p', { class: 'job__who' }, `${t('gradestaff.case.round', { round: data.sheet.round })} · ${t('gradestaff.case.digest')} ${short(data.currentDigest)}…`)),
        signatureList(data.sheet),
        grid.el,
        h('section', { class: 'ge-distribution' },
          h('h3', { class: 'case-decide__title' }, t('gradestaff.sheet.distribution')),
          distributionBars(counts, letterOrder(scaleList(data.scale), counts), t('gradestaff.sheet.distribution'))));
    } catch {
      parts.push(notice(t(decided || c.status !== 'pending' ? 'gradestaff.case.sheetDone' : 'gradestaff.case.sheetHidden'), 'info'));
    }
  }
  parts.push(h('h3', { class: 'case-decide__title' }, t('workflow.steps')), caseTimeline(c));
  root.replaceChildren(...parts);
}
