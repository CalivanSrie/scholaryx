import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDate } from '../core/format.js';
import { featureOn } from '../core/features.js';
import { errorText } from '../core/errors.js';

function examText(x) {
  if (!x) return '-';
  const place = [x.building, x.room].filter(Boolean).join(' ');
  return [
    `${formatDate(x.date)} ${x.start}–${x.end}`,
    place ? `${t('exams.room')} ${place}` : '',
    x.seat ? `${t('exams.seat')} ${x.seat}` : '',
    x.extraMinutes ? t('exams.extraMinutes', { n: x.extraMinutes }) : '',
  ].filter(Boolean).join(' · ');
}

function table(rows) {
  const head = h('tr', {}, ...['exams.col.code', 'exams.col.nameTh', 'exams.col.nameEn', 'exams.col.section', 'exams.col.midterm', 'exams.col.final'].map((k) => h('th', { scope: 'col' }, t(k))));
  const body = rows.map((r) => h('tr', {},
    h('td', {}, r.courseCode),
    h('td', {}, r.name.th || ''),
    h('td', {}, r.name.en || ''),
    h('td', { 'data-label': t('exams.col.section') }, r.section || '-'),
    h('td', { 'data-label': t('exams.col.midterm') }, h('span', { class: 'ct-exam__when' }, examText(r.midterm)), ...r.makeup.map((m) => h('div', { class: 'ct-exam__makeup' }, `${t('exams.kind.makeup')}: ${examText(m)}`))),
    h('td', { 'data-label': t('exams.col.final') }, h('span', { class: 'ct-exam__when' }, examText(r.final)))));
  return h('div', { class: 'table-scroll ct-exam__scroll', tabindex: '0' }, h('table', { class: 'data-table ct-exam__table' }, h('thead', {}, head), h('tbody', {}, ...body)));
}

async function thesisBlock(me) {
  if (!featureOn('thesis') || !(me && me.thesis && me.thesis.own)) return null;
  try {
    const data = await api('/thesis/me/events');
    const items = (data.items || []).filter((x) => x.status === 'scheduled');
    if (!items.length) return null;
    return h('section', { class: 'ct-exam__thesis', 'aria-labelledby': 'ct-thesis-title' },
      h('h2', { class: 'ct-exam__title', id: 'ct-thesis-title' }, t('exams.thesisTitle')),
      h('ul', { class: 'ct-exam__list' }, ...items.map((x) => h('li', {}, `${t(`thesis.event.${x.kind}`)} · ${formatDate(x.date)} ${x.start || ''}–${x.end || ''} · ${x.place === 'online' ? t('thesis.online') : x.place || ''}`))));
  } catch {
    return null;
  }
}

export function examsOn(me) {
  return featureOn('examTimetable') && Boolean(me && me.exams && me.exams.own);
}

export async function drawExams(termId, me) {
  const box = $('#ct-exams');
  if (!box) return;
  const parts = [];
  if (examsOn(me)) {
    try {
      const data = await api(`/exams/me${termId ? `?termId=${encodeURIComponent(termId)}` : ''}`);
      parts.push(h('h2', { class: 'ct-exam__title' }, t('exams.myTitle')));
      const dated = data.rows.some((r) => r.midterm || r.final || r.makeup.length);
      parts.push(dated ? table(data.rows) : h('p', { class: 'empty' }, t('exams.none')));
      if (data.notes.length) parts.push(h('ul', { class: 'ct-exam__list' }, ...data.notes.map((n) => h('li', {}, `${n.courseCode} (${t(`exams.kind.${n.kind}`)}): ${pick(n.note)}`))));
      if (dated) {
        parts.push(h('p', { class: 'ct-exam__notice' }, t('exams.notice')));
        const link = h('a', { class: 'btn btn--outline btn--sm', href: `/api/exams/me/timetable.pdf?termId=${encodeURIComponent(data.termId || '')}&lang=${document.documentElement.lang === 'th' ? 'th' : 'en'}` }, t('exams.pdf'));
        if (featureOn('docgen')) parts.push(link);
      }
    } catch (err) {
      parts.push(h('p', { class: 'ct-message' }, errorText(err)));
    }
  }
  const thesis = await thesisBlock(me);
  if (thesis) parts.push(thesis);
  box.replaceChildren(...parts);
  box.hidden = !parts.length;
}
