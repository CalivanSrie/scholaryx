// "My timetable" on the account page: a student's classes and advisor, or the sections a teacher teaches.
// Comes from the timetable the university imports; hidden when there is none.
import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { scheduleText } from './signers.js';
import { calendarFileButton } from './calendar-file.js';

export async function renderTimetable(panel, { calendar = false } = {}) {
  let data;
  try {
    data = await api('/me/timetable');
  } catch {
    return;
  }
  if (!data.available || (!data.classes.length && !data.teaching.length && !data.advisor)) return;

  const row = (c) => h('li', { class: 'tt-row' },
    h('p', { class: 'tt-row__title' }, `${c.code} ${pick(c.names) || c.name}`, h('small', {}, ` · ${t('sign.section', { section: c.section })}`)),
    h('p', { class: 'tt-row__time' }, scheduleText(c.schedule)),
    c.teachers && c.teachers.length ? h('p', { class: 'tt-row__who' }, c.teachers.map((x) => x.name).join(', ')) : null,
  );

  panel.replaceChildren(...[
    // A teacher with nothing to study sees "teaching timetable", not "class timetable".
    h('h2', { class: 'tt__title' }, icon('calendar'), h('span', {}, t(!data.classes.length && data.teaching.length ? 'timetable.teachTitle' : 'timetable.title', { term: data.term || '–' }))),
    data.advisor ? h('p', { class: 'tt__advisor' }, `${t('sign.rel.advisor')}: `, h('strong', {}, data.advisor.name)) : null,
    data.classes.length ? h('ul', { class: 'tt__list' }, data.classes.map(row)) : null,
    data.teaching.length && data.classes.length ? h('p', { class: 'tt__heading' }, t('timetable.teaching')) : null,
    data.teaching.length ? h('ul', { class: 'tt__list' }, data.teaching.map((c) => row({ ...c, teachers: [] }))) : null,
    calendar && (data.classes.length || data.teaching.length) ? h('div', {}, calendarFileButton(() => ['classes', 'exams'])) : null,
    h('p', { class: 'field__hint' }, t('timetable.source')),
  ].filter(Boolean)); // replaceChildren writes a skipped part (null) as the text "null"
  panel.hidden = false;
}
