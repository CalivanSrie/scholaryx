import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDate, formatDateTime } from '../core/format.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';
import { caseTimeline, caseStatus } from '../components/case-timeline.js';
import { caseRows } from '../components/case-facts.js';

const ERRORS = {
  sheet_changed: 'gradestaff.error.sheetChanged',
  sheet_locked: 'gradestaff.error.sheetLocked',
  entry_changed: 'gradestaff.error.entryChanged',
  letter_not_allowed: 'gradestaff.error.letterNotAllowed',
  reason_required: 'gradestaff.error.reasonRequired',
  incomplete: 'gradestaff.error.incomplete',
  case_closed: 'gradestaff.error.caseClosed',
  not_published: 'gradestaff.error.notPublished',
  change_open: 'gradestaff.error.changeOpen',
  grade_changed: 'gradestaff.error.gradeChanged',
  grade_sheet_changed: 'gradestaff.error.gradeSheetChanged',
  invalid_fields: 'gradestaff.error.invalidFields',
  case_changed: 'inbox.error.caseChanged',
  already_decided: 'inbox.error.alreadyDecided',
  not_your_step: 'inbox.error.notYourStep',
  sign_in_again: 'proof.signInAgain',
};

const taken = (err) => err.status === 404 || ['case_closed', 'not_your_step'].includes(err.code);

const FIELDS = { weights_total: 'gradestaff.field.weightsTotal', cutoffs_order: 'gradestaff.field.cutoffsOrder' };

export function gradeError(err) {
  if (err && err.code === 'invalid_fields' && err.data && err.data.fields) {
    const codes = Object.values(err.data.fields).filter((v) => typeof v === 'string' && FIELDS[v]);
    if (codes.length) return [...new Set(codes)].map((v) => t(FIELDS[v])).join(' ');
  }
  return err && ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err);
}

export const scaleList = (scale) => (Array.isArray(scale) ? scale : (scale && Array.isArray(scale.scale) ? scale.scale : []));

export function keepSheetVersion(sheet, out) {
  if (sheet && out && Number.isInteger(out.sheetVersion)) sheet.version = out.sheetVersion;
}

export function studentLabel(student) {
  if (student == null) return '';
  if (typeof student !== 'object') return String(student);
  const name = typeof student.name === 'string' ? student.name : '';
  const code = student.studentId == null ? '' : String(student.studentId);
  if (name && code) return `${name} (${code})`;
  return name || code || (student.id == null ? '' : String(student.id));
}

export const termName = (term) => (term ? pick(term.name) || term.id : '');

export const statusChip = (status) => h('span', { class: `gs-chip gs-chip--${status}` }, t(`gradestaff.status.${status}`));

export const releaseBadge = (item) => (item && item.status === 'approved' && item.releaseOn ? h('span', { class: 'case-badge' }, t('gradestaff.status.releaseOn', { date: formatDate(item.releaseOn) })) : null);

export function sectionTitle(item) {
  return [item.courseCode, pick(item.courseName)].filter(Boolean).join(' ');
}

export function dateOrDash(value) {
  return value ? formatDate(value) : '—';
}

export function fact(label, value) {
  return h('div', { class: 'gs-fact' }, h('dt', {}, label), h('dd', {}, value));
}

export function notice(text, tone = 'info') {
  return h('p', { class: `gs-notice gs-notice--${tone}`, role: 'status' }, text);
}

export function busy(button, on) {
  if (on) button.setAttribute('aria-busy', 'true');
  else button.removeAttribute('aria-busy');
}

export function field(id, label, control, hint = '') {
  return h('div', { class: 'field' },
    h('label', { class: 'field__label', for: id }, label),
    control,
    hint ? h('p', { class: 'field__hint' }, hint) : null);
}

export function returnedNote(returned) {
  if (!returned) return null;
  const system = returned.stepId === 'system';
  const text = system ? t('gradestaff.returned.system') : t('gradestaff.returned.by', { name: returned.byName || t('workflow.someone'), date: formatDate(returned.at) });
  return h('div', { class: 'gs-returned', role: 'status' },
    icon('alert', 'icon--sm'),
    h('div', {},
      h('p', { class: 'gs-returned__head' }, text),
      returned.note && !system ? h('p', { class: 'gs-returned__note' }, returned.note) : null));
}

function detailRows(c) {
  const rows = [
    [t('inbox.type'), pick(c.typeName)],
    [t('inbox.reference'), c.reference],
    c.createdBy ? [t('inbox.createdBy'), c.createdBy.name] : null,
    c.unit ? [t('inbox.unit'), pick(c.unit)] : null,
    [t('inbox.sent'), formatDateTime(c.createdAt)],
    ...caseRows(c),
  ].filter(Boolean);
  return h('dl', { class: 'case-facts' }, rows.map(([k, v]) => h('div', { class: 'case-facts__row' }, h('dt', {}, k), h('dd', {}, v))));
}

function decideForm(c, dialog, done, approved) {
  const allowed = (action) => !Array.isArray(c.can.actions) || c.can.actions.includes(action);
  const note = h('textarea', { class: 'field__input field__input--area', id: 'gs-case-note', rows: 2, maxlength: 1000, placeholder: t('inbox.notePlaceholder') });
  const noteError = h('p', { class: 'form-error', role: 'alert', hidden: true }, t('inbox.noteNeeded'));
  const formError = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const decide = (action) => async (event) => {
    noteError.hidden = true;
    formError.hidden = true;
    if (action !== 'approve' && !note.value.trim()) {
      noteError.hidden = false;
      note.focus();
      return;
    }
    const button = event.currentTarget;
    if (action === 'approve' && !(await confirmBox(t('inbox.confirmApprove', { title: pick(c.title) }), { confirmLabel: t('inbox.approve') }))) return;
    if (action === 'reject' && !(await confirmBox(t('inbox.confirmReject', { title: pick(c.title) }), { danger: true, confirmLabel: t('inbox.reject'), title: t('inbox.confirmRejectTitle') }))) return;
    busy(button, true);
    try {
      const out = await withProof((proof) => api(`/workflow/cases/${encodeURIComponent(c.id)}/decide`, { method: 'POST', body: { action, version: c.version, note: note.value.trim(), ...proof } }));
      toast(t(`inbox.done.${action}`));
      dialog.close();
      if (done) done();
      if (approved && out.case && out.case.status === 'approved') approved();
    } catch (err) {
      if (err.code === 'cancelled') return;
      if (taken(err)) {
        toast(t('inbox.error.decidedByOther'), { tone: 'error' });
        dialog.close();
        if (done) done();
        return;
      }
      formError.textContent = gradeError(err);
      formError.hidden = false;
    } finally {
      busy(button, false);
    }
  };
  return h('section', { class: 'case-decide', 'aria-labelledby': 'gs-decide-title' },
    h('h3', { class: 'case-decide__title', id: 'gs-decide-title' }, t('inbox.yourDecision')),
    c.can.requireProof ? h('p', { class: 'case-decide__note' }, t('inbox.proofHint')) : null,
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'gs-case-note' }, t('inbox.note')), note, noteError),
    formError,
    h('div', { class: 'job__actions' },
      allowed('approve') ? h('button', { type: 'button', class: 'btn btn--primary btn--sm', onclick: decide('approve') }, icon('check'), h('span', {}, t('inbox.approve'))) : null,
      allowed('return') ? h('button', { type: 'button', class: 'btn btn--soft btn--sm', onclick: decide('return') }, icon('refresh'), h('span', {}, t('inbox.return'))) : null,
      allowed('reject') ? h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm', onclick: decide('reject') }, icon('x'), h('span', {}, t('inbox.reject'))) : null));
}

export async function openCaseDialog(caseId, { done = null, approved = null, extra = null, decide = true } = {}) {
  let c;
  try {
    c = (await api(`/workflow/cases/${encodeURIComponent(caseId)}`)).case;
  } catch (err) {
    toast(gradeError(err), { tone: 'error' });
    return null;
  }
  const close = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('common.close'));
  const dialog = h('dialog', { class: 'sheet sheet--case', 'aria-labelledby': 'gs-case-title' });
  dialog.append(h('div', { class: 'sheet__body' },
    h('div', { class: 'case-head' },
      h('div', { class: 'case-head__main' },
        h('h2', { class: 'sheet__title', id: 'gs-case-title' }, pick(c.title)),
        caseStatus(c.status)),
      close),
    detailRows(c),
    extra,
    h('h3', { class: 'case-decide__title' }, t('workflow.steps')),
    caseTimeline(c),
    decide && c.can.decide ? decideForm(c, dialog, done, approved) : null));
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

export function openSheetDialog(titleText, ...body) {
  const close = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('common.close'));
  const dialog = h('dialog', { class: 'sheet sheet--case', 'aria-labelledby': 'gs-dlg-title' },
    h('div', { class: 'sheet__body' },
      h('div', { class: 'case-head' },
        h('h2', { class: 'sheet__title', id: 'gs-dlg-title' }, titleText),
        close),
      ...body));
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

export async function loadScope(path = '') {
  const out = { terms: [], units: [], currentTermId: '' };
  if (path) {
    try {
      const data = await api(path);
      return { terms: data.terms || [], units: data.units || [], currentTermId: data.currentTermId || '' };
    } catch {
      return out;
    }
  }
  try {
    const data = await api('/academics/terms');
    out.terms = data.terms || [];
    out.currentTermId = data.currentTermId || '';
    if (!data.staff) return out;
  } catch {
    return { ...out, failed: true };
  }
  try {
    out.units = (await api('/academics/overview')).units || [];
  } catch {
    out.units = [];
  }
  return out;
}

export function filterBar(scope, { unit = true, onChange }) {
  const id = filterBar.n;
  filterBar.n += 1;
  const termList = [...scope.terms].reverse();
  const term = termList.length
    ? h('select', { class: 'field__input', id: `gs-term-${id}` }, h('option', { value: '' }, t('gradestaff.filter.currentTerm')), termList.map((x) => h('option', { value: x.id }, `${termName(x)} (${x.id})`)))
    : h('input', { class: 'field__input', id: `gs-term-${id}`, maxlength: 20, autocomplete: 'off', placeholder: t('gradestaff.filter.termPlaceholder') });
  const unitBox = unit && scope.units.length
    ? h('select', { class: 'field__input', id: `gs-unit-${id}` }, h('option', { value: '' }, t('gradestaff.filter.allUnits')), scope.units.map((u) => h('option', { value: u.id }, `${pick(u.name)}${u.code ? ` (${u.code})` : ''}`)))
    : null;
  const fire = () => onChange();
  term.addEventListener('change', fire);
  if (unitBox) unitBox.addEventListener('change', fire);
  return {
    el: h('div', { class: 'go-filters' },
      field(term.id, t('gradestaff.filter.term'), term),
      unitBox ? field(unitBox.id, t('gradestaff.filter.unit'), unitBox) : null,
      scope.failed ? h('p', { class: 'field__hint', role: 'status' }, t('academics.terms.notLoaded')) : null),
    values: () => ({ termId: term.value.trim(), unitId: unitBox ? unitBox.value : '' }),
    setTerm: (id) => { term.value = id; },
  };
}
filterBar.n = 1;

export const queryOf = (params) => {
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== '' && value != null) q.set(key, String(value));
  const text = q.toString();
  return text ? `?${text}` : '';
};

export function moreButton(onClick) {
  const more = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('inbox.more'));
  more.addEventListener('click', async () => {
    busy(more, true);
    try {
      await onClick();
    } finally {
      busy(more, false);
    }
  });
  return h('div', { class: 'inbox-more' }, more);
}

export const fixed = (value, decimals) => (value == null || Number.isNaN(Number(value)) ? '—' : Number(value).toFixed(decimals));
