import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { table, field, say } from './office-tabs.js';
import { P, enc, fail, btn, when, statusText, fileLink, asgError, dateTimeField } from './assignments-common.js';
import { batches } from './assignments-batch.js';
import { confirmBox } from '../components/confirm.js';

const PAGE = 50;
const FILTERS = ['', 'submitted', 'late', 'missing', 'returned', 'scored', 'none'];
const typed = new Set();

export function unsavedScores() {
  for (const grid of typed) if (!grid.box.isConnected || !grid.edits.size) typed.delete(grid);
  return typed.size > 0;
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (event) => {
    if (!unsavedScores()) return;
    event.preventDefault();
    event.returnValue = '';
  });
}

function returnDialog(a, row, timezone, onDone) {
  const note = h('textarea', { rows: '4', maxlength: '2000' });
  const until = dateTimeField(t('assignments.resubmitUntil'), new Date(Date.now() + 7 * 864e5).toISOString(), timezone);
  const error = h('p', { class: 'asg-warn', role: 'alert', hidden: true });
  const cancel = h('button', { type: 'button', class: 'btn btn--ghost' }, t('assignments.cancel'));
  const form = h('form', { class: 'sheet__body' }, h('h2', { class: 'sheet__title' }, t('assignments.returnTitle', { name: row.name })),
    h('p', { class: 'sheet__intro' }, t('assignments.returnHint')), field(t('assignments.returnNote'), note), until.box, error,
    h('div', { class: 'sheet__actions' }, cancel, h('button', { type: 'submit', class: 'btn btn--primary' }, t('assignments.returnSend'))));
  const dialog = h('dialog', { class: 'sheet', 'aria-label': t('assignments.returnTitle', { name: row.name }) }, form);
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await api(`/assignments/${enc(a.id)}/submissions/${enc(row.userId)}/return`, { method: 'POST', body: { version: row.version, note: note.value, resubmitUntil: until.read() } });
      dialog.close();
      onDone();
    } catch (err) {
      error.textContent = asgError(err);
      error.hidden = false;
    }
  });
  document.body.append(dialog);
  dialog.showModal();
  note.focus();
}

export async function submissionsPanel(box, assignment, onChanged, onScored, { status = '', offset = 0 } = {}) {
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
  if (status) qs.set('status', status);
  const [data, info] = await Promise.all([api(`/assignments/${enc(assignment.id)}/submissions?${qs}`), api(`/assignments/${enc(assignment.id)}`)]);
  const a = data.assignment;
  const reload = (opts = {}) => submissionsPanel(box, assignment, onChanged, onScored, { status, offset, ...opts }).catch(fail);
  const scored = Number(a.maxScore) > 0;
  const inputs = [];
  const edits = new Map();
  const grid = { box, edits };
  for (const old of typed) if (old.box === box) typed.delete(old);
  typed.add(grid);
  const leave = async (opts) => {
    if (edits.size && !(await confirmBox(t('assignments.leaveUnsaved'), { title: t('assignments.leaveUnsavedTitle'), confirmLabel: t('assignments.leaveUnsavedGo') }))) return false;
    typed.delete(grid);
    reload(opts);
    return true;
  };
  const rows = data.items.map((r, i) => {
    let scoreCell = r.score === null ? '-' : String(r.score);
    let feedbackCell = r.feedback || '';
    if (scored && !r.readOnly) {
      const score = h('input', { type: 'number', min: '0', max: String(a.maxScore), step: '0.01', class: 'field__input asg-score', value: r.score === null ? '' : String(r.score),
        'aria-label': t('assignments.scoreFor', { name: r.name }) });
      const feedback = h('textarea', { rows: '2', maxlength: '2000', class: 'field__input asg-feedback', 'aria-label': t('assignments.feedbackFor', { name: r.name }) });
      feedback.value = r.feedback || '';
      const mark = () => edits.set(r.userId, { userId: r.userId, version: r.version, score, feedback });
      const at = inputs.length;
      score.addEventListener('input', mark);
      feedback.addEventListener('input', mark);
      score.addEventListener('keydown', (event) => {
        const step = event.key === 'ArrowDown' || event.key === 'Enter' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
        if (!step) return;
        event.preventDefault();
        const next = inputs[at + step];
        if (next) next.focus();
      });
      inputs.push(score);
      scoreCell = score;
      feedbackCell = feedback;
    }
    return [
      h('span', {}, h('strong', {}, r.name || r.userId), r.studentId ? ` · ${r.studentId}` : '', r.readOnly ? ` · ${t(`assignments.enrollment.${r.enrollment}`)}` : ''),
      statusText(r.status, r.late),
      r.submittedAt ? `${when(r.submittedAt)} · ${t('assignments.attempt', { n: String(r.attempt) })}` : '-',
      h('div', { class: 'asg-cellwork' }, r.files.length ? h('ul', { class: 'asg-files' }, ...r.files.map((f) => h('li', {}, fileLink(a.id, f)))) : '',
        r.text ? h('details', {}, h('summary', {}, t('assignments.yourText')), h('p', { class: 'asg-text' }, r.text)) : ''),
      scoreCell,
      feedbackCell,
      !r.readOnly && r.status === 'submitted' && a.status === 'published' ? btn(t('assignments.returnWork'), async () => returnDialog(a, r, info.timezone, () => { say(P, t('assignments.returned')); reload(); onScored(); })) : '',
    ];
  });
  const filter = h('select', {}, ...FILTERS.map((k) => h('option', { value: k, selected: k === status }, t(`assignments.subFilter.${k || 'all'}`))));
  filter.addEventListener('change', async () => {
    if (!(await leave({ status: filter.value, offset: 0 }))) filter.value = status;
  });
  const save = scored ? btn(t('assignments.saveScores'), async () => {
    const items = [...edits.values()].filter((e) => e.score.value !== '').map((e) => ({ userId: e.userId, version: e.version, score: Number(e.score.value), feedback: e.feedback.value }));
    if (!items.length) return;
    const results = [];
    try {
      for (const part of batches(items)) results.push(...(await api(`/assignments/${enc(a.id)}/scores`, { method: 'PUT', body: { items: part } })).results);
    } catch (err) {
      reload();
      onScored();
      throw err;
    }
    const bad = results.filter((x) => !x.ok).length;
    say(P, bad ? t('assignments.scoresPartly', { n: String(bad) }) : t('assignments.scoresSaved'));
    reload();
    onScored();
  }, 'btn--primary') : '';
  const release = scored ? h('label', { class: 'asg-check' }, h('input', {
    type: 'checkbox', checked: a.scoresReleased, onchange: async (event) => {
      try {
        await api(`/assignments/${enc(a.id)}/release`, { method: 'POST', body: { version: a.version, released: event.target.checked } });
        say(P, t('assignments.saved'));
        onChanged();
      } catch (err) {
        event.target.checked = !event.target.checked;
        fail(err);
      }
    },
  }), t('assignments.releaseScores')) : '';
  const pager = h('div', { class: 'asg-actions' },
    offset > 0 ? btn(t('assignments.prev'), () => leave({ offset: Math.max(0, offset - PAGE) })) : '',
    offset + PAGE < data.total ? btn(t('assignments.next'), () => leave({ offset: offset + PAGE })) : '');
  box.replaceChildren(
    h('h3', { class: 'asg-subtitle' }, t('assignments.submissionsOf', { title: a.title })),
    h('div', { class: 'asg-bar' }, field(t('assignments.show'), filter), release),
    scored ? h('p', { class: 'asg-hint' }, t('assignments.gridHint', { max: String(a.maxScore) })) : '',
    rows.length ? table(P, [t('assignments.col.student'), t('assignments.col.status'), t('assignments.submittedAt'), t('assignments.col.work'), t('assignments.col.score'),
      t('assignments.feedback'), ''], rows) : h('p', { class: 'asg-message' }, t('assignments.noSubmissions')),
    pager,
    h('div', { class: 'asg-actions' }, save),
  );
  box.scrollIntoView({ block: 'start' });
}
