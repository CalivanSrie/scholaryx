import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { formatDate } from '../core/format.js';
import { table } from './office-tabs.js';

const P = 'xo';

export function conflictRows(list, slots) {
  const name = (id) => {
    const s = slots.find((x) => x.id === id);
    return s ? `${s.courseCode || ''} ${t(`exams.kind.${s.kind}`)}` : id;
  };
  const who = (c) => c.who || (c.room ? [c.building, c.room].filter(Boolean).join(' ') : c.date ? formatDate(c.date) : '');
  return list.map((c) => [t(`exams.conflict.${c.code}`), (c.slotIds || []).map(name).join(' / '), who(c), c.students !== undefined ? `${c.students} / ${c.capacity}` : c.count !== undefined ? String(c.count) : c.minutes !== undefined ? String(c.minutes) : '']);
}

export function conflictTables(data, slots) {
  const cols = [t('exams.col.problem'), t('exams.col.slots'), t('exams.col.who'), t('exams.col.detail')];
  return [
    h('h2', { class: data.blocking.length ? 'xo-title xo-blocking' : 'xo-title' }, t('exams.blocking', { n: data.blocking.length })),
    data.blocking.length ? table(P, cols, conflictRows(data.blocking, slots)) : h('p', { class: 'xo-message' }, t('exams.noneBlocking')),
    h('h2', { class: 'xo-title' }, t('exams.warnings', { n: data.warnings.length })),
    data.warnings.length ? table(P, cols, conflictRows(data.warnings, slots)) : h('p', { class: 'xo-message' }, t('exams.noneWarnings')),
  ];
}

export function setUpConflicts(state) {
  return async function load(box) {
    if (!state.termId) {
      const office = await api('/exams/office');
      state.termId = office.termId || '';
      state.items = office.items;
    }
    if (!state.termId) {
      box.replaceChildren(h('p', { class: 'xo-message' }, t('exams.pickTerm')));
      return;
    }
    const data = await api(`/exams/conflicts?termId=${encodeURIComponent(state.termId)}`);
    box.replaceChildren(...conflictTables(data, state.items || []));
  };
}
