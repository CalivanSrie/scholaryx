import { api } from '../core/api.js';
import { h, icon, debounce } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';
import { addImportButton } from '../components/import-panel.js';
import { emptyState, errorState, skeletons } from '../components/states.js';
import {
  PAGE, state, field, input, openForm, rowCard, smallButton, busy, pager, termOptions, unitSelect, unitName, manageable, toolbar, list,
  scheduleLines, meetingText, peopleText, errorFor, fieldText, termClosed, closedNote, saveAfterAsking,
} from './academics-ui.js';
import { bringIntoSight, refused } from '../core/field-errors.js';
import { creditsText } from './academics-courses.js';
import { cardTable } from '../components/table-cards.js';
import { pickSearch } from './pick-search.js';

const MEETING_KINDS = ['C', 'L', 'R', 'S', 'T'];

const STATUSES = ['enrolled', 'waitlisted', 'withdrawn', 'audit'];
const DAYS = [1, 2, 3, 4, 5, 6, 7];
const view = { termId: '', course: '', offset: 0, list: null, pagerSlot: null, termPick: null, add: null, closed: null, seq: 0 };

export const sectionTitle = (s) => `${s.course.code} ${pick(s.course.name)} · ${t('academics.sections.sectionNo', { no: s.section })}`;

export function seatsText(s) {
  return Number.isInteger(s.seats) ? t('academics.sections.seatsOf', { n: s.enrolled, seats: s.seats }) : t('academics.sections.enrolledOf', { n: s.enrolled });
}

export function setUpSections(root) {
  view.termId = state.overview.currentTermId || '';
  view.list = list();
  view.pagerSlot = h('div');
  view.termPick = h('select', { class: 'field__input', id: 'ac-sec-term' }, termOptions(state.overview.terms, view.termId, { any: true }));
  view.termPick.addEventListener('change', () => { view.termId = view.termPick.value; view.offset = 0; drawClosed(); load(); });
  const course = input('ac-sec-course', '', { type: 'search', maxlength: 20, spellcheck: 'false', placeholder: 'CS101' });
  course.addEventListener('input', debounce(() => { view.course = course.value.trim().toUpperCase(); view.offset = 0; load(); }));
  const tools = toolbar();
  view.add = manageable() ? smallButton(t('academics.sections.add'), () => openSection(null), { tone: 'btn--primary', iconName: 'users' }) : null;
  view.closed = closedNote();
  if (view.add) tools.append(view.add);
  drawClosed();
  root.replaceChildren(
    h('div', { class: 'ac-filters' },
      field('ac-sec-term', t('academics.term'), view.termPick),
      field('ac-sec-course', t('academics.sections.courseFilter'), course),
      tools),
    view.closed,
    view.list,
    view.pagerSlot);
  if (manageable()) {
    const named = (key) => (b) => {
      b.querySelector('span').textContent = t(key);
      tools.prepend(b);
    };
    addImportButton({ type: 'enrollments', place: named('academics.sections.importEnrollments'), onDone: load });
    addImportButton({ type: 'sections', place: named('academics.sections.importSections'), onDone: load });
  }
  load();
}

function drawClosed() {
  const closed = manageable() && termClosed(view.termId);
  view.closed.hidden = !closed;
  if (view.add) view.add.hidden = closed;
}

export function sectionsTermsChanged() {
  if (!view.termPick) return;
  if (view.termId && !state.overview.terms.some((x) => x.id === view.termId)) view.termId = '';
  view.termPick.replaceChildren(...termOptions(state.overview.terms, view.termId, { any: true }));
  drawClosed();
  load();
}

async function load() {
  const seq = ++view.seq;
  view.list.replaceChildren(...skeletons(3));
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(view.offset) });
  if (view.termId) qs.set('termId', view.termId);
  if (view.course) qs.set('courseCode', view.course);
  try {
    const { sections, more } = await api(`/academics/sections?${qs}`);
    if (seq !== view.seq) return;
    view.list.replaceChildren(...(sections.length ? sections.map((s) => sectionRow(s, () => openRoster(s.id, load), { showTerm: !view.termId })) : [emptyState(t('academics.sections.empty'))]));
    view.pagerSlot.replaceChildren(...[pager({ offset: view.offset, more, count: sections.length, onPage: (o) => { view.offset = o; load(); } })].filter(Boolean));
  } catch (err) {
    if (seq === view.seq) view.list.replaceChildren(errorState(load, err));
  }
}

export function sectionRow(s, onOpen, { showTerm = true, showUnit = true } = {}) {
  return rowCard({
    title: sectionTitle(s),
    onOpen,
    tags: [showTerm ? s.termId : ''],
    sub: [
      [creditsText(s.course), peopleText(s.teachers) || t('academics.sections.noTeacher')].filter(Boolean).join(' · '),
      scheduleLines(s.schedule).join(' · ') || t('academics.sections.noSchedule'),
      showUnit ? `${seatsText(s)} · ${unitName(s.unitId)}` : seatsText(s),
    ],
    actions: [smallButton(t('academics.sections.students'), onOpen, { iconName: 'users' })],
  });
}

export async function openRoster(id, onChange = () => {}) {
  const body = h('div', { class: 'ac-roster' }, h('div', { class: 'skeleton ac-skeleton', 'aria-hidden': 'true' }));
  const close = h('button', { type: 'button', class: 'btn btn--outline' }, t('academics.close'));
  const dialog = h('dialog', { class: 'sheet ac-sheet ac-sheet--wide', 'aria-labelledby': 'ac-roster-title' },
    h('div', { class: 'sheet__body' },
      h('h2', { class: 'sheet__title', id: 'ac-roster-title' }, t('academics.sections.students')),
      body,
      h('div', { class: 'sheet__actions' }, close)));
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  const draw = async () => {
    let data;
    try {
      data = await api(`/academics/sections/${encodeURIComponent(id)}`);
    } catch (err) {
      body.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, errorFor(err)));
      return;
    }
    const { section: s, students } = data;
    const canManage = data.canManage && !data.termClosed;
    const refusal = h('p', { class: 'form-error', role: 'alert', hidden: true });
    dialog.querySelector('#ac-roster-title').textContent = sectionTitle(s);
    const facts = h('dl', { class: 'ac-facts' },
      fact(t('academics.term'), s.termId),
      fact(t('academics.sections.teachers'), peopleText(s.teachers) || t('academics.sections.noTeacher')),
      fact(t('academics.sections.schedule'), scheduleLines(s.schedule).join(' · ') || t('academics.sections.noSchedule')),
      fact(t('academics.sections.seats'), seatsText(s)),
      state.overview ? fact(t('academics.unit'), unitName(s.unitId)) : null);
    const tools = [];
    if (canManage) {
      tools.push(smallButton(t('academics.edit'), () => openSection(s, async () => { await draw(); onChange(); })));
      tools.push(smallButton(t('academics.delete'), (b) => removeSection(s, b, refusal, () => { dialog.close(); onChange(); }), { tone: 'btn--danger-soft' }));
    }
    const rows = students.length
      ? h('div', { class: 'table-scroll ac-table-wrap', tabindex: '0' }, cardTable(h('table', { class: 'data-table ac-table' },
        h('thead', {}, h('tr', {},
          h('th', { scope: 'col' }, t('academics.sections.studentId')),
          h('th', { scope: 'col' }, t('academics.sections.name')),
          h('th', { scope: 'col' }, t('academics.sections.status')),
          canManage ? h('th', { scope: 'col' }, h('span', { class: 'visually-hidden' }, t('academics.actions'))) : null)),
        h('tbody', {}, students.map((p) => h('tr', {},
          h('td', {}, p.studentId || '–'),
          h('td', {}, p.name),
          h('td', {}, canManage ? statusPicker(s, p, draw, onChange) : t(`academics.enrollment.${p.status}`)),
          canManage ? h('td', {}, smallButton(t('academics.remove'), (b) => removeStudent(s, p, b, draw, onChange), { tone: 'btn--danger-soft' })) : null))))))
      : h('p', { class: 'field__hint' }, t('academics.sections.noStudents'));
    body.replaceChildren(...[
      data.canManage && data.termClosed ? closedNote() : null,
      facts,
      tools.length ? h('div', { class: 'ac-toolbar' }, tools) : null,
      refusal,
      h('h3', { class: 'ac-group__title' }, t('academics.sections.rosterCount', { n: students.length })),
      canManage ? addStudentForm(s, draw, onChange) : null,
      rows].filter(Boolean));
  };
  await draw();
}

const fact = (label, value) => h('div', { class: 'ac-facts__item' }, h('dt', {}, label), h('dd', {}, value));

function statusPicker(s, p, draw, onChange) {
  const sel = h('select', { class: 'field__input ac-status', 'aria-label': t('academics.sections.statusOf', { name: p.name }) },
    STATUSES.map((v) => h('option', { value: v, selected: v === p.status }, t(`academics.enrollment.${v}`))));
  sel.addEventListener('change', async () => {
    const status = sel.value;
    if (status === 'withdrawn') {
      const sure = await confirmBox(t('academics.sections.withdrawConfirm', { name: p.name, section: sectionTitle(s) }), { danger: true, title: t('academics.sections.withdrawTitle'), confirmLabel: t('academics.sections.withdraw') });
      if (!sure) {
        sel.value = p.status;
        sel.focus();
        return;
      }
    }
    await busy(sel, async () => {
      try {
        await api(`/academics/sections/${encodeURIComponent(s.id)}/enrollments`, { method: 'POST', body: { studentId: p.studentId, status } });
        toast(t('academics.saved'));
      } finally {
        await draw();
        onChange();
      }
    });
  });
  return sel;
}

function addStudentForm(s, draw, onChange) {
  const id = input('ac-add-student', '', { maxlength: 80, spellcheck: 'false', placeholder: t('academics.sections.studentIdHint') });
  const status = h('select', { class: 'field__input', id: 'ac-add-status' }, STATUSES.map((v) => h('option', { value: v }, t(`academics.enrollment.${v}`))));
  const add = h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, t('academics.sections.addStudent'));
  const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const form = h('form', { class: 'ac-add', novalidate: true },
    field('ac-add-student', t('academics.sections.studentId'), id),
    field('ac-add-status', t('academics.sections.status'), status),
    h('div', { class: 'ac-add__end' }, add),
    error);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.hidden = true;
    add.setAttribute('aria-busy', 'true');
    try {
      await api(`/academics/sections/${encodeURIComponent(s.id)}/enrollments`, { method: 'POST', body: { studentId: id.value.trim(), status: status.value } });
      toast(t('academics.saved'));
      await draw();
      onChange();
    } catch (err) {
      error.textContent = err && err.code === 'invalid_fields' ? Object.values(err.data.fields || {}).map(fieldText).join(' ') : errorFor(err);
      error.hidden = false;
    } finally {
      add.removeAttribute('aria-busy');
    }
  });
  return form;
}

async function removeStudent(s, p, button, draw, onChange) {
  if (!(await confirmBox(t('academics.sections.removeConfirm', { name: p.name }), { danger: true, confirmLabel: t('academics.remove') }))) return;
  await busy(button, async () => {
    await api(`/academics/sections/${encodeURIComponent(s.id)}/enrollments/${encodeURIComponent(p.userId)}/delete`, { method: 'POST', body: {} });
    toast(t('academics.deleted'));
    await draw();
    onChange();
  });
}

async function removeSection(s, button, note, done) {
  if (!(await confirmBox(t('academics.sections.deleteConfirm', { name: sectionTitle(s) }), { danger: true, confirmLabel: t('academics.delete') }))) return;
  note.hidden = true;
  await busy(button, async () => {
    try {
      await withProof((proof) => api(`/academics/sections/${encodeURIComponent(s.id)}/delete`, { method: 'POST', body: { ...proof } }));
    } catch (err) {
      if (!err || err.code !== 'section_in_use') throw err;
      note.textContent = errorFor(err);
      note.hidden = false;
      bringIntoSight(note);
      return;
    }
    toast(t('academics.deleted'));
    done();
  });
}

function meetingEditor(initial) {
  const box = h('div', { class: 'ac-rows' });
  const rows = [];
  let n = 0;
  const add = (m = {}) => {
    const i = n++;
    const day = h('select', { class: 'field__input', id: `ac-m-${i}-day` }, DAYS.map((d) => h('option', { value: d, selected: d === (m.day || 1) }, t(`academics.day.${d}`))));
    const start = input(`ac-m-${i}-start`, m.start || '', { type: 'time' });
    const end = input(`ac-m-${i}-end`, m.end || '', { type: 'time' });
    const room = input(`ac-m-${i}-room`, m.room || '', { maxlength: 40 });
    const kind = h('select', { class: 'field__input', id: `ac-m-${i}-kind` }, [h('option', { value: '' }, '–'), ...MEETING_KINDS.map((k) => h('option', { value: k, selected: k === m.kind }, t(`classtime.kind.${k}`)))]);
    const campus = h('select', { class: 'field__input', id: `ac-m-${i}-campus` }, [h('option', { value: '' }, '–'), ...state.units.filter((u) => u.kind === 'campus').map((u) => h('option', { value: u.id, selected: u.id === m.campusId }, pick(u.name) || u.code))]);
    const building = input(`ac-m-${i}-building`, m.building || '', { maxlength: 40 });
    const roomType = input(`ac-m-${i}-roomtype`, m.roomType || '', { maxlength: 40 });
    const remove = h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm' }, icon('trash'), h('span', {}, t('academics.remove')));
    const el = h('fieldset', { class: 'ac-subrow ac-subrow--meeting' },
      h('legend', { class: 'visually-hidden' }, t('academics.sections.meeting')),
      field(`ac-m-${i}-day`, t('academics.sections.day'), day),
      field(`ac-m-${i}-start`, t('academics.sections.start'), start),
      field(`ac-m-${i}-end`, t('academics.sections.end'), end),
      field(`ac-m-${i}-room`, t('academics.sections.room'), room),
      field(`ac-m-${i}-kind`, t('classtime.form.kind'), kind),
      field(`ac-m-${i}-campus`, t('classtime.form.campus'), campus),
      field(`ac-m-${i}-building`, t('classtime.form.building'), building),
      field(`ac-m-${i}-roomtype`, t('classtime.form.roomType'), roomType),
      h('div', { class: 'ac-subrow__end' }, remove));
    const entry = { el, value: () => ({ day: Number(day.value), start: start.value, end: end.value, room: room.value.trim(), kind: kind.value, campusId: campus.value, building: building.value.trim(), roomType: roomType.value.trim() }) };
    remove.addEventListener('click', () => { rows.splice(rows.indexOf(entry), 1); el.remove(); });
    rows.push(entry);
    box.append(el);
  };
  (initial || []).forEach(add);
  const more = smallButton(t('academics.sections.addMeeting'), () => add(), { iconName: 'clock' });
  return {
    node: h('div', { class: 'ac-form-wide ac-group', id: 'ac-sec-schedule' }, h('h3', { class: 'ac-group__title' }, t('academics.sections.schedule')), box, more,
      h('p', { class: 'field__error', id: 'ac-sec-schedule-error', hidden: true })),
    value: () => rows.map((r) => r.value()),
  };
}

function clashText(c) {
  const what = [
    c.rooms.length ? t('academics.sections.clashRoom', { list: c.rooms.join(', ') }) : '',
    c.teachers.length ? t('academics.sections.clashTeacher', { list: c.teachers.join(', ') }) : '',
  ].filter(Boolean).join(' · ');
  return `• ${c.courseCode} ${t('academics.sections.sectionNo', { no: c.section })} ${c.times.map(meetingText).join(', ')} (${what})`;
}

function openSection(s, done = load) {
  const isNew = !s;
  const terms = isNew ? state.overview.terms.filter((x) => x.status !== 'closed') : state.overview.terms;
  const term = h('select', { class: 'field__input', id: 'ac-sf-term', disabled: !isNew }, termOptions(terms, s ? s.termId : view.termId || state.overview.currentTermId));
  const code = input('ac-sf-course', s ? s.courseCode : '', { maxlength: 20, spellcheck: 'false', disabled: !isNew });
  const no = input('ac-sf-no', s ? s.section : '', { maxlength: 10, spellcheck: 'false', disabled: !isNew, placeholder: '01' });
  const teachers = input('ac-sf-teachers', s ? s.teachers.map((x) => x.studentId).filter(Boolean).join(', ') : '', { maxlength: 800, spellcheck: 'false' });
  const seats = input('ac-sf-seats', s && Number.isInteger(s.seats) ? s.seats : '', { type: 'number', inputmode: 'numeric', min: 0, max: 100000, step: 1 });
  const unit = unitSelect('ac-sf-unit', s ? s.unitId : '', { emptyLabel: isNew ? t('academics.sections.courseUnit') : '' });
  const meetings = meetingEditor(s ? s.schedule : [{}]);
  const finder = pickSearch({
    id: 'ac-sf-find-teacher',
    label: t('academics.sections.findTeacher'),
    search: async (q) => (await api(`/academics/teachers?q=${encodeURIComponent(q)}`)).teachers,
    text: (x) => `${x.name} · ${x.login}`,
    onPick: (x) => {
      const listed = teachers.value.split(/[\s,;]+/).filter(Boolean);
      if (!listed.includes(x.login)) teachers.value = [...listed, x.login].join(', ');
      teachers.dispatchEvent(new Event('input'));
    },
  });
  openForm({
    title: isNew ? t('academics.sections.add') : t('academics.sections.edit', { name: sectionTitle(s) }),
    wide: true,
    fields: [
      field('ac-sf-term', t('academics.term'), term),
      field('ac-sf-course', t('academics.courses.code'), code),
      field('ac-sf-no', t('academics.sections.section'), no),
      field('ac-sf-seats', t('academics.sections.seats'), seats, t('academics.sections.seatsHint')),
      field('ac-sf-teachers', t('academics.sections.teachers'), teachers, t('academics.sections.teachersHint')),
      finder,
      field('ac-sf-unit', t('academics.unit'), unit, isNew ? t('academics.sections.unitHint') : ''),
      meetings.node,
    ],
    errorMap: { termId: 'ac-sf-term', courseCode: 'ac-sf-course', section: 'ac-sf-no', seats: 'ac-sf-seats', teachers: 'ac-sf-teachers', unitId: 'ac-sf-unit', schedule: 'ac-sec-schedule' },
    onSubmit: async () => {
      const filled = meetings.value().filter((m) => m.start || m.end || m.room);
      if (filled.some((m) => !m.start || !m.end)) throw refused({ schedule: 'meeting_times' });
      if (filled.some((m) => m.start >= m.end)) throw refused({ schedule: 'end_before_start' });
      const body = {
        teachers: teachers.value.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean),
        seats: seats.value === '' ? null : Number(seats.value),
        unitId: unit.value,
        schedule: filled,
      };
      const place = isNew ? { termId: term.value, courseCode: code.value.trim().toUpperCase(), section: no.value.trim() } : {};
      await saveAfterAsking((extra) => api(`/academics/sections${isNew ? '' : `/${encodeURIComponent(s.id)}`}`, { method: 'POST', body: { ...body, ...place, ...extra } }), 'section_clash', (found) => ({
        message: t('academics.sections.clashConfirm', { list: found.map(clashText).join('\n') }),
        confirmLabel: t('academics.sections.clashAnyway'),
        answer: { confirmClash: found.map((c) => c.sectionId) },
      }));
      toast(t('academics.saved'));
      await done();
    },
  });
}
