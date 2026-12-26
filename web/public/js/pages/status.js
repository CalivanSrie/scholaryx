// STS — progress of each request: sent → in progress → approved, or needs a fix (or cancelled)
import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon, debounce } from '../core/dom.js';
import { t, pick, secondTitle } from '../core/i18n.js';
import { formatDate, formatDateTime } from '../core/format.js';
import { skeletons, emptyState, errorState } from '../components/states.js';
import { toast } from '../core/toast.js';
import { openFileDialog } from '../components/file-dialog.js';
import { uploadAll, tagTeachers } from '../components/request-action.js';
import { signerList, openSignerPicker, signErrorKey } from '../components/signers.js';
import { featureOn } from '../core/features.js';
import { fileList, timeline, messageThread, messagesFrom, formAnswers } from '../components/request-parts.js';
import { formFill } from '../components/form-fill.js';
import { contactBox } from '../components/request-contact.js';
import { errorText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';

const FILTERS = ['', 'submitted', 'processing', 'attention', 'approved', 'rejected', 'cancelled'];
const params = new URLSearchParams(location.search);
const initial = params.get('filter');
const state = { q: '', status: FILTERS.includes(initial) ? initial : '', open: new Set(params.get('open') ? [params.get('open')] : []) };
let seq = 0;
let scrollTo = params.get('open') || '';

let canAsk = false; // a teacher to ask for a signature (GET /api/me → canAskTeacher)

start(async () => {
  const { me } = await boot({ page: 'status', titleKey: 'status.pageTitle' });
  canAsk = Boolean(me && me.canAskTeacher);

  const search = $('#search');
  search.addEventListener('input', debounce(() => {
    state.q = search.value.trim();
    loadList();
  }));

  renderFilters();
  loadList();
});

function renderFilters() {
  const wrap = $('#filters');
  wrap.replaceChildren(
    ...FILTERS.map((f) => {
      const chip = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(f === state.status), dataset: { status: f } },
        f ? t(`status.step.${f}`) : t('common.all'));
      chip.addEventListener('click', () => {
        state.status = f;
        wrap.querySelectorAll('.chip').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.status === f)));
        const url = new URL(location.href);
        if (f) url.searchParams.set('filter', f);
        else url.searchParams.delete('filter');
        url.searchParams.delete('open');
        history.replaceState(null, '', url);
        loadList();
      });
      return chip;
    }),
  );
}

async function loadList() {
  const list = $('#status-list');
  const mine = ++seq;
  list.replaceChildren(...skeletons(3));
  const qs = new URLSearchParams();
  if (state.q) qs.set('q', state.q);
  if (state.status) qs.set('status', state.status);
  try {
    const { requests } = await api(`/requests?${qs}`);
    if (mine !== seq) return;
    if (!requests.length) {
      const nothingYet = !state.q && !state.status;
      list.replaceChildren(
        emptyState(
          state.q ? t('common.noResults', { q: state.q }) : nothingYet ? t('status.empty') : t('common.empty'),
          nothingYet ? { href: '/hub', label: t('status.browse') } : null,
        ),
      );
      return;
    }
    list.replaceChildren(...requests.map(statusCard));
    // Opened from a notification: show that one.
    if (scrollTo) {
      const card = document.getElementById(`req-${scrollTo}`);
      scrollTo = '';
      if (card) card.scrollIntoView({ block: 'start', behavior: 'smooth' });
      else if (!state.q && !state.status) toast(t('common.notFound'), { tone: 'error' });
    }
  } catch (err) {
    if (mine === seq) list.replaceChildren(errorState(loadList, err));
  }
}

/** Which steps are done, current or failed. */
function stepsFor(status) {
  switch (status) {
    case 'approved':
      return [['submitted', 'done'], ['processing', 'done'], ['approved', 'done']];
    case 'processing':
      return [['submitted', 'done'], ['processing', 'current'], ['approved', 'todo']];
    case 'attention':
      return [['submitted', 'done'], ['processing', 'current'], ['attention', 'error']];
    case 'cancelled':
      return [['submitted', 'done'], ['cancelled', 'error']];
    case 'rejected':
      return [['submitted', 'done'], ['processing', 'done'], ['rejected', 'error']];
    default:
      return [['submitted', 'done'], ['processing', 'todo'], ['approved', 'todo']];
  }
}

function refusedBy(r) {
  const latest = new Map((featureOn('signatures') ? r.signers || [] : []).map((s) => [s.userId, s]));
  if ([...latest.values()].some((s) => s.status === 'waiting')) return '';
  const refused = [...latest.values()].find((s) => s.status === 'declined');
  return refused ? refused.name : '';
}

const DOT_ICON = { done: 'check', error: 'x' };

function statusCard(r) {
  const title = r.item ? pick(r.item.title) : r.reference;
  const second = r.item ? secondTitle(r.item.title) : null;
  const tone = r.status === 'attention' || r.status === 'rejected' ? 'tile--danger' : r.status === 'approved' ? 'tile--success' : '';
  const fromStaff = messagesFrom(r.history, 'staff');

  const stepper = h('ol', { class: 'stepper' },
    stepsFor(r.status).map(([key, s]) =>
      h('li', { class: `step step--${s}`, 'aria-current': s === 'current' ? 'step' : null },
        h('span', { class: 'step__dot' }, DOT_ICON[s] ? icon(DOT_ICON[s]) : null),
        h('span', { class: 'step__label' }, t(`status.step.${key}`)),
      ),
    ),
  );

  const open = r.status === 'submitted' || r.status === 'attention';
  const detailsId = `details-${r.id}`;
  const thread = messageThread({
    history: r.history,
    me: 'student',
    canSend: r.status !== 'cancelled',
    onSend: async (text) => {
      await api(`/requests/${encodeURIComponent(r.id)}/messages`, { method: 'POST', body: { text } });
      toast(t('msg.sent'));
      state.open.add(r.id);
      await loadList();
      return true;
    },
  });
  const details = h('div', { class: 'details', id: detailsId, hidden: !state.open.has(r.id) },
    h('dl', { class: 'details__facts' },
      h('dt', {}, t('status.reference')), h('dd', {}, r.reference),
      h('dt', {}, t('status.lastUpdate')), h('dd', {}, formatDateTime(r.updatedAt)),
      r.assignee ? [h('dt', {}, t('staff.handledBy')), h('dd', {}, r.assignee.name)] : null,
    ),
    r.hasContact ? contactBox('/requests/' + encodeURIComponent(r.id) + '/contact') : null,
    formAnswers(r.form, { title, reference: r.reference }),
    fileList(r.files, 'student'),
    thread,
    h('p', { class: 'details__heading' }, t('status.history')),
    timeline(r.history),
  );
  const closed = r.status === 'cancelled' || r.status === 'rejected';
  const signers = signerList((r.signers || []).filter((s) => !closed || s.status !== 'waiting'), {
    canRemove: (s) => open && s.status === 'waiting' && s.addedByRole === 'student',
    onRemove: (s) => removeSigner(r, s),
  });

  // What the student can do now: one main action, the others smaller beside each other.
  const main = [];
  const more = [];
  const last = [];
  if (r.status === 'attention') {
    const fix = h('button', { type: 'button', class: 'btn btn--primary btn--block' }, icon('send'), h('span', {}, t('files.resend')));
    fix.addEventListener('click', () => resend(r));
    main.push(fix);
  }
  if (r.status === 'rejected') {
    more.push(h('a', { class: 'btn btn--outline btn--sm', href: '/request' }, icon('send'), h('span', {}, t('s4.requestAgain'))));
  }
  if (open) {
    const add = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, icon('folder'), h('span', {}, t('files.addMore')));
    add.addEventListener('click', () => addFiles(r));
    const ask = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, icon('pen'), h('span', {}, t('sign.addTeacher')));
    ask.addEventListener('click', () => openSignerPicker({
      optionsUrl: '/me/signer-options',
      exclude: (r.signers || []).filter((s) => s.status === 'waiting').map((s) => s.userId),
      onPick: async (choice) => {
        if (!(await tagTeachers(r.id, [choice]))) toast(t('sign.asked', { name: choice.teacher.name }));
        await loadList();
      },
    }));
    const cancel = h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm' }, icon('x'), h('span', {}, t('status.cancel')));
    cancel.addEventListener('click', () => cancelRequest(r, title));
    more.push(add, ...(canAsk && featureOn('signatures') ? [ask] : []));
    last.push(cancel);
  }
  if (last.length) details.append(h('div', { class: 'status-card__end' }, last));

  const toggleLabel = h('span', {}, t(state.open.has(r.id) ? 'status.hideDetails' : 'status.showDetails'));
  const toggle = h('button', { type: 'button', class: 'btn btn--soft btn--block', 'aria-expanded': String(state.open.has(r.id)), 'aria-controls': detailsId },
    toggleLabel,
    fromStaff ? h('span', { class: 'msg-count', title: t('msg.title') }, icon('message'), String(fromStaff)) : null);
  toggle.addEventListener('click', () => {
    const nowOpen = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(nowOpen));
    details.hidden = !nowOpen;
    if (nowOpen) state.open.add(r.id);
    else state.open.delete(r.id);
    toggleLabel.textContent = t(nowOpen ? 'status.hideDetails' : 'status.showDetails');
  });

  return h('li', { class: `status-card${r.status === 'cancelled' ? ' status-card--cancelled' : ''}`, id: `req-${r.id}` },
    h('div', { class: 'status-card__head' },
      h('span', { class: `tile ${tone}` }, icon((r.item && r.item.icon) || 'docs')),
      h('div', {},
        h('p', { class: 'status-card__title' }, title),
        second ? h('p', { class: 'status-card__sub', lang: second.lang }, second.text) : null,
        h('p', { class: 'status-card__sub' }, h('span', { class: 'status-card__ref' }, r.reference), ' · ', t('status.requestedOn', { date: formatDate(r.createdAt) })),
      ),
    ),
    stepper,
    (r.status === 'attention' || r.status === 'rejected') && r.note
      ? h('p', { class: 'status-card__note', role: 'note' }, icon('alert'), h('span', {}, r.status === 'rejected' ? t('s4.rejectedReason', { note: r.note }) : r.note))
      : null,
    fileList(r.files, 'issued', { verifiable: r.status === 'approved' && featureOn('verify') }),
    featureOn('signatures') ? signers : null,
    open && refusedBy(r) ? h('p', { class: 'status-card__note', role: 'note' }, icon('alert'), h('span', {}, t(canAsk ? 'status.declinedNext' : 'status.declinedCancel', { name: refusedBy(r) }))) : null,
    main.length ? h('div', { class: 'status-card__actions' }, main) : null,
    more.length ? h('div', { class: 'status-card__more' }, more) : null,
    toggle,
    details,
  );
}

async function cancelRequest(r, title) {
  if (!(await confirmBox(t('status.cancelConfirm', { title }), { danger: true, confirmLabel: t('status.cancel'), title: t('status.cancelTitle') }))) return;
  try {
    await api(`/requests/${encodeURIComponent(r.id)}/cancel`, { method: 'POST', body: {} });
    toast(t('status.cancelled'));
  } catch (err) {
    toast(err.code === 'not_cancellable' ? t('status.notCancellable') : errorText(err), { tone: 'error' });
  }
  await loadList();
}

async function removeSigner(r, s) {
  if (!(await confirmBox(t('sign.removeConfirm', { name: s.name }), { danger: true }))) return;
  try {
    await api(`/requests/${encodeURIComponent(r.id)}/signers/${encodeURIComponent(s.id)}/delete`, { method: 'POST', body: {} });
    toast(t('sign.removed'));
  } catch (err) {
    toast(signErrorKey(err.code) ? t(signErrorKey(err.code)) : errorText(err), { tone: 'error' });
  }
  await loadList();
}

function addFiles(r) {
  openFileDialog({
    title: t('files.addTitle'),
    intro: r.item ? pick(r.item.title) : r.reference,
    requireFile: true,
    confirmLabel: t('files.upload'),
    onConfirm: async (files) => {
      const failed = await uploadAll(r.id, files);
      if (!failed) toast(t('files.uploaded'));
      await loadList();
      return true;
    },
  });
}

/** Send it again after a fix. An online form can be corrected in the same window. */
function resend(r) {
  const fill = r.form ? formFill(r.form.fields, r.form.answers) : null;
  openFileDialog({
    title: t('files.resendTitle'),
    intro: r.note ? t('files.resendIntro', { note: r.note }) : '',
    withMessage: true,
    extra: fill ? fill.el : null,
    extraFirst: Boolean(fill),
    confirmLabel: t('files.resend'),
    onConfirm: async (files, message) => {
      const answers = fill ? fill.read() : undefined;
      if (fill && !answers) return false;
      if (files.length && (await uploadAll(r.id, files))) return false;
      try {
        await api(`/requests/${encodeURIComponent(r.id)}/resubmit`, { method: 'POST', body: { message, ...(fill ? { answers } : {}) } });
        toast(t('files.resent'));
      } catch (err) {
        if (fill && err.code === 'invalid_fields' && err.data && err.data.fields) {
          fill.showErrors(err.data.fields);
          return false;
        }
        toast(err.code === 'already_requested' ? t('hub.already') : errorText(err), { tone: 'error' });
      }
      await loadList();
      return true;
    },
  });
}
