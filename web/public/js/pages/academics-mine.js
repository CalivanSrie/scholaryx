import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { emptyState, errorState, skeletons } from '../components/states.js';
import { field, rowCard, termLabel, termOptions, scheduleLines, peopleText, list } from './academics-ui.js';
import { creditsKnown, creditsText } from './academics-courses.js';
import { sectionRow, openRoster } from './academics-sections.js';

const view = { root: null, termId: '' };

export function setUpMine(root) {
  view.root = root;
  load();
}

async function load() {
  view.root.replaceChildren(h('ul', { class: 'staff-list' }, skeletons(3)));
  let data;
  try {
    const qs = view.termId ? `?termId=${encodeURIComponent(view.termId)}` : '';
    data = await api(`/academics/mine${qs}`);
  } catch (err) {
    view.root.replaceChildren(h('ul', { class: 'staff-list' }, errorState(load, err)));
    return;
  }
  view.termId = data.termId;
  const parts = [];
  if (data.terms.length > 1) {
    const termPick = h('select', { class: 'field__input', id: 'ac-mine-term' }, termOptions(data.terms, data.termId, { plain: true }));
    termPick.addEventListener('change', () => { view.termId = termPick.value; load(); });
    parts.push(h('div', { class: 'ac-filters' }, field('ac-mine-term', t('academics.term'), termPick)));
  } else if (data.terms.length === 1) {
    parts.push(h('p', { class: 'ac-term-note' }, termLabel(data.terms[0])));
  }
  if (data.teaching.length) {
    const box = list();
    const outside = new Map((data.outside || []).map((x) => [x.sectionId, x]));
    box.append(...data.teaching.map((s) => {
      const row = sectionRow(s, () => openRoster(s.id), { showTerm: false, showUnit: false });
      const out = outside.get(s.id);
      if (out) row.firstElementChild.append(h('p', { class: 'row-card__sub' }, t('academics.mine.outside', { unit: pick(out.unit), duties: out.duties.map((k) => t(`academics.mine.duty.${k}`)).join(' · ') })));
      return row;
    }));
    parts.push(h('section', { class: 'ac-block', 'aria-labelledby': 'ac-teach-title' },
      h('h2', { class: 'section-title', id: 'ac-teach-title' }, t('academics.mine.teaching')), box));
  }
  if (data.enrolled.length) {
    const box = list();
    box.append(...data.enrolled.map(enrolledRow));
    const counted = data.enrolled.filter((s) => s.status === 'enrolled').map((s) => s.course);
    const credits = counted.reduce((n, c) => n + (Number(c.credits) || 0), 0);
    parts.push(h('section', { class: 'ac-block', 'aria-labelledby': 'ac-enrolled-title' },
      h('div', { class: 'ac-block__head' },
        h('h2', { class: 'section-title', id: 'ac-enrolled-title' }, t('academics.mine.enrolled')),
        counted.length && counted.every(creditsKnown) ? h('p', { class: 'ac-total' }, t('academics.mine.totalCredits', { n: credits })) : null),
      box));
  }
  if (!data.teaching.length && !data.enrolled.length) parts.push(h('ul', { class: 'staff-list' }, emptyState(t(data.terms.length ? 'academics.mine.emptyTerm' : 'academics.mine.empty'))));
  view.root.replaceChildren(...parts);
}

function enrolledRow(s) {
  return rowCard({
    title: `${s.course.code} ${pick(s.course.name)}`,
    tags: [t('academics.sections.sectionNo', { no: s.section }), s.status === 'enrolled' ? '' : t(`academics.enrollment.${s.status}`)],
    sub: [
      [creditsText(s.course), peopleText(s.teachers)].filter(Boolean).join(' · '),
      scheduleLines(s.schedule).join(' · ') || t('academics.sections.noSchedule'),
    ],
  });
}
