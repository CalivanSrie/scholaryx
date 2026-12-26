import { api } from '../core/api.js';
import { h, icon, debounce } from '../core/dom.js';
import { t, pick, requiredLanguage } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { addImportButton } from '../components/import-panel.js';
import { emptyState, errorState, skeletons } from '../components/states.js';
import { refused } from '../core/field-errors.js';
import {
  PAGE, field, input, pairFields, openForm, rowCard, smallButton, pager, unitSelect, unitName, canManageUnit, manageable, toolbar, list, saveAfterAsking,
} from './academics-ui.js';

const view = { q: '', active: '', offset: 0, list: null, pagerSlot: null, seq: 0 };

export const creditsKnown = (c) => Boolean(c && (Number(c.credits) > 0 || c.creditPattern));
export const creditsText = (c) => (c.creditPattern || (Number(c.credits) > 0 ? t('academics.courses.credits', { n: c.credits }) : ''));

export function setUpCourses(root) {
  view.list = list();
  view.pagerSlot = h('div');
  const search = h('input', { type: 'search', id: 'ac-course-q', maxlength: 80, autocomplete: 'off', placeholder: t('academics.courses.search') });
  search.addEventListener('input', debounce(() => { view.q = search.value.trim(); view.offset = 0; load(); }));
  const active = h('select', { class: 'field__input', id: 'ac-course-active' },
    ['', 'true', 'false'].map((v) => h('option', { value: v }, t(`academics.courses.show.${v || 'all'}`))));
  active.addEventListener('change', () => { view.active = active.value; view.offset = 0; load(); });
  const tools = toolbar();
  if (manageable()) tools.append(smallButton(t('academics.courses.add'), () => openCourse(null), { tone: 'btn--primary', iconName: 'book' }));
  root.replaceChildren(
    h('div', { class: 'ac-filters' },
      h('label', { class: 'search ac-search' }, icon('search'), h('span', { class: 'visually-hidden' }, t('academics.courses.search')), search),
      field('ac-course-active', t('academics.courses.showLabel'), active),
      tools),
    view.list,
    view.pagerSlot);
  if (manageable()) addImportButton({ type: 'courses', place: (b) => tools.prepend(b), onDone: load });
  load();
}

async function load() {
  const seq = ++view.seq;
  view.list.replaceChildren(...skeletons(3));
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(view.offset) });
  if (view.q) qs.set('q', view.q);
  if (view.active) qs.set('active', view.active);
  try {
    const { courses, more } = await api(`/academics/courses?${qs}`);
    if (seq !== view.seq) return;
    view.list.replaceChildren(...(courses.length ? courses.map(row) : [emptyState(t(view.q ? 'academics.courses.noMatch' : 'academics.courses.empty'))]));
    view.pagerSlot.replaceChildren(...[pager({ offset: view.offset, more, count: courses.length, onPage: (o) => { view.offset = o; load(); } })].filter(Boolean));
  } catch (err) {
    if (seq === view.seq) view.list.replaceChildren(errorState(load, err));
  }
}

function row(c) {
  const actions = canManageUnit(c.unitId) ? [smallButton(t('academics.edit'), () => openCourse(c))] : [];
  return rowCard({
    title: `${c.code} ${pick(c.name)}`,
    tags: [c.active === false ? t('academics.courses.inactive') : ''],
    sub: [
      [creditsText(c), unitName(c.unitId)].filter(Boolean).join(' · '),
      c.prerequisites && c.prerequisites.length ? t('academics.courses.prerequisitesList', { list: c.prerequisites.join(', ') }) : '',
    ],
    actions,
  });
}

function openCourse(c) {
  const isNew = !c;
  const code = input('ac-course-code', c && c.code, { maxlength: 20, spellcheck: 'false', disabled: !isNew });
  const name = pairFields('ac-course-name', c && c.name, t('academics.name'));
  const credits = input('ac-course-credits', c ? c.credits : '', { type: 'number', inputmode: 'decimal', min: 0, max: 99, step: 0.5 });
  const pattern = input('ac-course-pattern', c && c.creditPattern, { maxlength: 20, spellcheck: 'false', placeholder: '3(2-2-5)' });
  const unit = unitSelect('ac-course-unit', c ? c.unitId : '');
  const prereq = input('ac-course-prereq', c ? (c.prerequisites || []).join(', ') : '', { maxlength: 400, spellcheck: 'false' });
  const description = pairFields('ac-course-desc', c && c.description, t('academics.courses.description'), { max: 2000, area: true, need: 'optional' });
  const active = h('input', { type: 'checkbox', id: 'ac-course-on', checked: !c || c.active !== false });
  openForm({
    title: isNew ? t('academics.courses.add') : t('academics.courses.edit', { code: c.code }),
    wide: true,
    fields: [
      field('ac-course-code', t('academics.courses.code'), code, t('academics.courses.codeHint')),
      field('ac-course-unit', t('academics.unit'), unit),
      ...name.nodes,
      field('ac-course-credits', t('academics.courses.creditsLabel'), credits),
      field('ac-course-pattern', t('academics.courses.pattern'), pattern, t('academics.courses.patternHint')),
      field('ac-course-prereq', t('academics.courses.prerequisites'), prereq, t('academics.courses.prerequisitesHint')),
      ...description.nodes,
      h('label', { class: 'check ac-form-wide' }, active, h('span', {}, t('academics.courses.activeLabel'))),
    ],
    errorMap: { code: 'ac-course-code', name: `ac-course-name-${requiredLanguage()}`, credits: 'ac-course-credits', creditPattern: 'ac-course-pattern', unitId: 'ac-course-unit', prerequisites: 'ac-course-prereq', description: `ac-course-desc-${requiredLanguage()}` },
    onSubmit: async () => {
      if (credits.value === '') throw refused({ credits: 'required' });
      const body = {
        name: name.value(), credits: Number(credits.value), creditPattern: pattern.value.trim(), unitId: unit.value,
        prerequisites: prereq.value.split(/[\s,;]+/).map((x) => x.trim().toUpperCase()).filter(Boolean), description: description.value(), active: active.checked,
      };
      if (isNew) await api('/academics/courses', { method: 'POST', body: { ...body, code: code.value.trim().toUpperCase() } });
      else {
        await saveAfterAsking((extra) => api(`/academics/courses/${encodeURIComponent(c.code)}`, { method: 'POST', body: { ...body, ...extra } }), 'course_has_sections', (found) => ({
          message: t('academics.courses.closeConfirm', { code: c.code, n: found.sections, terms: found.terms.join(', ') }),
          confirmLabel: t('academics.courses.closeAnyway'),
          answer: { confirmSections: found.sections },
        }));
      }
      toast(t('academics.saved'));
      await load();
    },
  });
}
