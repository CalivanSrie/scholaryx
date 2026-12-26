import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick, getLang } from '../core/i18n.js';
import { table, field, input, select, card, button, errorLine, notice } from './registry-ui.js';
import { nothingHere } from '../components/states.js';

const PAGE = 50;
const state = { filters: null, query: {}, offset: 0, sort: 'studentId' };
const statusText = (r) => {
  const name = r.statusName ? pick(r.statusName) : '';
  return !r.status ? '-' : !name ? r.status : /^\d/.test(r.status) ? `${r.status} ${name}` : name;
};

start(async () => {
  const { me } = await boot({ page: 'class-lists', titleKey: 'classlists.pageTitle' });
  const root = $('#cl-root');
  const rights = (me && me.classLists) || {};
  if (!rights.own && !rights.staff) {
    root.replaceChildren(nothingHere());
    return;
  }
  try {
    state.filters = await api('/class-lists/filters');
  } catch (err) {
    root.replaceChildren(errorLine(err, () => location.reload()));
    return;
  }
  root.replaceChildren(state.filters.role === 'staff' ? staffForm() : studentHead(), h('div', { id: 'cl-list', 'aria-live': 'polite' }));
  await load();
});

function studentHead() {
  const f = state.filters;
  const name = f.curriculum.name ? `${f.curriculum.code} : ${pick(f.curriculum.name)}` : f.curriculum.code;
  return card(t('classlists.myCohort'), h('p', {}, t('classlists.cohortLine', { curriculum: name, year: String(f.admissionYear + (getLang() === 'th' ? 543 : 0)) })), notice(t('classlists.studentNote')));
}

function staffForm() {
  const f = state.filters;
  const any = { value: '', label: t('classlists.any') };
  const opts = (list, label) => [any, ...list.map((x) => ({ value: x.id || x.key, label: label(x) }))];
  const controls = {
    campusId: select(opts(f.campuses, (x) => pick(x.name))),
    level: select(opts(f.levels, (x) => pick(x.name))),
    programType: select(opts(f.programTypes, (x) => pick(x.name))),
    facultyId: select(opts(f.faculties, (x) => pick(x.name))),
    curriculumId: select(opts(f.curricula, (x) => `${x.code} : ${pick(x.name)}`)),
    majorId: input({ maxlength: '60' }),
    admissionYear: select([any, ...f.years.map((y) => ({ value: String(y), label: String(getLang() === 'th' ? y + 543 : y) }))]),
  };
  const part = (keys) => keys.map((k) => field(t(`classlists.filter.${k}`), controls[k]));
  const form = h('form', { class: 'rg-form', novalidate: true },
    ...part(['facultyId', 'curriculumId', 'admissionYear']),
    h('details', { class: 'fold cl-more' }, h('summary', {}, t('classlists.moreFilters')), h('div', { class: 'fold__body rg-form' }, ...part(['campusId', 'level', 'programType', 'majorId']))),
    h('div', { class: 'rg-actions' },
      h('button', { type: 'submit', class: 'btn btn--outline btn--sm' }, t('classlists.show')),
      button(t('classlists.exportXlsx'), () => download('xlsx')),
      button(t('classlists.exportDocx'), () => download('docx'))));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    state.query = Object.fromEntries(Object.entries(controls).map(([k, c]) => [k, c.value.trim()]).filter(([, v]) => v));
    state.offset = 0;
    load();
  });
  return card(t('classlists.filters'), form);
}

const params = (extra = {}) => new URLSearchParams({ ...state.query, sort: state.sort, ...extra }).toString();

function download(kind) {
  const a = h('a', { href: `/api/class-lists/export.${kind}?${params({ lang: getLang() === 'en' ? 'en' : 'th' })}`, download: '' });
  document.body.append(a);
  a.click();
  a.remove();
}

async function load() {
  const box = $('#cl-list');
  let data;
  try {
    data = await api(`/class-lists?${params({ limit: PAGE, offset: state.offset })}`);
  } catch (err) {
    box.replaceChildren(errorLine(err, load));
    return;
  }
  const staff = data.role === 'staff';
  const sortBtn = h('button', { type: 'button', class: 'rg-sort', 'aria-pressed': String(state.sort === 'studentId') }, t('classlists.col.studentId'));
  sortBtn.addEventListener('click', () => {
    state.sort = state.sort === 'studentId' ? 'name' : 'studentId';
    load();
  });
  const head = [t('classlists.col.seq'), sortBtn, t('classlists.col.name'), ...(staff ? [t('classlists.col.status')] : []), t('classlists.col.group')];
  const rows = data.items.map((r) => [String(r.seq), r.studentId, pick(r.name), ...(staff ? [statusText(r)] : []), r.cohortGroup || '-']);
  const pager = h('div', { class: 'rg-actions' },
    h('span', { class: 'rg-muted' }, t('classlists.total', { n: String(data.total) })),
    state.offset > 0 ? button(t('classlists.prev'), () => { state.offset = Math.max(0, state.offset - PAGE); return load(); }) : null,
    state.offset + PAGE < data.total ? button(t('classlists.next'), () => { state.offset += PAGE; return load(); }) : null);
  box.replaceChildren(data.items.length ? table(head, rows) : notice(t('classlists.empty')), pager);
}
