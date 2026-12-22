import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { renderWeekGrid } from '../components/week-grid.js';

const MIN_TEXT = 2;
const view = { picked: '', termId: '' };

const unitText = (person) => pick(person.unit) || person.faculty;

function say(text) {
  const box = $('#tt-message');
  box.textContent = text;
  box.hidden = !text;
}

function creditsOf(value) {
  return Number(value) > 0 ? `(${value})` : '';
}

function itemsOf(sections) {
  return sections.flatMap((s) => s.schedule.map((m) => ({
    day: m.day,
    start: m.start,
    end: m.end,
    title: pick(s.name),
    lines: [s.code, [creditsOf(s.credits), s.section].filter(Boolean).join(' '), m.room],
  })));
}

function showTimetable(data) {
  const detail = $('#tt-detail');
  view.termId = data.termId;
  const picker = h('select', { class: 'field__input', id: 'tt-term' }, [...data.terms].reverse().map((term) => h('option', { value: term.id, selected: term.id === data.termId }, `${pick(term.name) || term.id} (${term.id})`)));
  picker.addEventListener('change', () => openTeacher(data.teacher.id, picker.value));
  const sections = data.sections;
  detail.replaceChildren(
    h('div', { class: 'tt-detail__head' },
      h('div', {},
        h('h2', { class: 'section-title' }, t('teachtime.timetableOf', { name: data.teacher.name })),
        unitText(data.teacher) ? h('p', { class: 'tt-message' }, unitText(data.teacher)) : null),
      data.terms.length ? h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'tt-term' }, t('teachtime.termLabel')), picker) : null),
    sections.length
      ? renderWeekGrid({ items: itemsOf(sections), dayLabel: (day) => t(`academics.day.${day}`) })
      : h('p', { class: 'tt-message' }, t(data.termId ? 'teachtime.noClasses' : 'teachtime.noTerm')));
  detail.hidden = false;
}

async function openTeacher(id, termId = '') {
  view.picked = id;
  document.querySelectorAll('.tt-person').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === id)));
  const detail = $('#tt-detail');
  detail.hidden = false;
  detail.replaceChildren(h('p', { class: 'tt-message' }, t('common.loading')));
  try {
    const qs = termId ? `?term=${encodeURIComponent(termId)}` : '';
    const data = await api(`/teachers/${encodeURIComponent(id)}/timetable${qs}`);
    if (view.picked === id) showTimetable(data);
  } catch (err) {
    if (view.picked === id) detail.replaceChildren(h('p', { class: 'tt-message', role: 'alert' }, errorText(err)));
  }
}

function showResults(teachers) {
  const list = $('#tt-results');
  list.replaceChildren(...teachers.map((person, i) => {
    const button = h('button', { type: 'button', class: 'tt-person', 'aria-pressed': 'false', dataset: { id: person.id } },
      h('span', { class: 'tt-person__no' }, String(i + 1)),
      h('span', {}, h('span', { class: 'tt-person__name' }, person.name), unitText(person) ? h('span', { class: 'tt-person__unit' }, unitText(person)) : null));
    button.addEventListener('click', () => openTeacher(person.id));
    return h('li', {}, button);
  }));
  list.hidden = !teachers.length;
}

async function search(event) {
  event.preventDefault();
  const q = $('#tt-q').value.trim();
  const limit = $('#tt-limit').value;
  $('#tt-detail').hidden = true;
  view.picked = '';
  if ([...q.replace(/\*/g, '').trim()].length < MIN_TEXT) {
    showResults([]);
    say(t('teachtime.tooShort', { n: MIN_TEXT }));
    return;
  }
  say(t('common.loading'));
  try {
    const data = await api(`/teachers/search?q=${encodeURIComponent(q)}&limit=${encodeURIComponent(limit)}`);
    showResults(data.teachers);
    say(data.teachers.length ? t('teachtime.found', { n: data.teachers.length }) : t('teachtime.none'));
  } catch (err) {
    showResults([]);
    say(errorText(err));
  }
}

start(async () => {
  await boot({ page: 'teaching-timetables', titleKey: 'teachtime.pageTitle' });
  $('#tt-form').addEventListener('submit', search);
});
