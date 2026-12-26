import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick, hasText } from '../core/i18n.js';
import { formatDateTime } from '../core/format.js';
import { errorText } from '../core/errors.js';
import { table, field, say } from './office-tabs.js';
import { loadTerms, termPicker, termsNote } from './academics-ui.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
export const enc = encodeURIComponent;
export const when = (iso) => (iso ? formatDateTime(iso) : '-');

export function evalError(err) {
  if (err && err.code === 'not_released' && err.data && err.data.detail) {
    try {
      const { reason } = JSON.parse(err.data.detail);
      if (hasText(`evaluation.reason.${reason}`)) return t(`evaluation.reason.${reason}`);
    } catch {
      return t('evaluation.error.not_released');
    }
  }
  return err && err.code && hasText(`evaluation.error.${err.code}`) ? t(`evaluation.error.${err.code}`) : errorText(err);
}

export function btn(prefix, label, onClick, kind = 'btn--outline') {
  const b = h('button', { type: 'button', class: `btn ${kind} btn--sm` }, label);
  b.addEventListener('click', async () => {
    b.setAttribute('aria-busy', 'true');
    try {
      await onClick();
    } catch (err) {
      say(prefix, evalError(err));
    } finally {
      b.removeAttribute('aria-busy');
    }
  });
  return b;
}

export const mean = (v) => (v === null || v === undefined ? '-' : Number(v).toFixed(2));

function bar(count, max, label) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 10');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const track = document.createElementNS(SVG_NS, 'rect');
  track.setAttribute('class', 'evl-bar-track');
  track.setAttribute('x', '0');
  track.setAttribute('y', '1');
  track.setAttribute('width', '100');
  track.setAttribute('height', '8');
  track.setAttribute('rx', '2');
  svg.append(track);
  if (count > 0) {
    const fill = document.createElementNS(SVG_NS, 'rect');
    fill.setAttribute('class', 'evl-bar-fill');
    fill.setAttribute('x', '0');
    fill.setAttribute('y', '1');
    fill.setAttribute('width', String(Math.max(1, (count / Math.max(1, max)) * 100)));
    fill.setAttribute('height', '8');
    fill.setAttribute('rx', '2');
    const title = document.createElementNS(SVG_NS, 'title');
    title.textContent = `${label}: ${count}`;
    fill.append(title);
    svg.append(fill);
  }
  return svg;
}

export function questionChart(q) {
  const max = Math.max(...q.counts, 1);
  return h('section', { class: 'evl-chart' },
    h('h3', {}, pick(q.text) || q.key),
    h('ul', { class: 'evl-rows' }, ...[5, 4, 3, 2, 1].map((v) => {
      const label = `${v} · ${t(`evaluation.scale.${v}`)}`;
      return h('li', { class: 'evl-row' }, h('span', { class: 'evl-row__label' }, label), bar(q.counts[v - 1], max, label), h('span', { class: 'evl-row__value' }, String(q.counts[v - 1])));
    })),
    h('p', { class: 'evl-mean' }, t('evaluation.meanText', { mean: mean(q.mean) })));
}

export function resultBlock(r) {
  const course = `${r.courseCode} ${pick(r.courseName) || ''}`.trim();
  return h('div', { class: 'evl-result' },
    h('h2', { class: 'evl-title' }, `${course} · ${t('evaluation.sectionShort', { n: r.section || '-' })}`),
    h('dl', { class: 'evl-facts' },
      h('dt', {}, t('evaluation.col.responses')), h('dd', {}, t('evaluation.responsesOf', { n: String(r.n), of: String(r.enrolled) })),
      h('dt', {}, t('evaluation.col.mean')), h('dd', {}, mean(r.mean))),
    h('p', { class: 'evl-hint' }, t('evaluation.scaleNote')),
    ...r.questions.map(questionChart),
    r.comments.length ? h('section', { class: 'evl-chart' }, h('h3', {}, t('evaluation.comments')), h('ul', { class: 'evl-comments' }, ...r.comments.map((c) => h('li', {}, c)))) : '');
}

const stateText = (i) => (i.released ? t('evaluation.released') : t(`evaluation.reason.${i.reason || 'open'}`));

export async function teachingView(box, prefix, state = {}) {
  const qs = new URLSearchParams();
  if (state.termId) qs.set('termId', state.termId);
  const data = await api(`/evaluation/teaching?${qs}`);
  if (state.roundId && state.sectionId) {
    const back = btn(prefix, t('evaluation.back'), () => teachingView(box, prefix, { termId: data.termId }));
    try {
      const { result } = await api(`/evaluation/teaching/${enc(state.sectionId)}?roundId=${enc(state.roundId)}`);
      box.replaceChildren(h('div', { class: 'evl-actions' }, back), resultBlock(result));
    } catch (err) {
      box.replaceChildren(h('div', { class: 'evl-actions' }, back), h('p', { class: 'evl-message' }, evalError(err)));
    }
    return;
  }
  const terms = data.terms || [];
  const term = h('select', {}, ...terms.map((x) => h('option', { value: x.id, selected: x.id === data.termId }, pick(x.name) || x.id)));
  term.addEventListener('change', () => teachingView(box, prefix, { termId: term.value }).catch((err) => say(prefix, evalError(err))));
  const rows = data.items.map((i) => [
    `${i.courseCode} · ${t('evaluation.sectionShort', { n: i.section || '-' })}`,
    `${when(i.opensAt)} – ${when(i.closesAt)}`,
    t(`evaluation.state.${i.state}`),
    i.n === null ? '-' : String(i.n),
    stateText(i),
    i.released ? btn(prefix, t('evaluation.see'), () => teachingView(box, prefix, { termId: data.termId, roundId: i.roundId, sectionId: i.sectionId })) : '-',
  ]);
  box.replaceChildren(
    terms.length > 1 ? h('div', { class: 'evl-bar' }, field(t('evaluation.term'), term)) : '',
    h('p', { class: 'evl-hint' }, t('evaluation.teachingNote')),
    rows.length ? table(prefix, [t('evaluation.col.course'), t('evaluation.col.window'), t('evaluation.col.state'), t('evaluation.col.responses'), t('evaluation.col.release'), ''], rows)
      : h('p', { class: `${prefix}-message` }, t('evaluation.noneTeaching')),
  );
}

export async function officeResultsView(box, prefix, state = { offset: 0 }) {
  const PAGE = 50;
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(state.offset || 0) });
  if (state.termId) qs.set('termId', state.termId);
  if (state.courseCode) qs.set('courseCode', state.courseCode);
  const data = await api(`/evaluation/results?${qs}`);
  const { terms, failed } = await loadTerms();
  const term = termPicker('evo-term', terms, state.termId || '', { any: true });
  const course = h('input', { type: 'text', value: state.courseCode || '', maxlength: '20' });
  const go = btn(prefix, t('evaluation.filter'), () => officeResultsView(box, prefix, { termId: term.value.trim(), courseCode: course.value.trim(), offset: 0 }));
  const rows = data.items.map((i) => [
    `${i.courseCode} · ${t('evaluation.sectionShort', { n: i.section || '-' })}`, i.termId, t('evaluation.responsesOf', { n: String(i.n), of: String(i.enrolled) }), mean(i.mean),
    btn(prefix, t('evaluation.see'), async () => {
      const { result } = await api(`/evaluation/results/${enc(i.roundId)}/${enc(i.sectionId)}`);
      box.replaceChildren(h('div', { class: 'evl-actions' }, btn(prefix, t('evaluation.back'), () => officeResultsView(box, prefix, state))), resultBlock(result));
    }),
  ]);
  const c = data.combined;
  box.replaceChildren(
    h('div', { class: `${prefix}-bar` }, field(t('evaluation.term'), term), field(t('evaluation.col.course'), course), go),
    termsNote(failed) || '',
    h('p', { class: `${prefix}-hint` }, t('evaluation.releasedOnly')),
    c.sections ? h('p', { class: 'evl-note' }, t('evaluation.combinedText', { sections: String(c.sections), n: String(c.n), mean: mean(c.mean) })) : '',
    rows.length ? table(prefix, [t('evaluation.col.course'), t('evaluation.term'), t('evaluation.col.responses'), t('evaluation.col.mean'), ''], rows) : h('p', { class: `${prefix}-message` }, t('evaluation.noneReleased')),
    h('div', { class: 'evl-actions' },
      state.offset > 0 ? btn(prefix, t('evaluation.prev'), () => officeResultsView(box, prefix, { ...state, offset: Math.max(0, state.offset - PAGE) })) : '',
      (state.offset || 0) + PAGE < data.total ? btn(prefix, t('evaluation.next'), () => officeResultsView(box, prefix, { ...state, offset: (state.offset || 0) + PAGE })) : ''),
    c.sections ? h('div', { class: 'evl-result' }, h('h2', { class: 'evl-subtitle' }, t('evaluation.combined')), ...c.questions.map(questionChart)) : '',
  );
}
