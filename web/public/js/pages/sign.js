// Teacher: requests a student or staff member asked this teacher to sign. Nobody else's.
import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon, debounce } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDate, formatDateTime } from '../core/format.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { skeletons, emptyState, errorState } from '../components/states.js';
import { fileList, formAnswers } from '../components/request-parts.js';
import { contactBox } from '../components/request-contact.js';
import { signerList, signErrorKey, relationText } from '../components/signers.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';

const FILTERS = ['waiting', 'done'];
// /sign?state=done opens on the answered list (the teacher start page links there).
const asked = new URLSearchParams(location.search).get('state');
const state = { filter: FILTERS.includes(asked) ? asked : 'waiting', open: new Set(), q: '' };

start(async () => {
  await boot({ page: 'sign', titleKey: 'sign.pageTitle' });
  // Search what is already on screen: the document, the student, the number or the reference.
  $('#sign-search').addEventListener('input', debounce((e) => {
    state.q = e.target.value.trim().toLowerCase();
    draw();
  }, 150));
  await load();
});

let loaded = [];

function draw() {
  const list = $('#sign-list');
  const shown = state.q
    ? loaded.filter((r) => [r.reference, r.item && pick(r.item.title), r.student && r.student.name, r.student && r.student.studentId].join(' ').toLowerCase().includes(state.q))
    : loaded;
  list.replaceChildren(...(shown.length
    ? shown.map(card)
    : [emptyState(state.q ? t('common.noResults', { q: state.q }) : t(state.filter === 'waiting' ? 'sign.noneWaiting' : 'sign.noneDone'))]));
}

async function load() {
  const list = $('#sign-list');
  list.replaceChildren(...skeletons(2));
  let data;
  try {
    data = await api(`/teacher/requests?state=${state.filter}`);
  } catch (err) {
    list.replaceChildren(errorState(load, err));
    return;
  }
  renderFilters(data.counts);
  loaded = data.requests;
  draw();
}

function renderFilters(counts) {
  $('#sign-filters').replaceChildren(...FILTERS.map((f) => {
    const chip = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(f === state.filter) },
      `${t(`sign.filter.${f}`)} (${counts[f] || 0})`);
    chip.addEventListener('click', () => {
      state.filter = f;
      history.replaceState(null, '', f === 'waiting' ? location.pathname : `${location.pathname}?state=${f}`);
      load();
    });
    return chip;
  }));
}

function card(r) {
  const mine = r.mine || {};
  const waiting = mine.status === 'waiting' && r.status !== 'approved';
  const title = r.item ? pick(r.item.title) : r.reference;
  const student = r.student ? `${r.student.name} (${r.student.studentId})${r.student.faculty ? ` · ${r.student.faculty}` : ''}` : '';

  const work = h('div', { class: 'job__work', hidden: !state.open.has(r.id) });
  const openKey = waiting ? 'sign.open' : 'status.showDetails';
  const toggleLabel = h('span', {}, t(state.open.has(r.id) ? 'staff.close' : openKey));
  const toggle = h('button', { type: 'button', class: 'btn btn--soft btn--sm', 'aria-expanded': String(state.open.has(r.id)) }, toggleLabel);
  toggle.addEventListener('click', () => {
    const open = work.hidden;
    work.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    toggleLabel.textContent = t(open ? 'staff.close' : openKey);
    if (open) state.open.add(r.id);
    else state.open.delete(r.id);
  });

  const parts = [
    r.hasContact ? contactBox('/teacher/requests/' + encodeURIComponent(r.id) + '/contact') : null,
    formAnswers(r.form, { title, reference: r.reference, student: r.student }),
    fileList(r.files, 'student') || h('p', { class: 'job__meta' }, t('staff.noFiles')),
    signerList(r.signers),
  ];
  if (waiting) {
    const note = h('textarea', { class: 'field__input field__input--area', rows: 2, maxlength: 500, placeholder: t('sign.notePlaceholder'), 'aria-label': t('sign.note') });
    const noteError = h('p', { class: 'form-error', role: 'alert', hidden: true }, t('sign.noteNeeded'));
    const decide = (decision) => async (event) => {
      noteError.hidden = true;
      if (decision === 'declined' && !note.value.trim()) {
        noteError.hidden = false;
        note.focus();
        return;
      }
      const button = event.currentTarget;
      if (decision === 'signed' && !(await confirmBox(t('sign.confirm', { title }), { confirmLabel: t('sign.doSign') }))) return;
      button.setAttribute('aria-busy', 'true');
      try {
        await withProof((proof) => api(`/teacher/requests/${encodeURIComponent(r.id)}/sign`, { method: 'POST', body: { decision, note: note.value.trim(), version: r.version, ...proof } }));
        toast(t(decision === 'signed' ? 'sign.doneSigned' : 'sign.doneDeclined'));
        state.open.delete(r.id);
        await load();
      } catch (err) {
        if (err.code === 'cancelled') return;
        const why = err.code === 'sign_in_again' ? 'proof.signInAgain' : signErrorKey(err.code);
        toast(why ? t(why) : errorText(err), { tone: 'error' });
        if (err.code === 'request_changed') await load();
      } finally {
        button.removeAttribute('aria-busy');
      }
    };
    parts.push(
      h('p', { class: 'sign-note' }, t('sign.whatItMeans')),
      h('div', { class: 'field' }, note, noteError),
      h('div', { class: 'job__actions' },
        h('button', { type: 'button', class: 'btn btn--primary btn--sm', onclick: decide('signed') }, icon('check'), h('span', {}, t('sign.doSign'))),
        h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm', onclick: decide('declined') }, icon('x'), h('span', {}, t('sign.doDecline'))),
      ),
    );
  }
  work.append(...parts.filter(Boolean));

  const stateText = mine.status === 'waiting'
    ? (r.status === 'approved' ? t('sign.closed') : t('sign.state.waiting'))
    : `${t(`sign.state.${mine.status}`)}${mine.at ? ` · ${formatDateTime(mine.at)}` : ''}`;

  return h('li', { class: `job ${waiting ? 'job--waiting' : ''}` },
    h('div', { class: 'job__head' },
      h('div', {},
        h('p', { class: 'job__title' }, title),
        h('p', { class: 'job__who' }, student),
        h('p', { class: 'job__meta' }, `${r.reference} · ${t('status.requestedOn', { date: formatDate(r.createdAt) })}`),
        relationText(mine) ? h('p', { class: 'sign-why' }, t('sign.askedAs', { why: relationText(mine) })) : null,
        h('p', { class: `sign-state sign-state--${mine.status || 'waiting'}` }, stateText),
      ),
      toggle,
    ),
    work,
  );
}
