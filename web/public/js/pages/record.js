import { boot, start } from '../core/boot.js';
import { api, uploadFile } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';
import { uploadErrorText } from '../components/file-dialog.js';
import { recordPhotoPicker } from '../components/record-photo.js';
import { buildModel } from '../components/record/format.js';
import { renderGroups } from '../components/record/view.js';
import { createEditor } from '../components/record/editor.js';
import { createReview } from '../components/record/review.js';
import { unsentChanges } from '../components/record/logic.js';
import { pendingSection, closedSection } from '../components/record/pending.js';
import { loadPhotos, photoOutcome, photoCard } from '../components/record/photo.js';
import { viewsSection, historySection } from '../components/record/people.js';
import { studentSearch } from '../components/record/search.js';
import { holdBanner } from '../components/hold-notice.js';
import { changeDetail } from '../components/record/case-detail.js';

const params = new URLSearchParams(location.search);
const DEPTH = { view: 0, edit: 1, review: 2, photo: 1 };
const S = {
  me: null, model: null, own: false, userId: '', data: null, photos: null, outcome: null,
  editor: null, review: null, changes: [], withdraws: false, sent: new Set(), curricula: null, serverErrors: null, mode: 'view', depth: 0, silent: false, busy: false, painted: false,
};

const root = () => $('#record-root');
const enc = encodeURIComponent;

function announce(text) {
  const live = $('#record-live');
  live.textContent = '';
  setTimeout(() => { live.textContent = text; }, 50);
}

function paint(nodes, title) {
  root().replaceChildren(...nodes.flat().filter(Boolean));
  const heading = root().querySelector('[data-focus]');
  window.scrollTo(0, 0);
  if (heading && S.painted) heading.focus({ preventScroll: true });
  S.painted = true;
  if (title) announce(title);
}

const pageHeading = (text) => h('h2', { class: 'rec-page-title', tabindex: '-1', 'data-focus': '' }, text);

function updateBadge() {
  const count = (S.data ? S.data.pending.length : 0) + (S.photos && S.photos.pending ? 1 : 0);
  const badge = $('#record-badge');
  badge.hidden = count === 0;
  badge.textContent = count ? t('recpage.waitingCount', { count }) : '';
}

function unsent(mode) {
  if ((mode === 'edit' || mode === 'review') && S.editor) return S.editor.isDirty();
  if (mode === 'photo') return Boolean(root().querySelector('.recphoto canvas, .recphoto__previews'));
  return false;
}

function leave() {
  let sameSite = false;
  try {
    sameSite = Boolean(document.referrer) && new URL(document.referrer).origin === location.origin;
  } catch {
    sameSite = false;
  }
  if (sameSite && history.length > 1) history.back();
  else location.assign('/profile');
}

function back() {
  if (S.depth > 0) history.back();
  else leave();
}

function push(mode) {
  history.pushState({ rec: mode }, '', location.href);
  S.depth = DEPTH[mode];
}

async function exitToView() {
  S.editor = null;
  S.review = null;
  S.sent = new Set();
  S.changes = [];
  S.withdraws = false;
  if (S.depth > 0) {
    await new Promise((resolve) => {
      S.silent = true;
      S.done = resolve;
      history.go(-S.depth);
    });
  } else {
    await render('view');
  }
}

async function reload() {
  const path = S.own ? '/records/me' : `/records/${enc(S.userId)}`;
  const [data, photos, outcome] = await Promise.all([api(path), loadPhotos(S.own, S.userId), S.own ? photoOutcome() : null]);
  S.data = data;
  S.photos = photos;
  S.outcome = outcome;
  updateBadge();
}

async function render(mode) {
  if (!S.data) return;
  let next = mode;
  if (next === 'review' && !S.review) next = 'edit';
  if (next === 'edit' && !S.editor) next = 'view';
  S.mode = next;
  S.depth = DEPTH[next];
  if (next === 'edit') renderEdit();
  else if (next === 'review') renderReview();
  else if (next === 'photo') renderPhoto();
  else await renderView();
}

window.addEventListener('popstate', async (event) => {
  const target = (event.state && event.state.rec) || 'view';
  if (S.silent) {
    S.silent = false;
    await render(target);
    if (S.done) {
      const done = S.done;
      S.done = null;
      done();
    }
    return;
  }
  const from = S.mode;
  if (target === 'view' && unsent(from)) {
    const discard = await confirmBox(t(from === 'photo' ? 'recpage.discardPhoto' : 'recpage.discard'), {
      danger: true, confirmLabel: t('recpage.discardYes'), cancelLabel: t('recpage.keepEditing'),
    });
    if (!discard) {
      history.pushState({ rec: from }, '', location.href);
      return;
    }
    S.editor = null;
    S.review = null;
    S.sent = new Set();
  }
  await render(target);
});

window.addEventListener('beforeunload', (event) => {
  if (!unsent(S.mode)) return;
  event.preventDefault();
  event.returnValue = '';
});

function identity() {
  const { student } = S.data;
  const buttons = [];
  if (Object.keys(S.data.editable).length) {
    buttons.push(h('button', { type: 'button', class: 'btn btn--primary', onclick: startEdit }, icon('pen'), h('span', {}, t(S.own ? 'recpage.edit' : 'recpage.editRegistry'))));
  }
  const photo = photoCard({
    photos: S.photos, own: S.own, outcome: S.outcome,
    onChange: () => { push('photo'); render('photo'); },
    onWithdrawn: async () => { await reload(); await render('view'); },
  });
  return h('section', { class: 'rec-id', 'aria-labelledby': 'rec-name' },
    photo,
    h('div', { class: 'rec-id__who' },
      h('h2', { class: 'rec-page-title', id: 'rec-name', tabindex: '-1', 'data-focus': '' }, student.name),
      student.studentId ? h('p', { class: 'rec-id__code' }, t('recpage.studentId', { id: student.studentId })) : null,
      buttons.length ? h('div', { class: 'rec-actions-row' }, buttons) : null));
}

async function detailSection(change) {
  try {
    return h('section', { class: 'rec-group', 'aria-labelledby': 'rec-detail-title' },
      h('h2', { class: 'rec-group__title', id: 'rec-detail-title' }, t('recpage.caseDetail')),
      await changeDetail(change));
  } catch {
    return null;
  }
}

async function renderView() {
  const sections = await renderGroups(S.model, S.data, { own: S.own, fold: true });
  const change = params.get('change');
  const detail = change ? await detailSection(change) : null;
  const closed = S.own ? await closedSection(S.model) : null;
  const refresh = async () => { await reload(); await render('view'); };
  paint([
    identity(),
    detail,
    pendingSection(S.model, S.data, { own: S.own, onWithdrawn: refresh }),
    sections,
    closed,
    h('div', { class: 'rec-people' }, S.own ? viewsSection() : null, historySection(S.model, S.userId)),
  ]);
}

async function startEdit() {
  const needsCurricula = !S.own && S.model.fields.some((f) => f.type === 'curriculum' && S.data.editable[f.key]);
  const curricula = needsCurricula ? await api('/academics/curricula').then((r) => r.curricula).catch(() => null) : null;
  S.curricula = curricula;
  S.editor = await createEditor({ model: S.model, data: S.data, own: S.own, curricula });
  if (!S.editor.hasInputs()) {
    S.editor = null;
    toast(t('recpage.nothingEditable'));
    return;
  }
  push('edit');
  await render('edit');
}

const actionBar = (...buttons) => h('div', { class: 'rec-bar' }, h('div', { class: 'rec-bar__inner' }, buttons));

function renderEdit() {
  const review = h('button', { type: 'button', class: 'btn btn--primary', onclick: toReview }, t('recpage.review'));
  const cancel = h('button', { type: 'button', class: 'btn btn--outline', onclick: back }, t('common.cancel'));
  paint([
    pageHeading(t(S.own ? 'recpage.editTitle' : 'recpage.editTitleStaff')),
    h('p', { class: 'rec-intro' }, t(S.own ? 'recpage.editIntro' : 'recpage.editIntroStaff')),
    S.editor.el,
    actionBar(cancel, review),
  ], t('recpage.editTitle'));
  if (S.serverErrors) {
    S.editor.applyErrors(S.serverErrors);
    S.serverErrors = null;
  }
}

async function toReview() {
  if (!S.editor.validate()) {
    announce(t('recpage.fixErrors'));
    return;
  }
  const changes = unsentChanges(S.editor.changes(), S.sent);
  const withdraws = S.editor.withdraws() && !S.sent.has('consent');
  if (!changes.length && !withdraws) {
    toast(t('recpage.nothingChanged'));
    return;
  }
  S.changes = changes;
  S.withdraws = withdraws;
  S.review = await createReview({ model: S.model, data: S.data, changes, own: S.own, withdraws, curricula: S.curricula, sent: S.sent });
  push('review');
  await render('review');
}

function messageFor(err) {
  if (err && err.code === 'invalid_fields') return t('recpage.fixFields');
  return uploadErrorText(err);
}

async function sendOwn() {
  let failed = 0;
  if (S.withdraws && !S.review.isSent('consent')) {
    try {
      await api('/records/me/consent', { method: 'POST', body: { given: false } });
      S.review.sent('consent');
    } catch (err) {
      failed += 1;
      S.review.fail('consent', messageFor(err));
    }
  }
  for (const c of S.changes) {
    if (S.review.isSent(c.group)) continue;
    try {
      const body = { group: c.group, values: c.values };
      if (c.consent) body.consent = true;
      if (c.needsEvidence) {
        const saved = await uploadFile('/records/me/evidence', S.review.fileOf(c.group), 'student');
        body.evidenceFileId = saved.evidence.id;
      }
      await api('/records/me/changes', { method: 'POST', body });
      S.review.sent(c.group);
    } catch (err) {
      failed += 1;
      S.review.fail(c.group, messageFor(err));
      if (err && err.code === 'invalid_fields' && err.data && err.data.fields) S.serverErrors = { ...(S.serverErrors || {}), ...err.data.fields };
    }
  }
  return failed === 0;
}

async function sendStaff() {
  const [c] = S.changes;
  if (S.review.isSent(c.group)) return true;
  try {
    await withProof((proof) => api(`/records/${enc(S.userId)}/registry`, { method: 'POST', body: { values: c.values, ...proof } }));
    S.review.sent(c.group);
    return true;
  } catch (err) {
    if (err && err.code !== 'cancelled') {
      S.review.fail(c.group, messageFor(err));
      if (err.code === 'invalid_fields' && err.data && err.data.fields) S.serverErrors = err.data.fields;
    }
    return false;
  }
}

async function send(button) {
  if (S.busy) return;
  if (S.own) {
    const missing = S.review.missingEvidence();
    if (missing) {
      S.review.fail(missing.group, t('recpage.evidenceNeeded'));
      S.review.focusEvidence(missing.group);
      return;
    }
  }
  S.busy = true;
  button.setAttribute('aria-busy', 'true');
  const release = () => {
    S.busy = false;
    button.removeAttribute('aria-busy');
  };
  const sentBefore = S.sent.size;
  let ok = false;
  try {
    ok = S.own ? await sendOwn() : await sendStaff();
  } catch (err) {
    toast(errorText(err), { tone: 'error' });
  }
  if (!ok) {
    if (S.sent.size > sentBefore) await reload().catch(() => {});
    release();
    announce(t('recpage.someFailed'));
    return;
  }
  try {
    toast(t(S.own ? 'recpage.sent' : 'recpage.sentStaff'));
    await reload();
    await exitToView();
  } catch (err) {
    toast(errorText(err), { tone: 'error' });
  } finally {
    release();
  }
}

function renderReview() {
  const edit = h('button', { type: 'button', class: 'btn btn--outline', onclick: back }, t('recpage.backToEdit'));
  const sendButton = h('button', { type: 'button', class: 'btn btn--primary' }, t('recpage.send'));
  sendButton.addEventListener('click', () => send(sendButton));
  paint([
    pageHeading(t('recpage.reviewTitle')),
    S.review.el,
    actionBar(edit, sendButton),
  ], t('recpage.reviewTitle'));
}

function renderPhoto() {
  const picker = recordPhotoPicker({
    onSent: async (photo) => {
      toast(t(photo && photo.kind === 'removal' ? 'recpage.removalSent' : 'recpage.photoSent'));
      await reload();
      await exitToView();
    },
    onCancel: back,
  });
  paint([pageHeading(t('recpage.photoTitle')), picker], t('recpage.photoTitle'));
}

function renderMessage(title, text) {
  paint([
    pageHeading(title),
    h('p', { class: 'rec-intro' }, text),
    h('p', {}, h('a', { class: 'btn btn--soft', href: '/profile' }, t('recpage.toProfile'))),
  ]);
}

async function renderSearch() {
  await api('/record-students');
  paint([pageHeading(t('recpage.findPage')), studentSearch().el], t('recpage.findPage'));
}

async function renderChangeOnly(id) {
  try {
    paint([pageHeading(t('recpage.caseDetail')), await changeDetail(id)]);
  } catch (err) {
    renderMessage(t('recpage.unavailableTitle'), errorText(err));
  }
}

start(async () => {
  const { me } = await boot({ page: 'record', titleKey: 'records.pageTitle' });
  $('#record-back').addEventListener('click', back);
  history.replaceState({ rec: 'view' }, '', location.href);
  S.me = me;
  const banner = holdBanner(me);
  if (banner) root().before(banner);
  const student = params.get('student') || '';
  const change = params.get('change') || '';
  const ownRecord = Boolean(me && me.records && me.records.own);
  S.own = student ? Boolean(me && me.user && student === me.user.id) : ownRecord;
  S.userId = student || (S.own && me && me.user ? me.user.id : '');
  root().setAttribute('aria-busy', 'true');
  let confirmed = false;
  const token = params.get('confirm');
  if (token && change && S.own) {
    try {
      await api(`/records/changes/${enc(change)}/confirm`, { method: 'POST', body: { token } });
      confirmed = true;
    } catch (err) {
      toast(errorText(err), { tone: 'error' });
    }
    params.delete('confirm');
    params.delete('change');
    history.replaceState({ rec: 'view' }, '', '/record');
  }
  try {
    const registry = await api('/records/lists');
    S.model = buildModel(registry.fields);
    if (!S.userId) {
      if (change) await renderChangeOnly(change);
      else await renderSearch();
      return;
    }
    await reload();
    await render('view');
    if (confirmed) toast(t('recpage.emailConfirmed'));
  } catch (err) {
    renderMessage(t('recpage.unavailableTitle'), err && err.status === 404 ? t('recpage.unavailable') : errorText(err));
  } finally {
    root().removeAttribute('aria-busy');
  }
});
