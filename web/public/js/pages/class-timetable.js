import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { tell } from '../core/page-message.js';
import { renderWeekGrid } from '../components/week-grid.js';
import { drawExams, examsOn } from './class-timetable-exams.js';
import { printHead } from './print-head.js';

const KINDS = ['C', 'L', 'R', 'S', 'T'];
const view = { terms: [], termId: '', me: null };

const yearOf = (term) => String(term.id).split('-')[0];
const termName = (term) => pick(term.name) || term.id;
const credits = (s) => (Number(s.credits) > 0 ? t('classtime.creditCount', { n: s.credits }) : '');

const say = (text) => tell($('#ct-message'), text);

function fact(label, value) {
  return value ? h('div', { class: 'ct-fact' }, h('dt', {}, label), h('dd', {}, value)) : null;
}

function openDetails(s, m) {
  const campus = m.campus ? pick(m.campus.name) || m.campus.code : '';
  const dialog = h('dialog', { class: 'sheet', 'aria-labelledby': 'ct-dlg-title' },
    h('div', { class: 'sheet__body' },
      h('h2', { class: 'sheet__title', id: 'ct-dlg-title' }, `${s.code} ${pick(s.name)}`),
      h('dl', { class: 'ct-facts' },
        fact(t('classtime.section'), s.section),
        fact(t('classtime.credits'), String(s.creditPattern || '').includes('(') ? s.creditPattern : s.creditPattern ? `${s.credits} (${s.creditPattern})` : String(s.credits || '')),
        fact(t('classtime.time'), `${t(`academics.day.${m.day}`)} ${m.start}–${m.end}`),
        fact(t('classtime.kind'), m.kind ? `${m.kind} ${t(`classtime.kind.${m.kind}`)}` : ''),
        fact(t('classtime.campus'), campus),
        fact(t('classtime.building'), m.building),
        fact(t('classtime.room'), m.room),
        fact(t('classtime.roomType'), m.roomType),
        fact(t('classtime.teachers'), s.teachers.join(', ')),
        fact(t('classtime.status'), s.status === 'audit' ? t('academics.enrollment.audit') : '')),
      h('div', { class: 'sheet__actions' }, h('button', { type: 'button', class: 'btn btn--primary' }, t('common.close')))));
  dialog.querySelector('button').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

function itemsOf(sections) {
  return sections.flatMap((s) => s.schedule.map((m) => ({
    day: m.day,
    start: m.start,
    end: m.end,
    kind: m.kind,
    title: pick(s.name),
    lines: [
      [s.code, s.section].filter(Boolean).join(' '),
      credits(s),
      m.campus ? m.campus.code : '',
      m.room,
      m.roomType,
      m.building,
    ],
    onOpen: () => openDetails(s, m),
  })));
}

function drawLegend(items) {
  const used = new Set(items.map((i) => i.kind).filter(Boolean));
  const box = $('#ct-legend');
  box.setAttribute('aria-label', t('classtime.legend'));
  box.replaceChildren(...KINDS.filter((k) => used.has(k)).map((k) => h('li', { class: `ct-legend__item ct-legend__item--${k}` }, `${k} = ${t(`classtime.kind.${k}`)}`)));
  box.hidden = !used.size;
}

function draw(data) {
  const board = $('#ct-board');
  const items = itemsOf(data.sections);
  $('#ct-print').hidden = !items.length;
  if (!items.length) {
    board.hidden = true;
    drawLegend([]);
    say(t(data.termId ? 'classtime.noClasses' : 'classtime.none'));
    return;
  }
  say('');
  board.replaceChildren(renderWeekGrid({ items, dayLabel: (day) => t(`academics.day.${day}`), clashLabel: t('classtime.clash'), headingLevel: 2 }));
  board.hidden = false;
  drawLegend(items);
}

function drawPickers(data) {
  view.terms = data.terms.filter((x) => x.hasData);
  const picked = data.terms.find((x) => x.id === data.termId);
  const year = picked ? yearOf(picked) : '';
  const years = [...new Set(data.terms.map(yearOf))].sort().reverse();
  const yearBox = $('#ct-year');
  yearBox.replaceChildren(...years.map((y) => h('option', { value: y, selected: y === year, disabled: !data.terms.some((x) => yearOf(x) === y && x.hasData) }, y)));
  const termBox = $('#ct-term');
  termBox.replaceChildren(...data.terms.filter((x) => yearOf(x) === year).map((x) => h('option', { value: x.id, selected: x.id === data.termId, disabled: !x.hasData }, termName(x))));
  $('.ct-head').hidden = !view.terms.length;
  yearBox.onchange = () => {
    const first = view.terms.find((x) => yearOf(x) === yearBox.value);
    if (first) load(first.id);
  };
  termBox.onchange = () => load(termBox.value);
}

async function load(termId = '') {
  say(t('common.loading'));
  try {
    const qs = termId ? `?termId=${encodeURIComponent(termId)}` : '';
    const data = await api(`/me/class-timetable${qs}`);
    view.termId = data.termId;
    drawPickers(data);
    const picked = data.terms.find((x) => x.id === data.termId);
    printHead(view.me, { title: $('.topbar__title').textContent, term: picked ? termName(picked) : '' });
    draw(data);
    await drawExams(data.termId, view.me);
  } catch (err) {
    $('#ct-board').hidden = true;
    say(errorText(err));
  }
}

start(async () => {
  const { me } = await boot({ page: 'class-timetable', titleKey: 'classtime.pageTitle' });
  view.me = me;
  if (examsOn(me)) {
    $('.topbar__title').textContent = t('classtime.titleWithExams');
    document.title = document.title.replace(t('classtime.pageTitle'), t('classtime.titleWithExams'));
  }
  $('#ct-print').addEventListener('click', () => window.print());
  await load();
});
