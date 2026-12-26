import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { setUpTabs, table, field, say } from './office-tabs.js';
import { teachView } from './assignments-teach.js';
import { showRefusal, clearRefusal } from '../core/field-errors.js';
import { P, enc, asgError, btn, when, statusText, fileLink, filePicker } from './assignments-common.js';

const PAGE = 50;
const LOCK = '-LOCK-';
const safeHref = (link) => (link && typeof link.href === 'string' && /^\/(?!\/)[\w\-./?=&#]*$/.test(link.href) ? link.href : '');

function lockBox(link) {
  const href = safeHref(link);
  return h('p', { class: 'asg-lock' }, h('strong', {}, LOCK), ' ', t('assignments.lockText'), href ? [' ', h('a', { href }, pick(link.label) || t('assignments.lockGo'))] : '');
}

function scoreCell(sub, maxScore) {
  if (sub.locked) return h('span', { class: 'asg-locked', title: t('assignments.lockText') }, LOCK);
  if (sub.score === null || sub.score === undefined) return '-';
  return `${sub.score} / ${maxScore}`;
}

async function list(box, state) {
  const qs = new URLSearchParams({ status: state.status, limit: String(PAGE), offset: String(state.offset) });
  if (state.termId) qs.set('termId', state.termId);
  const data = await api(`/assignments/me?${qs}`);
  const term = h('select', {}, ...data.terms.map((x) => h('option', { value: x.id, selected: x.id === data.termId }, pick(x.name) || x.id)));
  term.addEventListener('change', () => list(box, { ...state, termId: term.value, offset: 0 }));
  const status = h('select', {}, ...['open', 'done', 'all'].map((k) => h('option', { value: k, selected: k === state.status }, t(`assignments.filter.${k}`))));
  status.addEventListener('change', () => list(box, { ...state, status: status.value, offset: 0 }));
  const rows = data.items.map((a) => [
    h('a', { href: `/assignments?id=${enc(a.id)}` }, a.title),
    `${a.courseCode} · ${t('assignments.sectionShort', { n: a.section })}`,
    when(a.dueAt),
    a.lateUntil ? t('assignments.lateUntilText', { date: when(a.lateUntil), percent: String(a.latePenaltyPercent) }) : t('assignments.noLate'),
    statusText(a.submission.status, a.submission.late),
    Number(a.maxScore) > 0 ? scoreCell(a.submission, a.maxScore) : t('assignments.notScored'),
  ]);
  const pager = h('div', { class: 'asg-actions' },
    state.offset > 0 ? btn(t('assignments.prev'), () => list(box, { ...state, offset: Math.max(0, state.offset - PAGE) })) : '',
    state.offset + PAGE < data.total ? btn(t('assignments.next'), () => list(box, { ...state, offset: state.offset + PAGE })) : '');
  box.replaceChildren(
    h('div', { class: 'asg-bar' }, field(t('assignments.term'), term), field(t('assignments.show'), status)),
    data.lockLink ? lockBox(data.lockLink) : '',
    rows.length ? table(P, [t('assignments.col.title'), t('assignments.col.course'), t('assignments.col.due'), t('assignments.col.late'), t('assignments.col.status'),
      t('assignments.col.score')], rows) : h('p', { class: 'empty' }, t('assignments.noneHere')),
    pager,
  );
}

function submitForm(box, data, reload) {
  const a = data.assignment;
  const s = data.submission;
  const parts = [];
  let fileIds = (s.files || []).map((f) => f.id);
  const error = h('p', { class: 'asg-warn', role: 'alert', hidden: true });
  const picker = a.maxFiles > 0 ? filePicker({ sectionId: a.sectionId, max: a.maxFiles, initial: s.files || [], onChange: (l) => { fileIds = l.map((f) => f.id); } }) : null;
  if (picker) parts.push(picker.box);
  const text = a.allowText ? h('textarea', { rows: '8', maxlength: '10000' }) : null;
  if (text) {
    text.value = s.text || '';
    parts.push(field(t('assignments.answerText'), text));
  }
  const form = h('form', { class: 'asg-form' }, h('h2', { class: 'asg-subtitle' }, s.attempt ? t('assignments.resubmit') : t('assignments.submit')), ...parts,
    error, h('div', { class: 'asg-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('assignments.send'))));
  const inputs = { fileIds: picker && picker.input, text: text || (picker && picker.input) };
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearRefusal(inputs, error);
    try {
      await api(`/assignments/${enc(a.id)}/me`, { method: 'PUT', body: { version: s.version, fileIds, ...(text ? { text: text.value } : {}) } });
      say(P, t('assignments.sent'));
      reload();
    } catch (err) {
      const nothing = err && err.data && err.data.fields && err.data.fields.text === 'empty';
      showRefusal(nothing ? { inputs, err: { at: 'text' }, box: error, text: () => t(text && picker ? 'assignments.needEither' : text ? 'assignments.needText' : 'files.needOne') } : { inputs, err, box: error, text: asgError });
    }
  });
  return form;
}

async function detail(box, id) {
  const data = await api(`/assignments/${enc(id)}`);
  if (data.teacher) {
    location.replace(`/assignments?id=${enc(id)}#teach`);
    return;
  }
  const a = data.assignment;
  const s = data.submission;
  const reload = () => detail(box, id);
  const facts = [
    [t('assignments.col.course'), `${data.section.courseCode} · ${t('assignments.sectionShort', { n: data.section.section })}`],
    a.opensAt ? [t('assignments.opensAt'), when(a.opensAt)] : null,
    [t('assignments.col.due'), when(a.dueAt)],
    [t('assignments.col.late'), a.lateUntil ? t('assignments.lateUntilText', { date: when(a.lateUntil), percent: String(a.latePenaltyPercent) }) : t('assignments.noLate')],
    [t('assignments.maxScore'), Number(a.maxScore) > 0 ? String(a.maxScore) : t('assignments.notScored')],
    [t('assignments.col.status'), statusText(s.status, s.late)],
    s.submittedAt ? [t('assignments.submittedAt'), `${when(s.submittedAt)} · ${t('assignments.attempt', { n: String(s.attempt) })}`] : null,
    s.resubmitUntil ? [t('assignments.resubmitUntil'), when(Date.parse(s.resubmitUntil) < Date.parse(a.dueAt) ? a.dueAt : s.resubmitUntil)] : null,
    Number(a.maxScore) > 0 ? [t('assignments.col.score'), scoreCell(s, a.maxScore)] : null,
  ].filter(Boolean);
  box.replaceChildren(
    h('p', {}, h('a', { href: '/assignments#mine' }, t('assignments.back'))),
    h('h2', { class: 'asg-title' }, a.title),
    h('dl', { class: 'asg-facts' }, ...facts.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    a.instructions ? h('p', { class: 'asg-text' }, a.instructions) : '',
    a.attachments.length ? h('div', { class: 'asg-attachments' }, h('h3', { class: 'asg-subtitle' }, t('assignments.attachments')), h('ul', { class: 'asg-files' }, ...a.attachments.map((f) => h('li', {}, fileLink(a.id, f))))) : '',
    s.note ? h('div', { class: 'asg-note' }, h('h3', { class: 'asg-subtitle' }, t('assignments.returnNote')), h('p', { class: 'asg-text' }, s.note)) : '',
    s.locked ? lockBox(data.lockLink) : '',
    !s.locked && s.feedback ? h('div', { class: 'asg-note' }, h('h3', { class: 'asg-subtitle' }, t('assignments.feedback')), h('p', { class: 'asg-text' }, s.feedback)) : '',
    s.files && s.files.length ? h('div', {}, h('h3', { class: 'asg-subtitle' }, t('assignments.yourFiles')), h('ul', { class: 'asg-files' }, ...s.files.map((f) => h('li', {}, fileLink(a.id, f))))) : '',
    s.text ? h('div', {}, h('h3', { class: 'asg-subtitle' }, t('assignments.yourText')), h('p', { class: 'asg-text' }, s.text)) : '',
    s.open ? submitForm(box, data, reload) : h('p', { class: 'asg-message' }, s.status === 'scored' ? t('assignments.doneScored') : t('assignments.closedNow')),
  );
}

start(async () => {
  const { me } = await boot({ page: 'assignments', titleKey: 'assignments.pageTitle' });
  const a = (me && me.assignments) || {};
  const params = new URLSearchParams(location.search);
  const id = params.get('id') || '';
  const sectionId = params.get('section') || '';
  const show = setUpTabs(P, 'assignments', [a.own ? 'mine' : '', a.teaching || a.outside ? 'teach' : ''], {
    mine: (box) => (id && location.hash !== '#mine' ? detail(box, id) : list(box, { status: 'open', offset: 0, termId: '' })),
    teach: (box) => teachView(box, { sectionId, assignmentId: id }),
  });
  await show();
  window.addEventListener('hashchange', show);
});
