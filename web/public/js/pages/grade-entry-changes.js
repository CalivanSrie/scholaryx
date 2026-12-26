import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { formatDate } from '../core/format.js';
import { toast } from '../core/toast.js';
import { skeletons, emptyState, errorState } from '../components/states.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';
import { allowedLetters } from './grade-entry-grid.js';
import { gradeError, sectionTitle, busy, openCaseDialog, openSheetDialog } from './grade-staff-common.js';
import { cardTable } from '../components/table-cards.js';

const PAGE = 20;
const countOf = (x) => (Array.isArray(x.items) ? x.items.length : Number(x.count) || 0);

const toFix = (x) => x.follow === 'none' || x.follow === 'closed';

function changeCard(x, { kind, reload }) {
  const fix = kind === 'appeal' && toFix(x) ? h('button', { type: 'button', class: 'btn btn--primary btn--sm' }, t('gradestaff.appeals.fix')) : null;
  if (fix) fix.addEventListener('click', () => fixGrade(x, reload));
  const details = h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, t('gradestaff.changes.details'));
  details.addEventListener('click', () => (kind === 'appeal' ? showAppeal(x.id, reload) : showChange(x.id, reload)));
  const withdraw = kind === 'change' && x.status === 'pending' ? h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm' }, t('gradestaff.changes.withdraw')) : null;
  if (withdraw) {
    withdraw.addEventListener('click', async () => {
      if (!(await confirmBox(t('gradestaff.changes.withdrawConfirm'), { danger: true, confirmLabel: t('gradestaff.changes.withdraw') }))) return;
      busy(withdraw, true);
      try {
        await api(`/grades/changes/${encodeURIComponent(x.id)}/withdraw`, { method: 'POST', body: {} });
        toast(t('gradestaff.changes.withdrawn'));
        reload();
      } catch (err) {
        toast(gradeError(err), { tone: 'error' });
      } finally {
        busy(withdraw, false);
      }
    });
  }
  return h('li', { class: 'job' },
    h('div', { class: 'job__head' },
      h('div', { class: 'job__main' },
        h('p', { class: 'job__title' }, x.courseCode ? sectionTitle(x) : t(`gradestaff.changes.kind.${kind}`)),
        h('p', { class: 'job__who' }, [t('gradestaff.changes.count', { count: countOf(x) }), x.createdAt ? formatDate(x.createdAt) : ''].filter(Boolean).join(' · ')),
        h('div', { class: 'job__badges' }, h('span', { class: `gs-chip gs-chip--${x.status}` }, t(`gradestaff.changes.status.${x.status}`)),
          kind === 'appeal' && x.follow ? h('span', { class: 'case-badge' }, t(`gradestaff.appeals.follow.${x.follow}`)) : null)),
      h('div', { class: 'job__actions' }, fix, details, withdraw)));
}

async function listInto(box, kind, offset, state, reload) {
  const out = await api(`/grades/changes?kind=${kind}&limit=${PAGE}&offset=${offset}`);
  state.items = offset ? [...state.items, ...out.items] : out.items;
  state.total = out.total;
  box.replaceChildren(...(state.items.length ? state.items.map((x) => changeCard(x, { kind, reload })) : [emptyState(t(`gradestaff.changes.empty.${kind}`))]));
  if (out.items.length >= PAGE && state.items.length < state.total) {
    const more = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('inbox.more'));
    more.addEventListener('click', async () => {
      busy(more, true);
      try {
        await listInto(box, kind, state.items.length, state, reload);
      } catch (err) {
        toast(gradeError(err), { tone: 'error' });
        busy(more, false);
      }
    });
    box.append(h('li', { class: 'inbox-more' }, more));
  }
}

export function setUpChanges(root) {
  const changeBox = h('ul', { class: 'staff-list' });
  const appealBox = h('ul', { class: 'staff-list' });
  const request = h('button', { type: 'button', class: 'btn btn--primary btn--sm' }, t('gradestaff.changes.request'));
  request.addEventListener('click', () => pickSection(request, () => load()));
  root.replaceChildren(
    h('div', { class: 'ge-head' }, h('h2', { class: 'section-title' }, t('gradestaff.changes.title')), request),
    changeBox,
    h('h2', { class: 'section-title ge-gap' }, t('gradestaff.appeals.title')),
    appealBox);
  const states = { change: { items: [], total: 0 }, appeal: { items: [], total: 0 } };
  async function load() {
    changeBox.replaceChildren(...skeletons(2));
    appealBox.replaceChildren(...skeletons(2));
    for (const [kind, box] of [['change', changeBox], ['appeal', appealBox]]) {
      try {
        await listInto(box, kind, 0, states[kind], load);
      } catch (err) {
        box.replaceChildren(errorState(load, err));
      }
    }
  }
  return { load };
}

async function pickSection(button, afterSend) {
  let published;
  busy(button, true);
  try {
    published = (await api('/grades/sections?status=published')).items.sort((a, b) => String(b.termId).localeCompare(String(a.termId)));
  } catch (err) {
    toast(gradeError(err), { tone: 'error' });
    return;
  } finally {
    busy(button, false);
  }
  if (!published.length) {
    toast(t('gradestaff.changes.noPublished'), { tone: 'error' });
    return;
  }
  const select = h('select', { class: 'field__input', id: 'gs-pick-section' }, published.map((s) => h('option', { value: s.sectionId }, [s.termId, sectionTitle(s), t('gradestaff.sections.section', { no: s.section })].join(' · '))));
  const go = h('button', { type: 'button', class: 'btn btn--primary' }, t('gradestaff.changes.next'));
  const dialog = openSheetDialog(t('gradestaff.changes.pickTitle'),
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'gs-pick-section' }, t('gradestaff.changes.pickLabel')), select),
    h('div', { class: 'sheet__actions' }, go));
  go.addEventListener('click', () => {
    const chosen = published.find((s) => s.sectionId === select.value);
    dialog.close();
    openChangeRequest(select.value, chosen ? sectionTitle(chosen) : '', afterSend);
  });
  select.focus();
}

export async function openChangeRequest(sectionId, title, afterSend = () => { location.hash = 'changes'; }, onlyUser = '') {
  let data;
  try {
    data = await api(`/grades/sheets/${encodeURIComponent(sectionId)}`);
  } catch (err) {
    toast(gradeError(err), { tone: 'error' });
    return;
  }
  const letters = Array.isArray(data.changeLetters) ? data.changeLetters : allowedLetters(data.sheet.mode, data.scale);
  const listId = `gs-change-letters-${Math.random().toString(36).slice(2, 8)}`;
  const live = (e) => (e.currentLetter === undefined ? e.letter : e.currentLetter);
  const graded = data.entries.filter((e) => live(e));
  const asked = graded.filter((e) => e.userId === onlyUser);
  const rows = (asked.length ? asked : graded).map((e) => {
    const to = h('input', { class: 'gs-input gs-input--letter', list: listId, maxlength: 4, autocomplete: 'off', 'aria-label': `${e.name} — ${t('gradestaff.changes.newLetter')}` });
    const reason = h('input', { class: 'gs-input gs-input--reason', maxlength: 300, autocomplete: 'off', 'aria-label': `${e.name} — ${t('gradestaff.grid.reason')}` });
    return { e, to, reason };
  });
  const errorBox = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const send = h('button', { type: 'button', class: 'btn btn--primary' }, t('gradestaff.changes.send'));
  const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, t('common.cancel'));
  const table = h('div', { class: 'table-scroll gs-scroll' },
    cardTable(h('table', { class: 'data-table data-table--compact gs-table' },
      h('thead', {}, h('tr', {},
        h('th', { scope: 'col' }, t('gradestaff.grid.studentId')),
        h('th', { scope: 'col' }, t('gradestaff.grid.student')),
        h('th', { scope: 'col' }, t('gradestaff.changes.current')),
        h('th', { scope: 'col' }, t('gradestaff.changes.newLetter')),
        h('th', { scope: 'col' }, t('gradestaff.grid.reason')))),
      h('tbody', {}, rows.map(({ e, to, reason }) => h('tr', {},
        h('td', {}, e.studentId || ''), h('th', { scope: 'row' }, e.name), h('td', {}, live(e)), h('td', {}, to), h('td', {}, reason)))))));
  const dialog = openSheetDialog(`${t('gradestaff.changes.requestTitle')} ${title}`,
    h('p', { class: 'sheet__intro' }, t(asked.length ? 'gradestaff.changes.requestOne' : 'gradestaff.changes.requestIntro')),
    h('datalist', { id: listId }, letters.map((l) => h('option', { value: l }))),
    table, errorBox,
    h('div', { class: 'sheet__actions' }, cancel, send));
  if (asked.length) rows[0].to.focus();
  cancel.addEventListener('click', () => dialog.close());
  send.addEventListener('click', async () => {
    errorBox.hidden = true;
    const items = [];
    for (const { e, to, reason } of rows) {
      const letter = to.value.trim().toUpperCase();
      if (!letter || letter === live(e)) continue;
      if (!letters.includes(letter)) {
        errorBox.textContent = gradeError({ code: 'letter_not_allowed' });
        errorBox.hidden = false;
        to.focus();
        return;
      }
      if (!reason.value.trim()) {
        errorBox.textContent = t('gradestaff.changes.reasonRequired');
        errorBox.hidden = false;
        reason.focus();
        return;
      }
      items.push({ userId: e.userId, to: letter, reason: reason.value.trim() });
    }
    if (!items.length) {
      errorBox.textContent = t('gradestaff.changes.nothing');
      errorBox.hidden = false;
      return;
    }
    busy(send, true);
    try {
      await withProof((proof) => api('/grades/changes', { method: 'POST', body: { sectionId, items, ...proof } }));
      toast(t('gradestaff.changes.sent'));
      dialog.close();
      afterSend();
    } catch (err) {
      if (err.code === 'cancelled') return;
      errorBox.textContent = gradeError(err);
      errorBox.hidden = false;
    } finally {
      busy(send, false);
    }
  });
}

async function showChange(id, reload) {
  let change;
  try {
    change = (await api(`/grades/changes/${encodeURIComponent(id)}`)).change;
  } catch (err) {
    toast(gradeError(err), { tone: 'error' });
    return;
  }
  const rows = Array.isArray(change.items) ? change.items : [];
  const progress = change.caseId ? h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, t('gradestaff.changes.progress')) : null;
  const dialog = openSheetDialog(t('gradestaff.changes.detailTitle'),
    change.reason ? h('p', { class: 'sheet__intro' }, change.reason) : null,
    h('div', { class: 'table-scroll gs-scroll' }, cardTable(h('table', { class: 'data-table data-table--compact gs-table' },
      h('thead', {}, h('tr', {},
        h('th', { scope: 'col' }, t('gradestaff.grid.student')),
        h('th', { scope: 'col' }, t('gradestaff.changes.from')),
        h('th', { scope: 'col' }, t('gradestaff.changes.to')),
        h('th', { scope: 'col' }, t('gradestaff.grid.reason')))),
      h('tbody', {}, rows.map((r) => h('tr', {},
        h('th', { scope: 'row' }, r.name || r.studentId || r.userId || ''), h('td', {}, r.from == null ? '' : String(r.from)), h('td', {}, r.to == null ? '' : String(r.to)), h('td', {}, r.reason || ''))))))),
    progress ? h('div', { class: 'sheet__actions' }, progress) : null);
  if (progress) progress.addEventListener('click', () => openCaseDialog(change.caseId, { done: () => { dialog.close(); reload(); }, decide: false }));
}

export async function showAppeal(id, reload = () => {}) {
  let change;
  try {
    change = (await api(`/grades/changes/${encodeURIComponent(id)}`)).change;
  } catch (err) {
    toast(gradeError(err), { tone: 'error' });
    return;
  }
  if (!change.caseId) {
    toast(t('gradestaff.appeals.noCase'), { tone: 'error' });
    return;
  }
  openCaseDialog(change.caseId, { done: reload, approved: () => fixGrade(change, reload) });
}

const fixGrade = (appeal, afterSend) => openChangeRequest(appeal.sectionId, sectionTitle(appeal), afterSend, ((appeal.items || [])[0] || {}).userId || '');

export async function fixAccepted(caseId, afterSend) {
  let appeal;
  try {
    const { items } = await api('/grades/changes?kind=appeal&status=applied&limit=200');
    appeal = items.find((x) => x.caseId === caseId);
  } catch (err) {
    toast(gradeError(err), { tone: 'error' });
    return;
  }
  if (appeal && toFix(appeal)) fixGrade(appeal, afterSend);
}
