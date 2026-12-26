import { api } from '../core/api.js';
import { h, debounce } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { skeletons, emptyState, errorState } from '../components/states.js';
import { distributionBars } from './grade-staff-chart.js';
import { gradeError, filterBar, queryOf, field, notice, fixed } from './grade-staff-common.js';
import { cardTable } from '../components/table-cards.js';

const SHOWN = 30;
const USUAL = ['A', 'B+', 'B', 'C+', 'C', 'D+', 'D', 'F', 'S', 'U', 'I', 'W', 'AU'];

const orderOf = (counts) => [...USUAL.filter((l) => l in counts), ...Object.keys(counts).filter((l) => !USUAL.includes(l)).sort()];

const entriesOf = (counts) => Object.fromEntries(Object.entries(counts || {}).map(([k, v]) => [k, Number(v) || 0]));

const termLabel = (x) => (pick(x.name) ? `${pick(x.name)} (${x.id})` : x.id);

export function setUpReports(root, { scope }) {
  const code = h('input', { class: 'field__input', id: 'go-rep-code', maxlength: 20, autocomplete: 'off' });
  const filters = filterBar(scope, { onChange: () => load() });
  const out = h('div', { class: 'go-report' });
  code.addEventListener('input', debounce(() => load(), 500));
  root.replaceChildren(h('div', { class: 'go-bar' }, filters.el, h('div', { class: 'go-filters' }, field('go-rep-code', t('gradestaff.reports.course'), code))), out);
  let shown = SHOWN;

  function drawSection(s) {
    const counts = entriesOf(s.counts);
    return h('li', { class: 'go-report__item' },
      h('p', { class: 'job__title' }, `${s.courseCode} · ${t('gradestaff.sections.section', { no: s.section })}`),
      h('p', { class: 'job__who' }, `${t('gradestaff.reports.total', { count: s.total })} · ${t('gradestaff.reports.mean', { mean: fixed(s.mean, 2) })}`),
      distributionBars(counts, orderOf(counts), `${s.courseCode} ${s.section}`));
  }

  function draw(data) {
    const all = entriesOf(data.overall && data.overall.counts ? data.overall.counts : data.overall);
    const overall = data.overall || {};
    const term = data.termId ? termLabel({ id: data.termId, name: data.termName }) : '';
    if (!data.sections.length) {
      out.replaceChildren(h('ul', { class: 'staff-list' }, emptyState(term ? t('gradestaff.reports.emptyTerm', { term }) : t('gradestaff.reports.empty'))), otherTerms(data.otherTerms || []));
      return;
    }
    const list = h('ul', { class: 'go-report__list' }, data.sections.slice(0, shown).map(drawSection));
    const parts = [
      term ? h('p', { class: 'job__who' }, t('gradestaff.reports.term', { term })) : null,
      h('section', { class: 'ge-distribution' },
        h('h3', { class: 'case-decide__title' }, t('gradestaff.reports.overall')),
        distributionBars(all, orderOf(all), t('gradestaff.reports.overall')),
        overall.mean != null ? h('p', { class: 'job__who' }, t('gradestaff.reports.mean', { mean: fixed(overall.mean, 2) })) : null),
      list,
    ];
    if (data.sections.length > shown) {
      const more = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('inbox.more'));
      more.addEventListener('click', () => {
        shown += SHOWN;
        draw(data);
      });
      parts.push(h('div', { class: 'inbox-more' }, more));
    }
    out.replaceChildren(...parts.filter(Boolean));
  }

  function otherTerms(list) {
    if (!list.length) return '';
    return h('div', { class: 'job__actions' }, h('span', { class: 'job__who' }, t('gradestaff.reports.otherTerms')), list.map((x) => {
      const go = h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, termLabel(x));
      go.addEventListener('click', () => {
        filters.setTerm(x.id);
        load();
      });
      return go;
    }));
  }

  async function load() {
    shown = SHOWN;
    out.replaceChildren(h('ul', { class: 'staff-list' }, skeletons(2)));
    const f = filters.values();
    try {
      draw(await api(`/grades/reports/distribution${queryOf({ termId: f.termId, unitId: f.unitId, courseCode: code.value.trim() })}`));
    } catch (err) {
      out.replaceChildren(h('ul', { class: 'staff-list' }, errorState(() => load(), err)));
    }
  }

  return { load };
}

function termBlock(term, decimals) {
  const sum = (label, s) => h('tr', { class: 'go-sum' },
    h('th', { scope: 'row', colspan: 2 }, label),
    h('td', { colspan: 2 }, t('gradestaff.student.summary', { register: s.register, earn: s.earn, ca: s.ca, gp: fixed(s.gp, decimals), gpa: fixed(s.gpa, decimals) })));
  return h('section', { class: 'go-term' },
    h('h3', { class: 'case-decide__title' }, pick(term.name) || term.termId),
    h('div', { class: 'table-scroll gs-scroll' }, cardTable(h('table', { class: 'data-table data-table--compact gs-table' },
      h('thead', {}, h('tr', {},
        h('th', { scope: 'col' }, t('gradestaff.student.course')),
        h('th', { scope: 'col' }, t('gradestaff.student.name')),
        h('th', { scope: 'col' }, t('gradestaff.student.credits')),
        h('th', { scope: 'col' }, t('gradestaff.student.letter')))),
      h('tbody', {},
        term.rows.map((r) => h('tr', { class: r.repeat === 'superseded' ? 'go-superseded' : null },
          h('th', { scope: 'row' }, r.courseCode),
          h('td', {}, pick(r.courseName)),
          h('td', { class: 'gs-cell-num' }, String(r.credits)),
          h('td', { class: 'gs-letter' }, r.letter || '—', r.status === 'incomplete' ? h('small', {}, ` ${t('gradestaff.student.incomplete')}`) : null))),
        sum(t('gradestaff.student.thisTerm'), term.term),
        sum(t('gradestaff.student.cumulative'), term.cumulative))))));
}

export function setUpStudent(root, { first }) {
  const q = h('input', { class: 'field__input', id: 'go-stu-q', type: 'search', maxlength: 60, autocomplete: 'off' });
  const results = h('ul', { class: 'go-people' });
  const view = h('div', { class: 'go-student' });
  root.replaceChildren(
    h('div', { class: 'go-bar' }, h('div', { class: 'go-filters' }, field('go-stu-q', t('gradestaff.student.search'), q, t('gradestaff.student.searchHint')))),
    results, view);

  async function open(id) {
    view.replaceChildren(h('ul', { class: 'staff-list' }, skeletons(2)));
    try {
      const data = await api(`/grades/students/${encodeURIComponent(id)}`);
      const decimals = Number(data.decimals) || 2;
      view.replaceChildren(...[
        notice(t('gradestaff.student.logged')),
        data.terms.length ? data.terms.map((term) => termBlock(term, decimals)) : h('ul', { class: 'staff-list' }, emptyState(t('gradestaff.student.empty'))),
        data.overall ? h('p', { class: 'go-overall' }, t('gradestaff.student.overall', { ca: data.overall.ca, gpa: fixed(data.overall.gpa, decimals) })) : null].flat().filter(Boolean));
    } catch (err) {
      view.replaceChildren(h('ul', { class: 'staff-list' }, errorState(() => open(id), err)));
    }
  }

  const search = debounce(async () => {
    const text = q.value.trim();
    if (text.length < 2) {
      results.replaceChildren();
      return;
    }
    try {
      const out = await api(`/grades/students?q=${encodeURIComponent(text)}`);
      results.replaceChildren(...(out.students.length
        ? out.students.map((s) => {
          const b = h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, `${s.name}${s.studentId ? ` (${s.studentId})` : ''}`);
          b.addEventListener('click', () => open(s.id));
          return h('li', {}, b);
        })
        : [emptyState(t('gradestaff.student.none'))]));
    } catch (err) {
      results.replaceChildren(h('li', { class: 'form-error', role: 'alert' }, err.status === 404 || err.status === 403 ? t('gradestaff.student.searchOff') : gradeError(err)));
    }
  }, 400);
  q.addEventListener('input', search);
  if (first) open(first);
  return { open };
}
