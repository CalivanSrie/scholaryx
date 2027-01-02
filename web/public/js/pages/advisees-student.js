import { api } from '../core/api.js';
import { h, icon, mailHref } from '../core/dom.js';
import { t, hasText, pick } from '../core/i18n.js';
import { formatDate, formatNumber } from '../core/format.js';
import { errorText } from '../core/errors.js';
import { featureOn } from '../core/features.js';
import { confirmBox } from '../components/confirm.js';
import { table, field, say } from './office-tabs.js';

export const P = 'adv';
export const PAGE = 50;
const STATUS_ICON = { open: 'clock', booked: 'check', held: 'check', missed: 'x', cancelled: 'x' };
const LEVEL_ICON = { ok: 'check', warn: 'alert', limit: 'x' };
const KINDS = ['meeting', 'note', 'followup'];

export const advError = (err) => (err && err.code && hasText(`advisors.error.${err.code}`) ? t(`advisors.error.${err.code}`) : errorText(err));
export const flagsOn = () => featureOn('grades') || featureOn('attendance');
export const whenText = (a) => t('advisors.when', { date: formatDate(a.date), start: a.start, end: a.end });
export const placeText = (a) => (a.place ? `${t(`advisors.mode.${a.mode}`)} · ${a.place}` : t(`advisors.mode.${a.mode}`));
export const unitText = (u) => (u ? pick(u.name) || '' : '');
export const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);

export function statusBadge(status) {
  return h('span', { class: `adv-status adv-status--${status}` }, icon(STATUS_ICON[status] || 'info'), t(`advisors.status.${status}`));
}

export function flagCell(flags) {
  const out = [];
  if (flags && flags.lowGpax) out.push(h('span', { class: 'adv-flag' }, icon('alert'), t('advisors.flag.lowGpax')));
  if (flags && flags.absence) out.push(h('span', { class: `adv-flag adv-flag--${flags.absence}` }, icon('alert'), t(`advisors.flag.absence.${flags.absence}`)));
  return out.length ? h('span', { class: 'adv-flags' }, ...out) : '-';
}

export function pager(offset, total, go) {
  const move = (to, key) => {
    const b = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t(key));
    b.addEventListener('click', () => go(to));
    return b;
  };
  return h('div', { class: 'adv-actions' },
    offset > 0 ? move(Math.max(0, offset - PAGE), 'advisors.prev') : '',
    total ? h('span', { class: 'adv-hint' }, t('advisors.shown', { from: String(Math.min(offset + 1, total)), to: String(Math.min(offset + PAGE, total)), total: String(total) })) : '',
    offset + PAGE < total ? move(offset + PAGE, 'advisors.next') : '');
}

export function modeFields() {
  const mode = h('select', {}, ...['in_person', 'online'].map((m) => h('option', { value: m }, t(`advisors.mode.${m}`))));
  const place = h('input', { type: 'text', maxlength: '120', autocomplete: 'off' });
  const link = h('input', { type: 'url', maxlength: '300', placeholder: 'https://', autocomplete: 'off' });
  const linkField = field(t('advisors.link'), link);
  const sync = () => { linkField.hidden = mode.value !== 'online'; };
  mode.addEventListener('change', sync);
  sync();
  return {
    nodes: [field(t('advisors.modeLabel'), mode), field(t('advisors.place'), place), linkField],
    value: () => ({ mode: mode.value, place: place.value.trim(), link: mode.value === 'online' ? link.value.trim() : '' }),
  };
}

export function singleTimeForm(extra, done) {
  const date = h('input', { type: 'date', required: true, min: today(), value: today() });
  const start = h('input', { type: 'time', required: true, step: '300' });
  const end = h('input', { type: 'time', required: true, step: '300' });
  const where = modeFields();
  const out = h('p', { class: 'adv-message', role: 'alert', hidden: true });
  const form = h('form', { class: 'adv-form adv-inline' }, field(t('advisors.date'), date), field(t('advisors.start'), start), field(t('advisors.end'), end), ...where.nodes, out,
    h('div', { class: 'adv-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t(extra.studentId ? 'advisors.schedule' : 'advisors.addTime'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    out.hidden = true;
    try {
      await api('/advisors/appointments', { method: 'POST', body: { items: [{ date: date.value, start: start.value, end: end.value, ...where.value(), ...extra }] } });
      say(P, t('advisors.timesAdded'));
      await done();
    } catch (err) {
      out.textContent = advError(err);
      out.hidden = false;
    }
  });
  return form;
}

export function appointmentRows(list, reload, { showStudent = true } = {}) {
  const now = Date.now();
  return h('ul', { class: 'adv-rows' }, ...list.map((a) => {
    const parts = [h('span', { class: 'adv-row__when' }, whenText(a)), h('span', {}, placeText(a))];
    if (a.link) parts.push(h('a', { href: a.link, target: '_blank', rel: 'noopener noreferrer' }, t('advisors.joinOnline')));
    if (showStudent) parts.push(h('span', {}, a.student ? `${a.student.studentId} ${a.student.name}`.trim() : t('advisors.openForBooking')));
    if (a.topic) parts.push(h('span', {}, t('advisors.topicIs', { topic: a.topic })));
    const side = [statusBadge(a.status)];
    const act = (key, path, body, ask) => {
      const b = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t(key));
      b.addEventListener('click', async () => {
        if (ask && !(await confirmBox(ask, { danger: true, confirmLabel: t(key) }))) return;
        try {
          await api(`/advisors/appointments/${encodeURIComponent(a.id)}/${path}`, { method: 'POST', body: { version: a.version, ...body } });
          say(P, t('advisors.saved'));
          await reload();
        } catch (err) {
          say(P, advError(err));
        }
      });
      side.push(b);
    };
    if (['open', 'booked'].includes(a.status) && Date.parse(a.endsAt) > now) act('advisors.cancel', 'cancel', {}, t('advisors.cancelConfirm', { when: whenText(a) }));
    if (a.student && ['booked', 'held', 'missed'].includes(a.status) && Date.parse(a.startsAt) <= now) {
      if (a.status !== 'held') act('advisors.markHeld', 'mark', { status: 'held' });
      if (a.status !== 'missed') act('advisors.markMissed', 'mark', { status: 'missed' });
    }
    return h('li', { class: 'adv-row' }, h('div', { class: 'adv-row__main' }, ...parts), h('div', { class: 'adv-actions' }, ...side));
  }));
}

function noteForm(student, appointments, note, done) {
  const on = h('input', { type: 'date', required: true, max: today(), value: note ? note.on : today() });
  const kind = h('select', {}, ...KINDS.map((k) => h('option', { value: k, selected: note ? note.kind === k : k === 'meeting' }, t(`advisors.kind.${k}`))));
  const text = h('textarea', { rows: '5', maxlength: '5000', required: true });
  text.value = note ? note.text : '';
  const shared = h('input', { type: 'checkbox' });
  shared.checked = Boolean(note && note.shared);
  const meeting = h('select', {}, h('option', { value: '' }, t('advisors.noMeeting')),
    ...appointments.filter((a) => a.status !== 'open').map((a) => h('option', { value: a.id, selected: Boolean(note && note.appointmentId === a.id) }, whenText(a))));
  const out = h('p', { class: 'adv-message', role: 'alert', hidden: true });
  const form = h('form', { class: 'adv-form' },
    h('div', { class: 'adv-bar' }, field(t('advisors.noteOn'), on), field(t('advisors.noteKind'), kind), field(t('advisors.noteMeeting'), meeting)),
    field(t('advisors.noteText'), text),
    h('label', { class: 'adv-check' }, shared, t('advisors.shareWithStudent')),
    h('p', { class: 'adv-hint' }, t('advisors.notesPrivate')), out,
    h('div', { class: 'adv-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t(note ? 'advisors.saveNote' : 'advisors.addNote'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    out.hidden = true;
    const body = { on: on.value, kind: kind.value, text: text.value, shared: shared.checked, appointmentId: meeting.value || null };
    try {
      if (note) await api(`/advisors/notes/${encodeURIComponent(note.id)}`, { method: 'PUT', body: { ...body, version: note.version } });
      else await api(`/advisors/advisees/${encodeURIComponent(student.userId)}/notes`, { method: 'POST', body });
      say(P, t('advisors.noteSaved'));
      await done();
    } catch (err) {
      out.textContent = advError(err);
      out.hidden = false;
    }
  });
  return form;
}

async function notesPart(box, student, appointments, offset = 0) {
  const data = await api(`/advisors/advisees/${encodeURIComponent(student.userId)}/notes?limit=${PAGE}&offset=${offset}`);
  const again = () => notesPart(box, student, appointments, offset);
  const items = data.items.map((n) => {
    const card = h('article', { class: 'adv-note' },
      h('p', { class: 'adv-note__meta' }, `${formatDate(n.on)} · ${t(`advisors.kind.${n.kind}`)} · ${t(n.shared ? 'advisors.sharedYes' : 'advisors.sharedNo')}`),
      h('p', { class: 'adv-note__text' }, n.text));
    if (n.editable) {
      const edit = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('advisors.editNote'));
      edit.addEventListener('click', () => card.replaceChildren(noteForm(student, appointments, n, again)));
      card.append(h('div', { class: 'adv-actions' }, edit));
    }
    return card;
  });
  box.replaceChildren(
    h('h3', { class: 'adv-subtitle' }, t('advisors.newNote')),
    noteForm(student, appointments, null, () => notesPart(box, student, appointments, 0)),
    h('h3', { class: 'adv-subtitle' }, t('advisors.yourNotes')),
    ...(items.length ? items : [h('p', { class: 'adv-hint' }, t('advisors.noNotes'))]),
    pager(offset, data.total, (to) => notesPart(box, student, appointments, to).catch((err) => say(P, advError(err)))));
}

export async function adviseePanel(box, userId, back) {
  const data = await api(`/advisors/advisees/${encodeURIComponent(userId)}`);
  const s = data.student;
  const reload = () => adviseePanel(box, userId, back);
  const backBtn = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, icon('chevron-left'), t('advisors.backToList'));
  backBtn.addEventListener('click', back);
  const facts = [h('span', {}, t('advisors.studentNo', { id: s.studentId || '-' }))];
  if (s.unit) facts.push(h('span', {}, unitText(s.unit)));
  if (s.curriculum) facts.push(h('span', {}, `${s.curriculum.code} ${pick(s.curriculum.name) || ''}`.trim()));
  if (s.email) facts.push(h('a', { href: mailHref(s.email) }, s.email));
  const links = [];
  if (data.links.record) links.push(h('a', { class: 'btn btn--outline btn--sm', href: `/record?student=${encodeURIComponent(s.userId)}` }, t('advisors.openRecord')));
  if (data.links.graduation) links.push(h('a', { class: 'btn btn--outline btn--sm', href: '/graduation#student' }, t('advisors.openGraduation')));
  const parts = [h('div', { class: 'adv-actions' }, backBtn),
    h('div', { class: 'adv-card' }, h('div', { class: 'adv-who' }, icon('user'), h('span', { class: 'adv-who__name' }, s.name)), h('div', { class: 'adv-facts' }, ...facts),
      flagsOn() ? h('div', {}, flagCell(data.flags)) : '', links.length ? h('div', { class: 'adv-actions' }, ...links) : '')];
  if (data.results) {
    const r = data.results;
    parts.push(h('section', { class: 'adv-section' }, h('h2', { class: 'adv-title' }, t('advisors.results')),
      h('p', { class: 'adv-stat' }, t('advisors.gpax', { gpax: r.gpax === null || r.gpax === undefined ? '-' : Number(r.gpax).toFixed(2) }), ' · ', t('advisors.creditsEarned', { n: formatNumber(r.creditsEarned) })),
      h('p', { class: 'adv-hint' }, t('advisors.resultsNote'))));
  }
  if (data.attendance) {
    const rows = data.attendance.items.map((l) => [`${l.courseCode} ${l.section}`, t('advisors.absenceShare', { absences: String(l.absences), planned: String(l.planned), percent: String(l.percent) }),
      h('span', { class: `adv-level adv-level--${l.level}` }, icon(LEVEL_ICON[l.level] || 'info'), t(`advisors.level.${l.level}`))]);
    parts.push(h('section', { class: 'adv-section' }, h('h2', { class: 'adv-title' }, t('advisors.attendance')),
      rows.length ? table(P, [t('advisors.col.course'), t('advisors.col.absences'), t('advisors.col.level')], rows) : h('p', { class: 'adv-hint' }, t('advisors.noAttendance'))));
  }
  parts.push(h('section', { class: 'adv-section' }, h('h2', { class: 'adv-title' }, t('advisors.appointments')),
    data.appointments.length ? appointmentRows(data.appointments, reload, { showStudent: false }) : h('p', { class: 'adv-hint' }, t('advisors.noAppointments')),
    h('h3', { class: 'adv-subtitle' }, t('advisors.scheduleTitle')), singleTimeForm({ studentId: s.userId }, reload)));
  const notesBox = h('section', { class: 'adv-section' });
  if (data.notes) parts.push(h('section', { class: 'adv-section' }, h('h2', { class: 'adv-title' }, t('advisors.notes')), notesBox));
  box.replaceChildren(...parts);
  if (data.notes) await notesPart(notesBox, s, data.appointments);
}
