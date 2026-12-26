import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon, redraw } from '../core/dom.js';
import { t, pick, getLang } from '../core/i18n.js';
import { formatDate, formatDateTime } from '../core/format.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { skeletons, emptyState, errorState } from '../components/states.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';
import { caseTimeline, caseStatus } from '../components/case-timeline.js';
import { recordCaseDetail } from '../components/record/case-detail.js';
import { caseRows, caseTitle, caseWarnings } from '../components/case-facts.js';
import { holdBanner } from '../components/hold-notice.js';

const PAGE = 20;
const taken = (err) => err.status === 404 || ['case_closed', 'not_your_step'].includes(err.code);
const ERRORS = {
  own_case: 'inbox.error.ownCase',
  case_changed: 'inbox.error.caseChanged',
  case_closed: 'inbox.error.caseClosed',
  already_decided: 'inbox.error.alreadyDecided',
  not_your_step: 'inbox.error.notYourStep',
  not_owner: 'inbox.error.notOwner',
  sign_yourself: 'approvals.error.signYourself',
  not_cancellable: 'approvals.error.notCancellable',
  nothing_to_retry: 'approvals.error.nothingToRetry',
  approval_unavailable: 'approvals.error.unavailable',
  waiting_for_signature: 'sign.block.waiting',
  signature_declined: 'sign.block.declined',
  signature_broken: 'sign.block.broken',
  files_changed_after_signing: 'sign.block.filesChanged',
  answers_changed_after_signing: 'sign.block.answersChanged',
  needs_advisor_signature: 'sign.block.needsAdvisor',
  needs_course_signature: 'sign.block.needsCourse',
  request_changed: 'sign.error.changed',
  no_longer_related: 'sign.error.noLonger',
  nothing_to_sign: 'sign.error.nothing',
  not_allowed_now: 'staff.notNow',
  too_many_open: 'inbox.error.tooManyOpen',
  sign_in_again: 'proof.signInAgain',
};
const errorFor = (err) => (err && ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err));

const params = new URLSearchParams(location.search);
const firstView = (asked, counts, counted) => (asked === 'mine' || (asked !== 'waiting' && counted && !counts.waiting) ? 'mine' : 'waiting');
const state = {
  view: params.get('view') === 'mine' ? 'mine' : 'waiting',
  type: '',
  items: [],
  total: 0,
  selected: new Set(),
  demo: null,
  counts: { waiting: 0, mine: 0 },
  counted: false,
};

start(async () => {
  const { me } = await boot({ page: 'inbox', titleKey: 'inbox.pageTitle' });
  const banner = holdBanner(me);
  if (banner) document.querySelector('.inbox').prepend(banner);
  document.querySelectorAll('#inbox-tabs [role="tab"]').forEach((tab) => tab.addEventListener('click', () => switchView(tab.dataset.view)));
  $('#inbox-all').addEventListener('change', (e) => {
    state.items.forEach((x) => (e.target.checked ? state.selected.add(x.id) : state.selected.delete(x.id)));
    draw();
  });
  $('#inbox-approve').addEventListener('click', approveSelected);
  $('#inbox-more-btn').addEventListener('click', () => load(true));
  $('#inbox-demo-new').addEventListener('click', () => openLeaveForm(null));
  await summary();
  state.view = firstView(params.get('view'), state.counts, state.counted);
  paintTabs();
  await load();
  const open = params.get('open');
  if (open) openCase(open);
});

async function summary() {
  try {
    const s = await api('/workflow/summary');
    state.counts = { waiting: s.waiting, mine: s.mineTotal };
    state.counted = true;
    state.demo = s.demo;
  } catch {
    state.demo = null;
  }
  paintTabs();
  paintMenuCount();
}

function paintMenuCount() {
  if (!state.counted) return;
  const n = state.counts.waiting;
  for (const badge of document.querySelectorAll('.app-nav__count')) {
    badge.hidden = !n;
    badge.textContent = n > 99 ? '99+' : String(n);
    badge.setAttribute('aria-label', t('inbox.navCount', { count: n }));
  }
}

function paintTabs() {
  const counted = (n) => (state.counted ? ` (${n || 0})` : '');
  $('#tab-waiting').textContent = `${t('inbox.tab.waiting')}${counted(state.counts.waiting)}`;
  $('#tab-mine').textContent = `${t('inbox.tab.mine')}${counted(state.counts.mine)}`;
  document.querySelectorAll('#inbox-tabs [role="tab"]').forEach((tab) => tab.setAttribute('aria-selected', String(tab.dataset.view === state.view)));
  $('#inbox-demo').hidden = !(state.view === 'mine' && state.demo);
}

function switchView(view) {
  if (view === state.view) return;
  state.view = view;
  state.type = '';
  state.selected.clear();
  const url = new URL(location.href);
  url.search = view === 'mine' ? '?view=mine' : '';
  history.replaceState(null, '', url);
  paintTabs();
  load();
}

async function load(more = false) {
  const list = $('#inbox-list');
  if (!more) {
    state.items = [];
    list.replaceChildren(...skeletons(3));
  }
  const query = new URLSearchParams({ limit: String(PAGE), offset: String(state.items.length) });
  if (state.view === 'waiting' && state.type) query.set('type', state.type);
  let data;
  try {
    data = await api(`/workflow/${state.view === 'mine' ? 'mine' : 'inbox'}?${query}`);
  } catch (err) {
    list.replaceChildren(errorState(() => load(), err));
    return;
  }
  if (state.view === 'waiting' && state.type && !(data.types || []).some((x) => x.type === state.type)) {
    state.type = '';
    await load();
    return;
  }
  state.items = [...state.items, ...data.items];
  state.total = data.total;
  if (state.view === 'waiting') redraw($('#inbox-types'), () => renderTypes(data.types || []), '[aria-pressed="true"]');
  else $('#inbox-types').hidden = true;
  draw();
}

const placeOf = (id) => Math.max(0, state.items.findIndex((x) => x.id === id));

async function moveOn(place) {
  await summary();
  await load();
  const next = [...$('#inbox-list').querySelectorAll('[data-focus^="open-"]')];
  (next[Math.min(place, next.length - 1)] || $(`#tab-${state.view}`)).focus();
}

function renderTypes(types) {
  const box = $('#inbox-types');
  box.hidden = types.length < 2 && !state.type;
  const all = types.reduce((n, x) => n + x.count, 0);
  const chip = (type, label) => {
    const el = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(state.type === type), 'data-focus': `type-${type}` }, label);
    el.addEventListener('click', () => {
      state.type = type;
      state.selected.clear();
      load();
    });
    return el;
  };
  box.replaceChildren(chip('', t('inbox.allTypes', { count: all })), ...types.map((x) => chip(x.type, `${pick(x.name)} (${x.count})`)));
}

function draw() {
  const list = $('#inbox-list');
  const waiting = state.view === 'waiting';
  const ids = new Set(state.items.map((x) => x.id));
  [...state.selected].forEach((id) => { if (!ids.has(id)) state.selected.delete(id); });
  redraw(list, () => list.replaceChildren(...(state.items.length
    ? state.items.map((x) => row(x, waiting))
    : [emptyState(t(waiting ? 'inbox.empty.waiting' : 'inbox.empty.mine'))])));
  $('#inbox-bulk').hidden = !waiting || !state.items.length;
  $('#inbox-all').checked = state.items.length > 0 && state.items.every((x) => state.selected.has(x.id));
  const approve = $('#inbox-approve');
  approve.disabled = !state.selected.size;
  approve.textContent = t('inbox.approveSelected', { count: state.selected.size });
  $('#inbox-more').hidden = state.items.length >= state.total;
}

function row(x, waiting) {
  const open = h('button', { type: 'button', class: 'btn btn--soft btn--sm', 'data-focus': `open-${x.id}` }, t('inbox.open'));
  open.addEventListener('click', () => openCase(x.id));
  const pickBox = waiting ? h('input', { type: 'checkbox', 'aria-label': t('inbox.pick', { title: caseTitle(x) }), checked: state.selected.has(x.id), 'data-focus': `pick-${x.id}` }) : null;
  if (pickBox) {
    pickBox.addEventListener('change', () => {
      if (pickBox.checked) state.selected.add(x.id);
      else state.selected.delete(x.id);
      draw();
    });
  }
  const subject = x.subject ? `${x.subject.name}${x.subject.studentId ? ` (${x.subject.studentId})` : ''}` : '';
  const step = waiting && x.step ? x.step : null;
  const current = !waiting && x.current && x.current.length ? x.current.map((s) => pick(s.name)).join(', ') : '';
  const late = (step && step.overdue) || (!waiting && x.current && x.current.some((s) => s.overdue));
  const badges = [
    waiting ? null : caseStatus(x.status),
    step ? h('span', { class: 'case-badge' }, t('inbox.stepNow', { step: pick(step.name) })) : null,
    current ? h('span', { class: 'case-badge' }, t('inbox.stepNow', { step: current })) : null,
    x.onBehalfOf ? h('span', { class: 'case-badge' }, t('workflow.onBehalf', { name: x.onBehalfOf.name })) : null,
    late ? h('span', { class: 'case-badge case-badge--warn' }, t('workflow.overdue')) : null,
    step && step.requireProof ? h('span', { class: 'case-badge' }, t('workflow.proofStep')) : null,
  ].filter(Boolean);
  return h('li', { class: `job${late ? ' job--late' : ''}` },
    h('div', { class: 'job__head' },
      h(pickBox ? 'label' : 'span', { class: 'job__pick' }, pickBox),
      h('div', { class: 'job__main' },
        h('p', { class: 'job__title' }, caseTitle(x)),
        h('p', { class: 'job__who' }, [pick(x.typeName), subject].filter(Boolean).join(' · ')),
        h('p', { class: 'job__meta' }, `${x.filedAs || x.reference} · ${t('inbox.sentOn', { date: formatDate(x.filedAt || x.createdAt) })}${step && step.dueAt ? ` · ${t('workflow.due', { date: formatDateTime(step.dueAt) })}` : ''}`),
        h('div', { class: 'job__badges' }, badges)),
      open));
}

async function approveSelected(event) {
  const items = state.items.filter((x) => state.selected.has(x.id)).map((x) => ({ id: x.id, version: x.version }));
  const button = event.currentTarget;
  if (!items.length) return;
  if (!(await confirmBox(t('inbox.bulkConfirm', { count: items.length }), { confirmLabel: t('inbox.approve') }))) return;
  button.setAttribute('aria-busy', 'true');
  const place = placeOf(items[0].id);
  try {
    const out = await withProof((proof) => api('/workflow/bulk', { method: 'POST', body: { items, action: 'approve', ...proof } }));
    const failed = out.results.filter((r) => !r.ok);
    toast(t('inbox.bulkDone', { ok: out.approved, total: items.length }), { tone: failed.length ? 'error' : undefined });
    state.selected.clear();
    await moveOn(place);
  } catch (err) {
    if (err.code !== 'cancelled') toast(errorFor(err), { tone: 'error' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}

function detailRows(c) {
  const rows = [
    [t('inbox.type'), pick(c.typeName)],
    [t('inbox.reference'), c.filedAs || c.reference],
    c.subject ? [t('inbox.caseFor'), `${c.subject.name}${c.subject.studentId ? ` (${c.subject.studentId})` : ''}`] : null,
    c.createdBy && (!c.subject || c.createdBy.id !== c.subject.id) ? [t('inbox.createdBy'), c.createdBy.name] : null,
    c.unit ? [t('inbox.unit'), pick(c.unit)] : null,
    [t('inbox.sent'), formatDateTime(c.filedAt || c.createdAt)],
    ...caseRows(c),
  ].filter(Boolean);
  return h('dl', { class: 'case-facts' }, rows.map(([k, v]) => h('div', { class: 'case-facts__row' }, h('dt', {}, k), h('dd', {}, v))));
}

function decideForm(c, dialog) {
  const allowed = (action) => !Array.isArray(c.can.actions) || c.can.actions.includes(action);
  const note = h('textarea', { class: 'field__input field__input--area', id: 'case-note', rows: 2, maxlength: 1000, placeholder: t('inbox.notePlaceholder') });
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
    if (action === 'approve' && !(await confirmBox([t('inbox.confirmApprove', { title: caseTitle(c) }), ...caseWarnings(c)].join(' · '), { confirmLabel: t('inbox.approve') }))) return;
    if (action === 'reject' && !(await confirmBox(t('inbox.confirmReject', { title: caseTitle(c) }), { danger: true, confirmLabel: t('inbox.reject'), title: t('inbox.confirmRejectTitle') }))) return;
    button.setAttribute('aria-busy', 'true');
    const place = placeOf(c.id);
    try {
      const out = await withProof((proof) => api(`/workflow/cases/${encodeURIComponent(c.id)}/decide`, { method: 'POST', body: { action, version: c.version, note: note.value.trim(), ...proof } }));
      toast(t(`inbox.done.${action}`));
      dialog.close();
      if (c.type === 'grades.appeal' && out.case && out.case.status === 'approved') {
        location.assign(`/grade-entry?fix=${encodeURIComponent(c.id)}#changes`);
        return;
      }
      await moveOn(place);
    } catch (err) {
      if (err.code === 'cancelled') return;
      if (taken(err)) {
        toast(t('inbox.error.decidedByOther'), { tone: 'error' });
        dialog.close();
        await moveOn(place);
        return;
      }
      formError.textContent = errorFor(err);
      formError.hidden = false;
      if (err.code === 'case_changed') {
        dialog.close();
        openCase(c.id);
      }
    } finally {
      button.removeAttribute('aria-busy');
    }
  };
  return h('section', { class: 'case-decide', 'aria-labelledby': 'case-decide-title' },
    h('h3', { class: 'case-decide__title', id: 'case-decide-title' }, t('inbox.yourDecision')),
    c.can.onBehalfOf ? h('p', { class: 'case-decide__note' }, t('inbox.decideOnBehalf', { name: c.can.onBehalfOf.name })) : null,
    c.can.requireProof ? h('p', { class: 'case-decide__note' }, t('inbox.proofHint')) : null,
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'case-note' }, t('inbox.note')), note, noteError),
    formError,
    h('div', { class: 'job__actions' },
      allowed('approve') ? h('button', { type: 'button', class: 'btn btn--primary btn--sm', onclick: decide('approve') }, icon('check'), h('span', {}, t('inbox.approve'))) : null,
      allowed('return') ? h('button', { type: 'button', class: 'btn btn--soft btn--sm', onclick: decide('return') }, icon('refresh'), h('span', {}, t('inbox.return'))) : null,
      allowed('reject') ? h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm', onclick: decide('reject') }, icon('x'), h('span', {}, t('inbox.reject'))) : null));
}

function ownerTools(c, dialog) {
  const tools = [];
  if (c.can.change && state.demo && c.type === state.demo && c.status === 'returned') {
    const edit = h('button', { type: 'button', class: 'btn btn--primary btn--sm' }, icon('pen'), h('span', {}, t('inbox.demo.edit')));
    edit.addEventListener('click', () => {
      dialog.close();
      openLeaveForm(c);
    });
    tools.push(edit);
  }
  if (c.can.cancel) {
    const cancel = h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm' }, t('inbox.cancel'));
    cancel.addEventListener('click', async () => {
      if (!(await confirmBox(t('inbox.cancelConfirm', { title: caseTitle(c) }), { danger: true, confirmLabel: t('inbox.cancel'), cancelLabel: t('inbox.keep') }))) return;
      cancel.setAttribute('aria-busy', 'true');
      try {
        await api(`/workflow/cases/${encodeURIComponent(c.id)}/cancel`, { method: 'POST', body: {} });
        toast(t('inbox.cancelled'));
        dialog.close();
        await summary();
        await load();
      } catch (err) {
        toast(errorFor(err), { tone: 'error' });
      } finally {
        cancel.removeAttribute('aria-busy');
      }
    });
    tools.push(cancel);
  }
  return tools.length ? h('div', { class: 'job__actions' }, tools) : null;
}

function effectNote(c, dialog) {
  const e = c.effect;
  if (!e || e.state === 'done') return null;
  const words = e.state === 'waiting' ? t(e.until ? 'approvals.effect.waitingUntil' : 'approvals.effect.waiting', { until: e.until ? formatDateTime(e.until) : '' })
    : t(e.state === 'stuck' ? 'approvals.effect.stuck' : 'approvals.effect.pending');
  const text = h('p', { class: 'case-decide__note', role: 'status' }, words);
  if (!c.can.retry) return text;
  const retry = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, icon('refresh'), h('span', {}, t('approvals.effect.retry')));
  retry.addEventListener('click', async () => {
    retry.setAttribute('aria-busy', 'true');
    try {
      const out = await api(`/workflow/cases/${encodeURIComponent(c.id)}/retry`, { method: 'POST', body: {} });
      const state = out.effect ? out.effect.state : '';
      toast(t(state === 'done' ? 'approvals.effect.done' : state === 'waiting' ? 'approvals.effect.waiting' : 'approvals.effect.failed'), { tone: state === 'done' ? undefined : 'error' });
      dialog.close();
      if (out.case && Array.isArray(out.case.steps)) openCase(c.id);
      else {
        await summary();
        await load();
      }
    } catch (err) {
      toast(errorFor(err), { tone: 'error' });
    } finally {
      retry.removeAttribute('aria-busy');
    }
  });
  return h('div', { class: 'job__actions' }, text, retry);
}

async function openCase(id) {
  let c;
  try {
    c = (await api(`/workflow/cases/${encodeURIComponent(id)}?lang=${getLang()}`)).case;
  } catch (err) {
    toast(errorFor(err), { tone: 'error' });
    return;
  }
  const close = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('common.close'));
  const dialog = h('dialog', { class: 'sheet sheet--case', 'aria-labelledby': 'case-title' });
  dialog.append(
    h('div', { class: 'sheet__body' },
      h('div', { class: 'case-head' },
        h('div', { class: 'case-head__main' },
          h('h2', { class: 'sheet__title', id: 'case-title' }, caseTitle(c)),
          caseStatus(c.status)),
        close),
      detailRows(c),
      recordCaseDetail(c),
      h('h3', { class: 'case-decide__title' }, t('workflow.steps')),
      caseTimeline(c),
      effectNote(c, dialog),
      c.href ? h('a', { class: 'btn btn--outline btn--sm', href: c.href }, t('approvals.openRecord')) : null,
      c.can.decide ? decideForm(c, dialog) : null,
      ownerTools(c, dialog)));
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

function openLeaveForm(existing) {
  const p = existing ? Object.fromEntries(existing.details.map((d) => [d.label.en.toLowerCase(), d.value])) : {};
  const input = (id, attrs) => h('input', { class: 'field__input', id, ...attrs });
  const from = input('leave-from', { type: 'date', value: p.from || '', required: true });
  const to = input('leave-to', { type: 'date', value: p.to || '', required: true });
  const reason = h('textarea', { class: 'field__input field__input--area', id: 'leave-reason', rows: 3, maxlength: 500, required: true });
  reason.value = p.reason || '';
  const err = (key) => h('p', { class: 'field__error', id: `leave-${key}-error`, hidden: true });
  const field = (id, key, el) => h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, t(`inbox.demo.${key}`)), el, err(key));
  const formError = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const save = h('button', { type: 'submit', class: 'btn btn--primary' }, t(existing ? 'inbox.demo.resend' : 'inbox.demo.submit'));
  const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, t('common.cancel'));
  const form = h('form', { class: 'sheet__body', novalidate: true },
    h('h2', { class: 'sheet__title', id: 'leave-title' }, t('inbox.demo.title')),
    h('p', { class: 'sheet__intro' }, t('inbox.demo.hint')),
    h('div', { class: 'field-grid' }, field('leave-from', 'from', from), field('leave-to', 'to', to)),
    field('leave-reason', 'reason', reason),
    formError,
    h('div', { class: 'sheet__actions' }, cancel, save));
  const dialog = h('dialog', { class: 'sheet', 'aria-labelledby': 'leave-title' }, form);
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    formError.hidden = true;
    for (const key of ['from', 'to', 'reason']) dialog.querySelector(`#leave-${key}-error`).hidden = true;
    save.setAttribute('aria-busy', 'true');
    try {
      const body = { from: from.value, to: to.value, reason: reason.value.trim() };
      const path = existing ? `/workflow/demo/leave/${encodeURIComponent(existing.id)}` : '/workflow/demo/leave';
      const out = await api(path, { method: 'POST', body });
      dialog.close();
      toast(t('inbox.demo.sent'));
      await summary();
      if (state.view === 'mine') await load();
      else switchView('mine');
      openCase(out.case.id);
    } catch (e) {
      const fields = (e.code === 'invalid_fields' && e.data && e.data.fields) || null;
      if (fields) {
        for (const [key, code] of Object.entries(fields)) {
          const el = dialog.querySelector(`#leave-${key}-error`);
          if (!el) continue;
          el.textContent = t(code === 'required' ? 'inbox.demo.required' : 'inbox.demo.invalid');
          el.hidden = false;
        }
      } else {
        formError.textContent = errorFor(e);
        formError.hidden = false;
      }
    } finally {
      save.removeAttribute('aria-busy');
    }
  });
  document.body.append(dialog);
  dialog.showModal();
  from.focus();
}
