import { boot, start } from '../core/boot.js';
import { api, uploadFile } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDate } from '../core/format.js';
import { errorText } from '../core/errors.js';
import { withProof } from '../components/proof-dialog.js';
import { showRefusal, clearRefusal } from '../core/field-errors.js';
import { setUpTabs, table, field, caseLink, failed, say } from './office-tabs.js';

const P = 'ab';
const CASE_ID = /^[\w-]{1,64}$/;
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
const dates = (r) => (r.from ? `${formatDate(r.from)}${r.to && r.to !== r.from ? ` – ${formatDate(r.to)}` : ''}` : '-');

function requestForm(data, onDone) {
  const kind = h('select', {}, ...['class', 'missed_exam', 'term_leave'].map((k) => h('option', { value: k }, t(`absences.kind.${k}`))));
  const sections = data.sections.map((s) => h('input', { type: 'checkbox', value: s.id, 'data-label': `${s.courseCode} ${s.section}` }));
  const slot = h('select', {}, h('option', { value: '' }, '-'), ...data.missable.map((s) => h('option', { value: s.id }, `${s.courseCode} ${t(`exams.kind.${s.kind}`)} ${formatDate(s.date)}`)));
  const term = h('select', {}, ...data.terms.filter((x) => x.status === 'planning' || x.status === 'registration').map((x) => h('option', { value: x.id }, pick(x.name) || x.id)));
  const from = h('input', { type: 'date', value: today() });
  const to = h('input', { type: 'date', value: today() });
  const reason = h('select', {}, ...data.reasons.map((r) => h('option', { value: r }, t(`absences.reason.${r}`))));
  const note = h('textarea', { rows: '3', maxlength: '1000' });
  const share = h('input', { type: 'checkbox' });
  const file = h('input', { type: 'file', accept: 'application/pdf,image/jpeg,image/png', multiple: true });
  const sectionBox = h('div', { class: 'ab-checks', role: 'group', 'aria-label': t('absences.sections') }, ...sections.map((b) => h('label', { class: 'ab-check' }, b, h('span', {}, b.dataset.label))));
  const classPart = h('fieldset', {}, h('legend', {}, t('absences.sections')), sectionBox, field(t('absences.from'), from), field(t('absences.to'), to));
  const examPart = field(t('absences.exam'), slot);
  const termPart = field(t('absences.term'), term);
  const sync = () => {
    classPart.hidden = kind.value !== 'class';
    examPart.hidden = kind.value !== 'missed_exam';
    termPart.hidden = kind.value !== 'term_leave';
  };
  sync();
  const error = h('p', { class: 'ab-message', role: 'alert', hidden: true });
  const inputs = { from, to, sectionIds: sectionBox, examSlotId: slot, termId: term, reasonCode: reason, note, evidenceIds: file };
  kind.addEventListener('change', () => {
    sync();
    clearRefusal(inputs, error);
  });
  const form = h('form', { class: 'ab-form' }, field(t('absences.kindLabel'), kind), classPart, examPart, termPart, field(t('absences.reasonLabel'), reason), field(t('absences.note'), note),
    h('label', { class: 'ab-check' }, share, h('span', {}, t('absences.share'))), field(t('absences.evidence'), file), error,
    h('div', { class: 'ab-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('absences.send'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const submit = form.querySelector('button[type="submit"]');
    submit.setAttribute('aria-busy', 'true');
    try {
      const evidenceIds = [];
      for (const f of [...file.files].slice(0, 5)) evidenceIds.push((await uploadFile('/absences/me/evidence', f, 'student')).evidence.id);
      const base = { kind: kind.value, reasonCode: reason.value, note: note.value, shareNote: share.checked, evidenceIds };
      const body = kind.value === 'class' ? { ...base, termId: data.termId, from: from.value, to: to.value, sectionIds: sections.filter((b) => b.checked).map((b) => b.value) }
        : kind.value === 'missed_exam' ? { ...base, examSlotId: slot.value } : { ...base, termId: term.value };
      await api('/absences/me/requests', { method: 'POST', body });
      onDone();
    } catch (err) {
      const order = err && err.data && err.data.fields;
      if (order && order.to === 'invalid' && to.value) order.to = to.value < from.value ? 'before_start' : 'too_long';
      showRefusal({ inputs, err, box: error });
    } finally {
      submit.removeAttribute('aria-busy');
    }
  });
  return form;
}

async function mine(box) {
  const data = await api('/absences/me');
  const rows = data.requests.map((r) => {
    const withdraw = h('button', { type: 'button', class: 'btn btn--outline btn--sm', hidden: r.status !== 'pending' }, t('absences.withdraw'));
    withdraw.addEventListener('click', async () => {
      try {
        await api(`/absences/requests/${encodeURIComponent(r.id)}/withdraw`, { method: 'POST', body: {} });
        mine(box);
      } catch (err) {
        failed(P, err);
      }
    });
    const links = h('span', {}, ...r.evidenceIds.map((f, i) => h('a', { href: `/api/absences/requests/${encodeURIComponent(r.id)}/evidence/${encodeURIComponent(f)}` }, `${t('absences.evidence')} ${i + 1} `)));
    return [t(`absences.kind.${r.kind}`), r.termId, dates(r), t(`absences.reason.${r.reasonCode}`), h('span', {}, t(`absences.status.${r.status}`), ' ', links), withdraw];
  });
  box.replaceChildren(
    h('h2', { class: 'ab-title' }, t('absences.newTitle')),
    requestForm(data, () => { say(P, t('absences.sent')); mine(box); }),
    h('h2', { class: 'ab-title' }, t('absences.myTitle')),
    rows.length ? table(P, [t('absences.kindLabel'), t('absences.term'), t('absences.col.dates'), t('absences.reasonLabel'), t('absences.col.status'), ''], rows) : h('p', { class: 'empty' }, t('absences.none')),
  );
}

async function teaching(box) {
  const data = await api('/absences/teaching');
  const rows = data.items.map((r) => [r.student ? `${r.student.studentId} ${r.student.name}` : '', r.courses.map((c) => `${c.courseCode} ${c.section}`).join(', '), t(`absences.kind.${r.kind}`), dates(r),
    t(`absences.reason.${r.reasonCode}`), r.note || '', h('div', {}, ...r.caseIds.map((c) => h('div', {}, t(`absences.status.${c.status}`), ' ', c.status === 'pending' ? caseLink(c.caseId) : '')))]);
  box.replaceChildren(rows.length ? table(P, [t('absences.col.student'), t('absences.sections'), t('absences.kindLabel'), t('absences.col.dates'), t('absences.reasonLabel'), t('absences.note'), t('absences.col.status')], rows) : h('p', { class: 'empty' }, t('absences.none')));
}

async function office(box) {
  const data = await api('/absences/office');
  const rows = data.items.map((r) => [r.student ? `${r.student.studentId} ${r.student.name}` : '', t(`absences.kind.${r.kind}`), r.termId, dates(r), t(`absences.status.${r.status}`), h('div', {}, ...r.caseIds.map((c) => caseLink(c.caseId)))]);
  const follow = data.recordStatus.map((x) => {
    const ask = h('button', { type: 'button', class: 'btn btn--outline btn--sm', hidden: !data.canAskStatus }, t('absences.askStatus'));
    ask.addEventListener('click', async () => {
      try {
        await withProof((proof) => api(`/absences/requests/${encodeURIComponent(x.absenceId)}/record-status`, { method: 'POST', body: { ...proof } }));
        say(P, t('absences.asked'));
      } catch (err) {
        failed(P, err);
      }
    });
    return [x.student ? `${x.student.studentId} ${x.student.name}` : '', x.termId, x.current || '-', t(`absences.target.${x.target}`), ask];
  });
  box.replaceChildren(
    rows.length ? table(P, [t('absences.col.student'), t('absences.kindLabel'), t('absences.term'), t('absences.col.dates'), t('absences.col.status'), t('absences.col.case')], rows) : h('p', { class: 'empty' }, t('absences.none')),
    ...(follow.length ? [h('h2', { class: 'ab-title' }, t('absences.recordStatus')), table(P, [t('absences.col.student'), t('absences.term'), t('absences.col.current'), t('absences.col.target'), ''], follow)] : []),
  );
}

async function settingsView(box) {
  const data = await api('/absences/settings');
  const inputs = {};
  const rows = Object.keys(data.settings).map((k) => {
    inputs[k] = h('input', { type: 'number', step: '1', min: '0', value: String(data.settings[k]) });
    return field(t(`absences.setting.${k}`), inputs[k]);
  });
  const error = h('p', { class: 'ab-message', role: 'alert', hidden: true });
  const form = h('form', { class: 'ab-form' }, ...rows, error, h('div', { class: 'ab-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('absences.save'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    try {
      await withProof((proof) => api('/absences/settings', { method: 'POST', body: { ...Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, Number(el.value)])), ...proof } }));
      say(P, t('absences.saved'));
    } catch (err) {
      error.textContent = errorText(err);
      error.hidden = false;
    }
  });
  box.replaceChildren(form);
}

start(async () => {
  const { me } = await boot({ page: 'absences', titleKey: 'absences.pageTitle' });
  const a = (me && me.absences) || {};
  const caseId = new URLSearchParams(location.search).get('case');
  if (caseId && CASE_ID.test(caseId)) {
    const box = $('#ab-view-case');
    box.hidden = false;
    box.replaceChildren(caseLink(caseId));
  }
  const show = setUpTabs(P, 'absences', [a.own ? 'mine' : '', a.teacher ? 'teaching' : '', a.office ? 'office' : '', a.settings ? 'settings' : ''], { mine, teaching, office, settings: settingsView });
  await show();
  window.addEventListener('hashchange', show);
});
