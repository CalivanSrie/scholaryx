import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { table, field, say } from './office-tabs.js';
import { P, enc, fail, btn, when, dateTimeField, filePicker, asgError } from './assignments-common.js';
import { submissionsPanel } from './assignments-scoring.js';
import { confirmBox } from '../components/confirm.js';
import { showRefusal, clearRefusal } from '../core/field-errors.js';

const PAGE = 50;

export async function teachView(box, { sectionId = '', assignmentId = '' } = {}) {
  if (assignmentId) {
    const data = await api(`/assignments/${enc(assignmentId)}`);
    if (data.teacher) return sectionPanel(box, data.assignment.sectionId, { open: data.assignment.id });
  }
  if (sectionId) return sectionPanel(box, sectionId);
  const data = await api('/assignments/teaching');
  const rows = data.items.map((s) => [
    h('span', {}, h('strong', {}, `${s.courseCode} `), pick(s.courseName) || '', ` · ${t('assignments.sectionShort', { n: s.section })}`),
    String(s.students), String(s.assignments), btn(t('assignments.openSection'), () => sectionPanel(box, s.sectionId)),
  ]);
  const outside = (data.outside || []).map((s) => h('div', { class: 'asg-outside' },
    h('h3', { class: 'asg-subtitle' }, `${s.courseCode} ${pick(s.courseName) || ''} · ${t('assignments.sectionShort', { n: s.section })}`),
    h('p', { class: 'asg-message' }, t('assignments.outside', { unit: pick(s.unit) }))));
  const none = outside.length ? '' : h('p', { class: 'asg-message' }, t('assignments.noTeaching'));
  box.replaceChildren(rows.length ? table(P, [t('assignments.col.course'), t('assignments.col.students'), t('assignments.col.assignments'), ''], rows) : none, ...outside);
  return undefined;
}

function editor(view, current, onSaved) {
  const zone = view.timezone;
  const a = current || { title: '', instructions: '', attachmentIds: [], opensAt: null, dueAt: null, lateUntil: null, latePenaltyPercent: 0, maxScore: 10, maxFiles: 1, allowText: false, gradeComponentId: null, status: 'draft', attachments: [] };
  const draft = a.status === 'draft';
  const title = h('input', { type: 'text', maxlength: '200', required: true, value: a.title });
  const instructions = h('textarea', { rows: '6', maxlength: '5000' });
  instructions.value = a.instructions || '';
  let attachmentIds = [...(a.attachmentIds || [])];
  const picker = filePicker({ sectionId: view.section.id, max: 5, initial: a.attachments || [], onChange: (l) => { attachmentIds = l.map((f) => f.id); } });
  const opens = dateTimeField(t('assignments.opensAt'), a.opensAt, zone);
  const due = dateTimeField(t('assignments.col.due'), a.dueAt, zone);
  const lateUntil = dateTimeField(t('assignments.lateUntil'), a.lateUntil, zone);
  const penalty = h('input', { type: 'number', min: '0', max: '100', step: '1', value: String(a.latePenaltyPercent || 0) });
  const maxScore = h('input', { type: 'number', min: '0', max: '1000', step: '0.01', value: String(a.maxScore === null ? 0 : a.maxScore) });
  const maxFiles = h('input', { type: 'number', min: '0', max: '5', step: '1', value: String(a.maxFiles) });
  const allowText = h('input', { type: 'checkbox', checked: a.allowText });
  const comp = view.components ? h('select', {}, h('option', { value: '' }, t('assignments.noComponent')),
    ...view.components.map((c) => h('option', { value: c.id, selected: c.id === a.gradeComponentId }, `${pick(c.name) || c.id} (${c.max})`))) : null;
  if (!draft) {
    opens.box.querySelectorAll('input').forEach((i) => { i.disabled = true; });
    maxFiles.disabled = true;
    allowText.disabled = true;
  }
  const error = h('p', { class: 'asg-warn', role: 'alert', hidden: true });
  const form = h('form', { class: 'asg-form asg-editor' },
    h('h3', { class: 'asg-subtitle' }, current ? t('assignments.editTitle') : t('assignments.newTitle')),
    field(t('assignments.col.title'), title), field(t('assignments.instructions'), instructions), picker.box,
    h('div', { class: 'asg-grid' }, opens.box, due.box, lateUntil.box, field(t('assignments.penalty'), penalty)),
    h('p', { class: 'asg-hint' }, t('assignments.timezoneNote', { zone })),
    h('div', { class: 'asg-grid' }, field(t('assignments.maxScore'), maxScore), field(t('assignments.maxFiles'), maxFiles),
      h('label', { class: 'asg-check' }, allowText, t('assignments.allowText')), comp ? field(t('assignments.component'), comp) : ''),
    error, h('div', { class: 'asg-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('assignments.save'))));
  const inputs = { title, instructions, attachmentIds: picker.input, opensAt: opens.date, dueAt: due.date, lateUntil: lateUntil.date, latePenaltyPercent: penalty, maxScore, maxFiles, ...(comp ? { gradeComponentId: comp } : {}) };
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearRefusal(inputs, error);
    const body = {
      title: title.value, instructions: instructions.value, attachmentIds, dueAt: due.read(), lateUntil: lateUntil.read(), latePenaltyPercent: Number(penalty.value) || 0,
      maxScore: Number(maxScore.value) || 0, ...(comp ? { gradeComponentId: comp.value || null } : {}),
    };
    if (draft) Object.assign(body, { opensAt: opens.read(), maxFiles: Number(maxFiles.value) || 0, allowText: allowText.checked });
    try {
      const r = current
        ? await api(`/assignments/${enc(current.id)}`, { method: 'PUT', body: { ...body, version: current.version } })
        : await api(`/assignments/sections/${enc(view.section.id)}`, { method: 'POST', body });
      say(P, t('assignments.saved'));
      onSaved(r.assignment);
    } catch (err) {
      const order = err && err.data && err.data.fields;
      if (order && order.opensAt === 'invalid' && opens.read() && due.read()) order.opensAt = 'after_due';
      if (order && order.lateUntil === 'invalid' && lateUntil.read() && due.read()) order.lateUntil = 'before_due';
      showRefusal({ inputs, err, box: error, text: asgError });
    }
  });
  return form;
}

async function gradePanel(view) {
  const box = h('div', { class: 'asg-panel' });
  const data = await api(`/assignments/sections/${enc(view.section.id)}/to-grades`);
  const lines = data.components.map((c) => h('li', {}, t('assignments.componentLine', { name: pick(c.name) || c.id, max: String(c.max), n: String(c.assignments), total: String(c.maxScore) })));
  const blocked = data.open || data.unscored;
  box.replaceChildren(
    h('h3', { class: 'asg-subtitle' }, t('assignments.toGrades')),
    h('p', { class: 'asg-hint' }, t('assignments.toGradesHint')),
    lines.length ? h('ul', { class: 'asg-list' }, ...lines) : h('p', { class: 'asg-message' }, t('assignments.noComponents')),
    data.open ? h('p', { class: 'asg-warn' }, t('assignments.blockOpen', { n: String(data.open) })) : '',
    data.unscored ? h('p', { class: 'asg-warn' }, t('assignments.blockUnscored', { n: String(data.unscored) })) : '',
    data.sheet && data.sheet.status !== 'open' ? h('p', { class: 'asg-warn' }, t('assignments.sheetNotOpen')) : '',
    !blocked && lines.length && (!data.sheet || data.sheet.status === 'open') ? btn(t('assignments.sendToGrades'), async () => {
      const url = `/assignments/sections/${enc(view.section.id)}/to-grades`;
      const now = await api(url);
      if (now.overwrite && !(await confirmBox(t('assignments.overwriteScores', { n: String(now.overwrite) }), { danger: true, confirmLabel: t('assignments.overwriteScoresGo') }))) return;
      const r = await api(url, { method: 'POST', body: { sheetVersion: now.sheet ? now.sheet.version : 0, ...(now.overwrite ? { overwrite: now.overwrite } : {}) } });
      say(P, t('assignments.sentToGrades', { n: String(r.written), failed: String(r.failed.length) }));
    }, 'btn--primary') : '',
  );
  return box;
}

export async function sectionPanel(box, sectionId, { open = '', offset = 0, keep = null } = {}) {
  const view = await api(`/assignments/sections/${enc(sectionId)}?limit=${PAGE}&offset=${offset}`);
  const reload = (opts = {}) => sectionPanel(box, sectionId, { offset, ...opts }).catch(fail);
  const work = keep || h('div', { class: 'asg-work' });
  const refresh = () => sectionPanel(box, sectionId, { offset, keep: work }).catch(fail);
  const act = (a, path, extra = {}, label = `assignments.action.${path}`) => btn(t(label), async () => {
    if (path === 'delete' && !(await confirmBox(t('assignments.confirmDelete'), { danger: true, confirmLabel: t('assignments.action.delete') }))) return;
    if (path === 'close') {
      const fresh = await api(`/assignments/sections/${enc(sectionId)}?limit=${PAGE}&offset=${offset}`);
      const missing = (fresh.items.find((x) => x.id === a.id) || a).counts.missing;
      if (!(await confirmBox(t('assignments.confirmClose', { n: String(missing) }), { title: t('assignments.action.close'), confirmLabel: t('assignments.action.close') }))) return;
    }
    const out = await api(`/assignments/${enc(a.id)}/${path}`, { method: 'POST', body: { version: a.version, ...extra } });
    const past = path === 'reopen' && Date.parse(out.assignment.lateUntil || out.assignment.dueAt) <= Date.now();
    say(P, t(past ? 'assignments.reopenedPast' : 'assignments.saved'));
    reload();
  });
  const rows = view.items.map((a) => [
    h('strong', {}, a.title), t(`assignments.state.${a.status}`), when(a.dueAt),
    t('assignments.countsText', { submitted: String(a.counts.submitted), students: String(a.counts.students), late: String(a.counts.late), scored: String(a.counts.scored) }),
    h('div', { class: 'asg-actions' },
      btn(t('assignments.edit'), async () => {
        const full = await api(`/assignments/${enc(a.id)}`);
        work.replaceChildren(editor(view, full.assignment, () => reload()));
        work.scrollIntoView({ block: 'start' });
      }),
      a.status !== 'draft' ? btn(t('assignments.submissions'), () => submissionsPanel(work, a, () => reload(), refresh)) : '',
      a.status === 'draft' ? act(a, 'publish') : '',
      a.status === 'published' ? act(a, 'close') : '',
      a.status === 'closed' ? act(a, 'reopen') : '',
      a.status === 'draft' ? act(a, 'delete') : '',
      a.status !== 'draft' && Number(a.maxScore) > 0 ? act(a, 'release', { released: !a.scoresReleased }, a.scoresReleased ? 'assignments.action.releaseHide' : 'assignments.action.releaseShow') : ''),
  ]);
  const pager = h('div', { class: 'asg-actions' },
    offset > 0 ? btn(t('assignments.prev'), () => reload({ offset: Math.max(0, offset - PAGE) })) : '',
    offset + PAGE < view.total ? btn(t('assignments.next'), () => reload({ offset: offset + PAGE })) : '');
  box.replaceChildren(
    h('p', {}, btn(t('assignments.allSections'), () => teachView(box))),
    h('h2', { class: 'asg-title' }, `${view.section.courseCode} ${pick(view.section.courseName) || ''} · ${t('assignments.sectionShort', { n: view.section.section })}`),
    h('div', { class: 'asg-actions' }, btn(t('assignments.newTitle'), () => { work.replaceChildren(editor(view, null, () => reload())); }, 'btn--primary')),
    rows.length ? table(P, [t('assignments.col.title'), t('assignments.col.state'), t('assignments.col.due'), t('assignments.col.handedIn'), ''], rows)
      : h('p', { class: 'asg-message' }, t('assignments.noAssignments')),
    pager,
    work,
  );
  if (view.canSendToGrades) box.append(await gradePanel(view).catch((err) => h('p', { class: 'asg-message' }, asgError(err))));
  const chosen = open && view.items.find((a) => a.id === open);
  if (chosen && chosen.status !== 'draft') await submissionsPanel(work, chosen, () => reload(), refresh);
  return undefined;
}
