// Staff back office: handle requests, issue documents, announcements, document list
import { boot, start } from '../core/boot.js';
import { api, uploadFile } from '../core/api.js';
import { $, h, icon, debounce } from '../core/dom.js';
import { facultyLine } from '../core/faculty.js';
import { t, pick, requiredLanguage, languageName } from '../core/i18n.js';
import { formatDate, formatDateTime } from '../core/format.js';
import { toast } from '../core/toast.js';
import { skeletons, emptyState, errorState } from '../components/states.js';
import { fileList, timeline, messageThread, messagesFrom, formAnswers } from '../components/request-parts.js';
import { openFileDialog, uploadErrorText } from '../components/file-dialog.js';
import { signerList, openSignerPicker, signErrorKey } from '../components/signers.js';
import { errorText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';
import { wireSelectAll } from '../components/select-all.js';
import { fieldBuilder } from '../components/field-builder.js';
import { featureOn } from '../core/features.js';
import { contactBox } from '../components/request-contact.js';
import { newsAllowed, setUpNews } from './staff-news.js';

const FILTERS = ['submitted', 'processing', 'attention', 'approved', 'rejected', 'cancelled', ''];
// What staff can move a request to, from each status (the server checks this too).
const NEXT = {
  submitted: ['processing', 'approved', 'attention', 'rejected'],
  processing: ['approved', 'attention', 'rejected'],
  attention: ['processing'],
  approved: [],
  cancelled: [],
  rejected: [],
};
const ACTION_STYLE = { processing: 'btn--outline', approved: 'btn--primary', attention: 'btn--soft', rejected: 'btn--danger-soft' };
const DECISIONS = ['approved', 'attention', 'rejected'];

const asked = new URLSearchParams(location.search);
const askedStatus = asked.get('status');
const state = {
  q: (asked.get('q') || '').slice(0, 100),
  status: askedStatus === 'all' ? '' : FILTERS.includes(askedStatus) && askedStatus ? askedStatus : asked.get('open') ? '' : 'submitted',
  sort: asked.get('sort') === 'oldest' ? 'oldest' : 'newest',
  mine: asked.get('mine') === '1',
  open: new Set(asked.get('open') ? [asked.get('open')] : []),
  scrollTo: asked.get('open') || '',
  offset: 0,
  overdueDays: 3,
  meId: '',
};
let categories = [];
let seq = 0;

let canEditContent = false;

start(async () => {
  await boot({ page: 'staff', titleKey: 'staff.pageTitle' });
  const me = await api('/me');
  state.meId = me.user.id;
  canEditContent = me.permissions.includes('staff.content');
  const canHandle = me.permissions.includes('staff.requests');
  const newsOn = newsAllowed(me);
  const itemsOn = canEditContent && featureOn(['documents', 'requests']);
  showScope(me.staffFaculties);
  // Announcements and the document list reach every student: only all-faculty staff see these tabs.
  $('#tab-requests').hidden = !canHandle;
  $('#tab-news').hidden = !newsOn;
  $('#tab-items').hidden = !itemsOn;
  ['requests', 'news', 'items'].forEach((name) => { if ($(`#tab-${name}`).hidden) $(`#panel-${name}`).hidden = true; });
  $('.staff-tabs').hidden = [canHandle, newsOn, itemsOn].filter(Boolean).length < 2; // one tab left: no need for the tab bar
  $('#staff-scope').hidden = !canHandle;
  setUpTabs();

  $('#req-search').value = state.q;
  $('#req-search').addEventListener('input', debounce((e) => {
    state.q = e.target.value.trim();
    loadRequests();
  }));
  setUpRequestTools();
  const loads = [];
  if (canHandle) loads.push(loadRequests());
  if (newsOn) {
    loads.push(setUpNews());
  }
  if (itemsOn) {
    setUpItemForm();
    categories = (await api('/categories')).categories;
    $('#item-category').replaceChildren(...categories.map((c) => h('option', { value: c.id }, pick(c.name))));
    loads.push(loadItems());
  }
  await Promise.all(loads);
});

/** Which faculties this staff account handles. */
function showScope(faculties) {
  const el = $('#staff-scope');
  el.textContent = Array.isArray(faculties)
    ? t('staff.scope.some', { list: faculties.join(', ') || '–' })
    : t('staff.scope.all');
  el.hidden = false;
}

// ---------- Tabs ----------

function setUpTabs() {
  const tabs = [...document.querySelectorAll('[role="tab"]')].filter((tab) => !tab.hidden);
  const select = (tab) => {
    tabs.forEach((x) => {
      const on = x === tab;
      x.setAttribute('aria-selected', String(on));
      x.tabIndex = on ? 0 : -1;
      $(`#${x.getAttribute('aria-controls')}`).hidden = !on;
    });
  };
  // The menu links straight to a tab (/staff#news, /staff#items); choosing a tab keeps the address in step.
  const HASH = { 'tab-news': '#news', 'tab-items': '#items' };
  const fromHash = () => tabs.find((x) => HASH[x.id] === location.hash) || tabs[0];
  const choose = (tab) => {
    select(tab);
    const hash = HASH[tab.id] || '';
    if (location.hash !== hash) {
      history.replaceState(null, '', `${location.pathname}${location.search}${hash}`);
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    }
  };
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => choose(tab));
    tab.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      next.focus();
      choose(next);
    });
  });
  window.addEventListener('hashchange', () => select(fromHash()));
  select(fromHash());
}

// ---------- Requests ----------

/** The list's filters live in the address, so a reload or a shared link shows the same list. */
function writeUrl() {
  const url = new URL(location.href);
  const set = (k, v) => (v ? url.searchParams.set(k, v) : url.searchParams.delete(k));
  set('status', state.status === 'submitted' ? '' : state.status || 'all');
  set('q', state.q);
  set('sort', state.sort === 'oldest' ? 'oldest' : '');
  set('mine', state.mine ? '1' : '');
  url.searchParams.delete('open');
  history.replaceState(null, '', url);
}

function listQuery(extra = {}) {
  const qs = new URLSearchParams();
  if (state.q) qs.set('q', state.q);
  if (state.status) qs.set('status', state.status);
  if (state.sort === 'oldest') qs.set('sort', 'oldest');
  if (state.mine) qs.set('mine', '1');
  for (const [k, v] of Object.entries(extra)) qs.set(k, v);
  return qs;
}

function setUpRequestTools() {
  const sort = $('#req-sort');
  const mine = $('#req-mine');
  sort.value = state.sort;
  mine.checked = state.mine;
  sort.addEventListener('change', () => {
    state.sort = sort.value;
    loadRequests();
  });
  mine.addEventListener('change', () => {
    state.mine = mine.checked;
    loadRequests();
  });
  $('#req-more').addEventListener('click', () => loadRequests({ more: true }));
  syncAll = wireSelectAll($('#req-all'), () => [...document.querySelectorAll('.job__pick input')]);
  $('#bulk-clear').addEventListener('click', () => {
    selected.clear();
    document.querySelectorAll('.job__pick input').forEach((b) => { b.checked = false; });
    paintBulk();
  });
  $('#bulk-take').addEventListener('click', (e) => runBulk(e.currentTarget, (id) => api(`/staff/requests/${encodeURIComponent(id)}/assign`, { method: 'POST', body: { to: 'me' } })));
  $('#bulk-processing').addEventListener('click', (e) => runBulk(e.currentTarget, (id) => api(`/staff/requests/${encodeURIComponent(id)}/status`, { method: 'POST', body: { status: 'processing', note: '' } }),
    (id) => (shown.get(id) || {}).status === 'submitted' || (shown.get(id) || {}).status === 'attention'));
}

/** Requests picked with the check boxes, for doing the same thing to several at once. */
const selected = new Set();
const shown = new Map(); // id → request, of what is on screen
let syncAll = () => {};

function paintBulk() {
  for (const id of [...selected]) if (!shown.has(id)) selected.delete(id);
  $('#req-bulk').hidden = selected.size === 0;
  $('#bulk-count').textContent = t('staff.bulkCount', { count: selected.size });
  syncAll();
  $('#req-all-wrap').hidden = $('#req-all').disabled;
}

async function runBulk(button, call, allowed = () => true) {
  const ids = [...selected].filter(allowed);
  if (!ids.length) {
    toast(t('staff.bulkNone'), { tone: 'error' });
    return;
  }
  button.setAttribute('aria-busy', 'true');
  let failed = 0;
  for (const id of ids) {
    try {
      await call(id);
    } catch {
      failed += 1;
    }
  }
  button.removeAttribute('aria-busy');
  selected.clear();
  toast(failed ? t('staff.bulkSomeFailed', { done: ids.length - failed, failed }) : t('staff.bulkDone', { count: ids.length }), { tone: failed ? 'error' : undefined });
  await loadRequests();
}

async function renderFilters() {
  const { counts } = await api('/staff/summary');
  const wrap = $('#req-filters');
  wrap.replaceChildren(
    ...FILTERS.map((f) => {
      const label = f ? `${t(`status.step.${f}`)} (${counts[f] || 0})` : t('common.all');
      const chip = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(f === state.status), dataset: { status: f } }, label);
      chip.addEventListener('click', () => {
        state.status = f;
        loadRequests();
      });
      return chip;
    }),
  );
}

async function loadRequests({ more = false } = {}) {
  const list = $('#req-list');
  const moreBtn = $('#req-more');
  const mine = ++seq;
  if (!more) {
    state.offset = 0;
    shown.clear();
    writeUrl();
    list.replaceChildren(...skeletons(3));
  }
  moreBtn.setAttribute('aria-busy', 'true');
  $('#req-export').href = `/api/staff/requests.csv?${listQuery()}`;
  try {
    const [page] = await Promise.all([api(`/staff/requests?${listQuery({ offset: String(state.offset) })}`), more ? null : renderFilters()]);
    if (mine !== seq) return;
    state.overdueDays = page.overdueDays || 3;
    state.offset = page.nextOffset;
    page.requests.forEach((r) => shown.set(r.id, r));
    const cards = page.requests.map(jobCard);
    if (more) list.append(...cards);
    else list.replaceChildren(...(cards.length ? cards : [emptyState(t(state.mine ? 'staff.nothingMine' : 'staff.nothing'))]));
    moreBtn.hidden = !page.hasMore;
    paintBulk();
    // Opened from a notification: show that request.
    if (state.scrollTo) {
      const card = document.getElementById(`job-${state.scrollTo}`);
      state.scrollTo = '';
      if (card) card.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  } catch (err) {
    if (mine === seq) list.replaceChildren(errorState(() => loadRequests(), err));
  } finally {
    moreBtn.removeAttribute('aria-busy');
  }
}

const OPEN_STATUSES = new Set(['submitted', 'processing']);
const daysSince = (iso) => Math.floor((Date.now() - Date.parse(iso)) / 864e5);

function jobCard(r) {
  const work = h('div', { class: 'job__work', hidden: !state.open.has(r.id) });
  const fromStudent = messagesFrom(r.history, 'student');
  const toggleLabel = h('span', {}, t(state.open.has(r.id) ? 'staff.close' : 'staff.open'));
  const toggle = h('button', { type: 'button', class: 'btn btn--soft btn--sm', 'aria-expanded': String(state.open.has(r.id)) }, toggleLabel,
    fromStudent ? h('span', { class: 'msg-count', title: t('msg.title') }, icon('message'), String(fromStudent)) : null);
  toggle.addEventListener('click', () => {
    const open = work.hidden;
    work.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    toggleLabel.textContent = t(open ? 'staff.close' : 'staff.open');
    if (open) state.open.add(r.id);
    else state.open.delete(r.id);
  });

  const mineNow = r.assignee && r.assignee.id === state.meId;
  const noteId = `job-note-${r.id}`;
  const note = h('textarea', { class: 'field__input field__input--area', id: noteId, rows: 2, maxlength: 1000, placeholder: t('staff.notePlaceholder') });
  const noteError = h('p', { class: 'form-error', role: 'alert', hidden: true }, t('staff.noteNeeded'));
  const nothingIssued = Boolean(r.item) && r.item.kind === 'issued' && !(r.files || []).some((f) => f.kind === 'issued');
  const untouched = r.status === 'submitted' && !mineNow;

  const makeButton = (next) => {
    const b = h('button', { type: 'button', class: `btn btn--sm ${next === 'approved' && untouched ? 'btn--outline' : ACTION_STYLE[next]}` }, t(`staff.do.${next}`));
    b.addEventListener('click', async () => {
      noteError.hidden = true;
      if ((next === 'attention' || next === 'rejected') && !note.value.trim()) {
        noteError.textContent = t(next === 'rejected' ? 's4.reasonNeeded' : 'staff.noteNeeded');
        noteError.hidden = false;
        note.focus();
        return;
      }
      if (next === 'rejected' && !(await confirmBox(t('s4.rejectConfirm', { title: r.item ? pick(r.item.title) : r.reference, name: r.student ? r.student.name : '' }), { confirmLabel: t('staff.do.rejected') }))) return;
      if (next === 'approved' && !(await confirmBox(t(nothingIssued ? 'staff.approveNoDocument' : 'staff.approveConfirm', { title: r.item ? pick(r.item.title) : r.reference, name: r.student ? r.student.name : '' }), {
        confirmLabel: t(nothingIssued ? 'staff.approveAnyway' : 'staff.do.approved'), danger: nothingIssued, ...(nothingIssued ? { title: t('staff.noDocumentTitle') } : {}),
      }))) return;
      b.setAttribute('aria-busy', 'true');
      try {
        await withProof((proof) => api(`/staff/requests/${encodeURIComponent(r.id)}/status`, { method: 'POST', body: { status: next, note: note.value.trim(), ...(next === 'approved' ? { version: r.version } : {}), ...proof } }));
        toast(t(`staff.done.${next}`));
        await loadRequests();
      } catch (err) {
        if (err.code === 'cancelled') return;
        const why = { not_allowed_now: 'staff.notNow', sign_in_again: 'proof.signInAgain' }[err.code] || signErrorKey(err.code);
        toast(why ? t(why) : errorText(err), { tone: 'error' });
        if (err.code === 'request_changed') await loadRequests();
      } finally {
        b.removeAttribute('aria-busy');
      }
    });
    return b;
  };
  const steps = NEXT[r.status] || [];
  const decisions = steps.filter((x) => DECISIONS.includes(x)).map(makeButton);

  const closed = r.status === 'approved' || r.status === 'cancelled' || r.status === 'rejected';
  const issue = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('staff.issue'));
  issue.addEventListener('click', () => openFileDialog({
    title: t('staff.issueTitle'),
    intro: `${r.student ? `${r.student.name} (${r.student.studentId}) · ` : ''}${r.item ? pick(r.item.title) : r.reference}`,
    requireFile: true,
    purpose: 'issued',
    confirmLabel: t('files.upload'),
    onConfirm: async (files) => {
      for (const file of files) {
        try {
          await uploadFile(`/staff/requests/${encodeURIComponent(r.id)}/files`, file, 'issued');
        } catch (err) {
          toast(`${file.name}: ${uploadErrorText(err)}`, { tone: 'error' });
          return false;
        }
      }
      toast(t('files.uploaded'));
      state.open.add(r.id);
      await loadRequests();
      return true;
    },
  }));

  // "I'll handle it" / "let it go": who handles each request shows on the card.
  const take = h('button', { type: 'button', class: `btn btn--sm ${mineNow ? 'btn--outline' : untouched ? 'btn--primary' : 'btn--soft'}` }, t(mineNow ? 'staff.release' : 'staff.take'));
  take.addEventListener('click', async () => {
    take.setAttribute('aria-busy', 'true');
    try {
      await api(`/staff/requests/${encodeURIComponent(r.id)}/assign`, { method: 'POST', body: { to: mineNow ? '' : 'me' } });
      toast(t(mineNow ? 'staff.released' : 'staff.taken'));
      await loadRequests();
    } catch (err) {
      toast(errorText(err), { tone: 'error' });
    } finally {
      take.removeAttribute('aria-busy');
    }
  });

  const signBase = `/staff/requests/${encodeURIComponent(r.id)}/signers`;
  const signers = signerList(r.signers, {
    canRemove: (s) => !r.own && !closed && s.status === 'waiting',
    onRemove: async (s) => {
      if (!(await confirmBox(t('sign.removeConfirm', { name: s.name }), { danger: true }))) return;
      try {
        await api(`${signBase}/${encodeURIComponent(s.id)}/delete`, { method: 'POST', body: {} });
        toast(t('sign.removed'));
      } catch (err) {
        toast(signErrorKey(err.code) ? t(signErrorKey(err.code)) : errorText(err), { tone: 'error' });
      }
      await loadRequests();
    },
  });
  const tag = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('sign.addTeacher'));
  tag.addEventListener('click', () => openSignerPicker({
    optionsUrl: `/staff/requests/${encodeURIComponent(r.id)}/signer-options`,
    staff: { faculty: r.student ? r.student.faculty : '' },
    exclude: (r.signers || []).filter((s) => s.status === 'waiting').map((s) => s.userId),
    onPick: async (choice) => {
      try {
        await api(signBase, {
          method: 'POST',
          body: { userId: choice.teacher.id, relation: choice.relation, sectionId: choice.sectionId, reason: choice.reason },
        });
        toast(t('sign.asked', { name: choice.teacher.name }));
      } catch (err) {
        toast(signErrorKey(err.code) ? t(signErrorKey(err.code)) : errorText(err), { tone: 'error' });
      }
      await loadRequests();
    },
  }));

  const thread = messageThread({
    history: r.history,
    me: 'staff',
    canSend: !r.own && r.status !== 'cancelled',
    onSend: async (text) => {
      await api(`/staff/requests/${encodeURIComponent(r.id)}/messages`, { method: 'POST', body: { text } });
      toast(t('msg.sent'));
      state.open.add(r.id);
      await loadRequests();
      return true;
    },
  });

  // Nobody handles their own request: show it, but without the tools (the server refuses them too).
  const tools = r.own
    ? [h('p', { class: 'job__own', role: 'note' }, icon('info'), h('span', {}, t('staff.ownRequest')))]
    : closed ? [] : [
      h('p', { class: 'details__heading' }, t('staff.group.work')),
      h('div', { class: 'job__actions' }, take, steps.filter((x) => !DECISIONS.includes(x)).map(makeButton), issue, featureOn('signatures') ? tag : null),
      decisions.length ? h('section', { class: 'job__decide', 'aria-labelledby': `job-decide-${r.id}` },
        h('p', { class: 'details__heading', id: `job-decide-${r.id}` }, t('staff.group.decide')),
        h('div', { class: 'field' }, h('label', { class: 'field__label', for: noteId }, t('staff.reasonLabel')), note, noteError),
        h('div', { class: 'job__actions' }, decisions)) : null,
    ];
  work.append(...[
    formAnswers(r.form, { title: r.item ? pick(r.item.title) : '', reference: r.reference, student: r.student }),
    fileList(r.files, 'student') || (r.form ? null : h('p', { class: 'job__meta' }, t('staff.noFiles'))),
    fileList(r.files, 'issued'),
    r.hasContact ? contactBox(`/staff/requests/${encodeURIComponent(r.id)}/contact`) : null,
    featureOn('signatures') ? signers : null,
    thread,
    h('p', { class: 'details__heading' }, t('status.history')),
    timeline(r.history),
    ...tools,
  ].filter(Boolean));

  const s = r.student;
  const waited = daysSince(r.updatedAt);
  const late = OPEN_STATUSES.has(r.status) && waited >= state.overdueDays;
  const canPick = !r.own && !closed;
  const pick1 = canPick ? h('input', { type: 'checkbox', 'aria-label': t('staff.pickOne', { ref: r.reference }), checked: selected.has(r.id) }) : null;
  if (pick1) {
    pick1.addEventListener('change', () => {
      if (pick1.checked) selected.add(r.id);
      else selected.delete(r.id);
      paintBulk();
    });
  }
  return h('li', { class: `job${late ? ' job--late' : ''}`, id: `job-${r.id}` },
    h('div', { class: 'job__head' },
      pick1 ? h('label', { class: 'job__pick' }, pick1) : h('span', { class: 'job__pick' }),
      h('div', { class: 'job__main' },
        h('p', { class: 'job__title' }, r.item ? pick(r.item.title) : r.reference),
        h('p', { class: 'job__who' }, ...(s ? facultyLine([s.name, s.studentId], s) : ['–'])),
        h('p', { class: 'job__meta' }, `${r.reference} · ${t('status.requestedOn', { date: formatDate(r.createdAt) })} · ${t('status.lastUpdate')} ${formatDateTime(r.updatedAt)}`),
        h('p', { class: 'job__badges' },
          late ? h('span', { class: 'status-tag badge-soft badge-soft--warn' }, icon('clock'), t('staff.waitingDays', { count: waited })) : null,
          r.assignee ? h('span', { class: `status-tag badge-soft${mineNow ? ' badge-soft--mine' : ''}` }, icon('user'), mineNow ? t('staff.mine') : r.assignee.name) : null,
          r.form ? h('span', { class: 'status-tag badge-soft' }, icon('form'), t('hub.kind.online')) : null)),
      h('span', { class: `status-tag status-tag--${r.status}` }, t(`status.step.${r.status}`)),
    ),
    h('div', {}, toggle),
    work,
  );
}

// ---------- Document list ----------

let editingItem = null;

/** The questions of an online form, shown when the document is a form. Made in setUpItemForm, after boot()
 *  has loaded the words: made earlier, its buttons showed raw keys such as "fb.add". */
let questions = null;
const showQuestions = () => {
  const isForm = $('#item-form').kind.value === 'form';
  $('#item-fields').hidden = !isForm;
  $('#item-file-hint').hidden = !isForm || Boolean(editingItem);
};

function setUpItemForm() {
  questions = fieldBuilder();
  const form = $('#item-form');
  $('#item-fields').append(questions.el);
  form.kind.addEventListener('change', showQuestions);
  showQuestions();
  $('#item-cancel').addEventListener('click', () => resetItemForm());
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    $('#item-error').hidden = true;
    const body = Object.fromEntries(['kind', 'categoryId', 'titleTh', 'titleEn', 'descriptionTh', 'descriptionEn'].map((k) => [k, form[k].value]));
    body.needAdvisor = form.needAdvisor.checked;
    body.needCourse = form.needCourse.checked;
    body.fields = body.kind === 'form' ? questions.get() : null;
    try {
      const path = editingItem ? `/staff/items/${encodeURIComponent(editingItem)}` : '/staff/items';
      await api(path, { method: 'POST', body });
      toast(t(editingItem ? 'staff.saved' : 'staff.items.added'));
      resetItemForm();
      await loadItems();
    } catch (err) {
      const bad = err.code === 'invalid_fields' && err.data && err.data.fields ? Object.keys(err.data.fields)[0] || '' : '';
      const language = languageName(requiredLanguage());
      $('#item-error').textContent = bad.startsWith('fields.') ? t(bad.endsWith('options') ? 'fb.errorOptions' : 'fb.errorLabel', { n: Number(bad.split('.')[1]) + 1, language })
        : err.code === 'invalid_fields' ? t('staff.needTitle', { language }) : errorText(err);
      $('#item-error').hidden = false;
    }
  });
}

function resetItemForm() {
  editingItem = null;
  $('#item-form').reset();
  questions.set([]);
  showQuestions();
  $('#item-form-title').textContent = t('staff.items.add');
  $('#item-save').textContent = t('staff.items.save');
  $('#item-cancel').hidden = true;
}

async function loadItems() {
  const list = $('#item-list');
  try {
    const { items } = await api('/staff/items');
    list.replaceChildren(...items.map(itemRow));
  } catch (err) {
    list.replaceChildren(errorState(loadItems, err));
  }
}

function itemRow(item) {
  const isForm = item.kind === 'form';
  const category = categories.find((c) => c.id === item.categoryId);
  const edit = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('staff.edit'));
  edit.addEventListener('click', () => {
    const form = $('#item-form');
    editingItem = item.id;
    form.kind.value = item.kind;
    form.categoryId.value = item.categoryId;
    form.titleTh.value = (item.title && item.title.th) || '';
    form.titleEn.value = (item.title && item.title.en) || '';
    form.descriptionTh.value = (item.description && item.description.th) || '';
    form.descriptionEn.value = (item.description && item.description.en) || '';
    form.needAdvisor.checked = Boolean(item.signing && item.signing.advisor);
    form.needCourse.checked = Boolean(item.signing && item.signing.course);
    questions.set(item.fields || []);
    showQuestions();
    $('#item-form-title').textContent = t('staff.items.edit');
    $('#item-save').textContent = t('staff.saveChanges');
    $('#item-cancel').hidden = false;
    form[requiredLanguage() === 'th' ? 'titleTh' : 'titleEn'].focus();
  });
  const remove = h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm' }, t('staff.remove'));
  remove.addEventListener('click', async () => {
    if (!(await confirmBox(t('staff.removeConfirm', { name: pick(item.title) }), { danger: true }))) return;
    try {
      await api(`/staff/items/${encodeURIComponent(item.id)}/delete`, { method: 'POST', body: {} });
      toast(t('staff.removed'));
      await loadItems();
    } catch (err) {
      toast(err.code === 'item_in_use' ? t('staff.items.inUse') : errorText(err), { tone: 'error' });
    }
  });
  const fileBtn = isForm ? h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, t(item.hasFile ? 'staff.items.replaceFile' : 'staff.items.addFile')) : null;
  if (fileBtn) {
    fileBtn.addEventListener('click', () => openFileDialog({
      title: t('staff.items.fileTitle'),
      intro: pick(item.title),
      requireFile: true,
      purpose: 'form',
      single: true,
      confirmLabel: t('files.upload'),
      onConfirm: async (files) => {
        try {
          await uploadFile(`/staff/items/${encodeURIComponent(item.id)}/file`, files[0], 'form');
          toast(t('files.uploaded'));
          await loadItems();
          return true;
        } catch (err) {
          toast(uploadErrorText(err), { tone: 'error' });
          return false;
        }
      },
    }));
  }
  const kindText = t(isForm ? 'hub.kind.form' : 'hub.kind.issued');
  const fileText = isForm ? ` · ${t(item.hasFile ? 'staff.items.hasFile' : 'staff.items.noFile')}` : '';
  const needs = item.signing
    ? [item.signing.advisor ? t('sign.rel.advisor') : '', item.signing.course ? t('sign.rel.courseAny') : ''].filter(Boolean)
    : [];
  return h('li', { class: 'row-card' },
    h('div', {},
      h('p', { class: 'row-card__title' }, pick(item.title)),
      h('p', { class: 'row-card__sub' }, `${kindText} · ${category ? pick(category.name) : ''} · ${t('hub.uses', { count: item.uses || 0 })}${fileText}`),
      needs.length ? h('p', { class: 'row-card__sub row-card__needs' }, t('sign.needs', { list: needs.join(', ') })) : null,
    ),
    h('div', { class: 'row-card__actions' }, fileBtn, edit, remove),
  );
}
