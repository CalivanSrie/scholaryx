import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDate } from '../core/format.js';
import { errorText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';
import { selectAllBox } from '../components/select-all.js';
import { table, field, say, failed } from './office-tabs.js';
import { loadTerms, termPicker, termsNote } from './academics-ui.js';
import { showRefusal, refused } from '../core/field-errors.js';
import { pickSearch, sectionChoice } from './pick-search.js';

const P = 'xo';
const SECTION = /^[A-Za-z0-9|_.:-]{1,80}$/;

function roomRow(r = {}) {
  const room = h('input', { type: 'text', maxlength: '40', value: r.room || '', required: true });
  const building = h('input', { type: 'text', maxlength: '40', value: r.building || '' });
  const capacity = h('input', { type: 'number', min: '1', max: '2000', step: '1', value: r.capacity ? String(r.capacity) : '', required: true });
  const assist = h('input', { type: 'checkbox', checked: r.assist === true });
  const row = h('div', { class: 'xo-room' }, field(t('exams.room'), room), field(t('exams.building'), building), field(t('exams.capacity'), capacity),
    h('label', { class: 'xo-room__assist' }, assist, h('span', {}, t('exams.assistRoom'))));
  row.read = () => ({ room: room.value.trim(), building: building.value.trim(), campusId: r.campusId || '', capacity: Number(capacity.value), assist: assist.checked });
  return row;
}

export function slotForm(slot, onSaved, termId = '') {
  const sectionId = h('input', { type: 'text', maxlength: '80', value: slot ? slot.sectionId : '', required: true, disabled: Boolean(slot), placeholder: termId ? `${termId}|CS101|01` : '' });
  const finder = slot ? '' : pickSearch({
    id: 'xo-find-section',
    label: t('pick.findSection'),
    search: async (q) => (await api(`/exams/sections?termId=${encodeURIComponent(termId)}&q=${encodeURIComponent(q)}`)).items,
    text: sectionChoice,
    onPick: (s) => {
      sectionId.value = s.sectionId;
      sectionId.dispatchEvent(new Event('input'));
    },
  });
  const kind = h('select', { disabled: Boolean(slot) }, ...['midterm', 'final', 'makeup'].map((k) => h('option', { value: k, selected: slot && slot.kind === k }, t(`exams.kind.${k}`))));
  const date = h('input', { type: 'date', value: slot && slot.date ? slot.date : '' });
  const start = h('input', { type: 'time', value: slot && slot.start ? slot.start : '' });
  const end = h('input', { type: 'time', value: slot && slot.end ? slot.end : '' });
  const noteEn = h('input', { type: 'text', maxlength: '300', value: slot ? slot.note.en || '' : '' });
  const noteTh = h('input', { type: 'text', maxlength: '300', value: slot ? slot.note.th || '' : '' });
  const rooms = h('div', { class: 'xo-rooms' }, ...((slot && slot.rooms.length ? slot.rooms : [{}]).map(roomRow)));
  const more = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('exams.addRoom'));
  more.addEventListener('click', () => { if (rooms.children.length < 10) rooms.append(roomRow()); });
  const error = h('p', { class: 'xo-message', role: 'alert', hidden: true });
  const form = h('form', { class: 'xo-form' },
    finder, field(t('exams.col.sectionId'), sectionId), field(t('exams.col.kind'), kind), field(t('exams.date'), date), h('div', { class: 'xo-pair' }, field(t('exams.start'), start), field(t('exams.end'), end)),
    h('fieldset', {}, h('legend', {}, t('exams.rooms')), rooms, more),
    field(t('exams.noteEn'), noteEn), field(t('exams.noteTh'), noteTh), error,
    h('div', { class: 'sheet__actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('exams.save'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const body = {
      date: date.value || null, start: start.value || null, end: end.value || null, rooms: [...rooms.children].map((r) => r.read()).filter((r) => r.room),
      note: { en: noteEn.value.trim(), th: noteTh.value.trim() },
    };
    const inputs = { sectionId, kind, date, start, end };
    try {
      if (slot) await api(`/exams/slots/${encodeURIComponent(slot.id)}`, { method: 'PUT', body: { ...body, version: slot.version } });
      else {
        if (!SECTION.test(sectionId.value.trim())) throw refused({ sectionId: sectionId.value.trim() ? 'invalid' : 'required' });
        await api('/exams/slots', { method: 'POST', body: { ...body, sectionId: sectionId.value.trim(), kind: kind.value } });
      }
      onSaved();
    } catch (err) {
      showRefusal({ inputs, err, box: error });
    }
  });
  return form;
}

function openDialog(title, content) {
  const own = content.querySelector('.sheet__actions');
  const close = h('button', { type: 'button', class: 'btn btn--outline' }, t(own ? 'common.cancel' : 'common.close'));
  if (own) own.prepend(close);
  const dialog = h('dialog', { class: 'sheet', 'aria-label': title }, h('div', { class: 'sheet__body' }, h('h2', { class: 'sheet__title' }, title), content, own ? '' : h('div', { class: 'sheet__actions' }, close)));
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

async function showSeats(slot) {
  try {
    const data = await api(`/exams/slots/${encodeURIComponent(slot.id)}/seats`);
    openDialog(t('exams.seats'), data.seats.length
      ? table(P, [t('exams.col.studentId'), t('exams.col.name'), t('exams.room'), t('exams.seat'), t('exams.extra')], data.seats.map((s) => [s.studentId, s.name, s.room, s.seat, s.extraMinutes ? String(s.extraMinutes) : '']))
      : h('p', {}, t('exams.noSeats')));
  } catch (err) {
    failed(P, err);
  }
}

export function setUpSlots(state) {
  return async function load(box) {
    const termId = state.termId;
    const data = await api(`/exams/office${termId ? `?termId=${encodeURIComponent(termId)}` : ''}`);
    state.termId = data.termId;
    state.items = data.items;
    const { terms, failed: noTerms } = await loadTerms();
    const term = termPicker('xo-term', terms, data.termId || '');
    const go = h('button', { type: 'button', class: 'btn btn--outline' }, t('exams.show'));
    go.addEventListener('click', () => { state.termId = term.value.trim(); load(box); });
    const add = h('button', { type: 'button', class: 'btn btn--primary' }, t('exams.newSlot'));
    add.addEventListener('click', () => {
      const d = openDialog(t('exams.newSlot'), slotForm(null, () => { d.close(); load(box); }, data.termId || ''));
    });
    const boxes = [];
    const rows = data.items.map((s) => {
      const pickBox = h('input', { type: 'checkbox', 'aria-label': t('exams.pick'), disabled: s.status !== 'draft' || Boolean(s.batchId) });
      pickBox.checked = state.picked.has(s.id);
      boxes.push(pickBox);
      pickBox.addEventListener('change', () => (pickBox.checked ? state.picked.add(s.id) : state.picked.delete(s.id)));
      const edit = h('button', { type: 'button', class: 'btn btn--outline btn--sm', disabled: !s.canEdit || s.status === 'cancelled' }, t('exams.edit'));
      edit.addEventListener('click', () => {
        const d = openDialog(t('exams.edit'), slotForm(s, () => { d.close(); load(box); }));
      });
      const cancel = h('button', { type: 'button', class: 'btn btn--outline btn--sm', disabled: !s.canEdit || s.status === 'cancelled' }, t('exams.cancel'));
      cancel.addEventListener('click', async () => {
        const name = [`${s.courseCode || ''} ${s.section || ''}`.trim(), pick(s.courseName) || '', s.date ? formatDate(s.date) : ''].filter(Boolean).join(' · ');
        if (!(await confirmBox(name, { danger: true, confirmLabel: t('exams.cancel'), cancelLabel: t('common.back') }))) return;
        cancel.setAttribute('aria-busy', 'true');
        try {
          await api(`/exams/slots/${encodeURIComponent(s.id)}/cancel`, { method: 'POST', body: {} });
          load(box);
        } catch (err) {
          failed(P, err);
        } finally {
          cancel.removeAttribute('aria-busy');
        }
      });
      const seats = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('exams.seats'));
      seats.addEventListener('click', () => showSeats(s));
      return [pickBox, `${s.courseCode || ''} ${s.section || ''}`, pick(s.courseName) || '', t(`exams.kind.${s.kind}`), s.date ? formatDate(s.date) : '-',
        s.start ? `${s.start}–${s.end}` : '-', s.rooms.map((r) => `${r.building ? `${r.building} ` : ''}${r.room} (${r.capacity})`).join(', ') || '-',
        `${t(`exams.status.${s.status}`)}${s.cancel ? ` · ${t('exams.cancelPending')}` : ''}${s.batchId ? ` · ${t('exams.inBatch')}` : ''}`, h('div', { class: 'xo-actions' }, edit, cancel, seats)];
    });
    box.replaceChildren(
      h('div', { class: 'xo-bar' }, field(t('classtime.term'), term), go, add),
      termsNote(noTerms) || '',
      rows.length ? table(P, [selectAllBox(() => boxes), t('exams.col.code'), t('gradestaff.student.name'), t('exams.col.kind'), t('exams.date'), t('exams.time'), t('exams.rooms'), t('exams.col.status'), ''], rows) : h('p', { class: 'empty' }, t('exams.noSlots')),
    );
    say(P, data.total > data.items.length ? t('exams.more', { n: data.total }) : '');
  };
}
