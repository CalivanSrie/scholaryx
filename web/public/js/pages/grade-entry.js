import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDateTime } from '../core/format.js';
import { toast } from '../core/toast.js';
import { skeletons, emptyState, errorState } from '../components/states.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';
import { caseTimeline } from '../components/case-timeline.js';
import { holdBanner } from '../components/hold-notice.js';
import { createGrid } from './grade-entry-grid.js';
import { openSetup } from './grade-entry-setup.js';
import { distributionBars, letterOrder } from './grade-staff-chart.js';
import { setUpChanges, openChangeRequest, showAppeal, fixAccepted } from './grade-entry-changes.js';
import { auditWords } from './grade-audit-words.js';
import { gradeError, keepSheetVersion, studentLabel, scaleList, termName, statusChip, releaseBadge, sectionTitle, dateOrDash, returnedNote, notice, busy, openSheetDialog } from './grade-staff-common.js';

const SAVE_DELAY = 1500;
const RETRY_DELAYS = [3000, 10000, 30000];
const SECTION_ID = /^sheet=([\w.:|-]{1,80})$/;
const state = { terms: [], termId: '', sections: [], sheet: null, grid: null, timer: 0, saving: false, again: false, stopped: false, retries: 0, failed: false, changes: null };

const routeOf = () => {
  let hash = location.hash.slice(1);
  try {
    hash = decodeURIComponent(hash);
  } catch {
    hash = '';
  }
  const match = SECTION_ID.exec(hash);
  if (match) return { view: 'sheet', id: match[1] };
  return { view: hash === 'changes' ? 'changes' : 'sections' };
};

start(async () => {
  const { me } = await boot({ page: 'grade-entry', titleKey: 'gradestaff.entryTitle' });
  const banner = holdBanner(me);
  if (banner) $('.ge-page').prepend(banner);
  document.querySelectorAll('#ge-tabs [role="tab"]').forEach((tab) => tab.addEventListener('click', () => {
    location.hash = tab.dataset.view;
  }));
  window.addEventListener('beforeunload', (event) => {
    if (state.grid && state.grid.dirtyCount()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  window.addEventListener('online', tryAgain);
  let from = routeOf();
  window.addEventListener('hashchange', async () => {
    const before = from;
    if (!(await mayLeaveSheet())) {
      history.replaceState(null, '', `#sheet=${encodeURIComponent(state.sheet.sheet.sectionId)}`);
      from = routeOf();
      return;
    }
    from = routeOf();
    await show();
    placeFocus(before);
  });
  state.changes = setUpChanges($('#ge-view-changes'));
  await loadTerms();
  await show();
  const appeal = new URLSearchParams(location.search).get('appeal');
  if (appeal) {
    location.hash = 'changes';
    showAppeal(appeal, () => state.changes.load());
  }
  const accepted = new URLSearchParams(location.search).get('fix');
  if (accepted) {
    location.hash = 'changes';
    fixAccepted(accepted, () => state.changes.load());
  }
});

function placeFocus(before) {
  const at = document.activeElement;
  if (at && at !== document.body && !at.closest('[hidden]')) return;
  const route = routeOf();
  const title = route.view === 'sheet' ? $('#ge-view-sheet h2') : null;
  const opened = route.view === 'sections' && before.view === 'sheet' ? [...document.querySelectorAll('#ge-list a')].find((a) => a.getAttribute('href') === `#sheet=${encodeURIComponent(before.id)}`) : null;
  const next = title || opened || $('#ge-tabs [aria-selected="true"]');
  if (!next) return;
  if (title) title.tabIndex = -1;
  next.focus();
}

async function loadTerms() {
  try {
    const data = await api('/academics/mine');
    state.terms = data.terms || [];
    state.termId = data.termId || '';
  } catch {
    state.terms = [];
  }
  const box = $('#ge-term');
  box.replaceChildren(...[...state.terms].reverse().map((x) => h('option', { value: x.id, selected: x.id === state.termId }, `${termName(x)} (${x.id})`)));
  $('#ge-term-field').hidden = state.terms.length < 2;
  box.addEventListener('change', () => {
    state.termId = box.value;
    loadSections();
  });
}

async function flush() {
  window.clearTimeout(state.timer);
  while (state.grid && (state.saving || state.grid.sendableCount() > 0) && !state.stopped) {
    if (state.saving) await new Promise((resolve) => setTimeout(resolve, 100));
    else if (!(await saveNow())) return;
  }
}

async function mayLeaveSheet() {
  if (!state.grid || !state.grid.dirtyCount()) return true;
  await flush();
  const count = state.grid ? state.grid.dirtyCount() : 0;
  return !count || confirmBox(t('gradestaff.save.leave', { count }), { danger: true, title: t('gradestaff.save.leaveTitle'), confirmLabel: t('gradestaff.save.leaveGo'), cancelLabel: t('gradestaff.save.leaveStay') });
}

async function show() {
  const route = routeOf();
  document.querySelectorAll('#ge-tabs [role="tab"]').forEach((tab) => tab.setAttribute('aria-selected', String(tab.dataset.view === (route.view === 'sheet' ? 'sections' : route.view))));
  $('#ge-view-sections').hidden = route.view !== 'sections';
  $('#ge-view-changes').hidden = route.view !== 'changes';
  $('#ge-view-sheet').hidden = route.view !== 'sheet';
  window.clearTimeout(state.timer);
  state.grid = null;
  if (route.view === 'sections') {
    await loadSections();
  } else if (route.view === 'changes') {
    state.changes.load();
  } else {
    await loadSheet(route.id);
  }
}

async function fetchSections() {
  const data = await api(`/grades/sections${state.termId ? `?termId=${encodeURIComponent(state.termId)}` : ''}`);
  state.sections = data.items;
  return data;
}

async function loadSections() {
  const list = $('#ge-list');
  list.replaceChildren(...skeletons(3));
  let data;
  try {
    data = await fetchSections();
  } catch (err) {
    list.replaceChildren(errorState(loadSections, err));
    return;
  }
  const outside = data.outside || [];
  list.replaceChildren(...data.items.map(sectionRow), ...outside.map(outsideRow), ...(data.items.length || outside.length ? [] : [emptyState(t('gradestaff.sections.empty'))]));
}

function outsideRow(item) {
  return h('li', { class: 'job' },
    h('div', { class: 'job__main' },
      h('p', { class: 'job__title' }, sectionTitle(item)),
      h('p', { class: 'job__who' }, t('gradestaff.sections.section', { no: item.section })),
      notice(t('gradestaff.sections.outside', { unit: pick(item.unit) }))));
}

function sectionRow(item) {
  const open = h('a', { class: 'btn btn--outline btn--sm', href: `#sheet=${encodeURIComponent(item.sectionId)}` }, t('gradestaff.sections.open'));
  const badges = [
    statusChip(item.status),
    releaseBadge(item),
    item.returned ? h('span', { class: 'case-badge case-badge--warn' }, t('gradestaff.sections.returned')) : null,
    item.due ? h('span', { class: 'case-badge' }, t('gradestaff.sections.due', { date: dateOrDash(item.due) })) : null,
  ].filter(Boolean);
  return h('li', { class: 'job' },
    h('div', { class: 'job__head' },
      h('div', { class: 'job__main' },
        h('p', { class: 'job__title' }, sectionTitle(item)),
        h('p', { class: 'job__who' }, [t('gradestaff.sections.section', { no: item.section }), t('gradestaff.sections.students', { count: item.students })].join(' · ')),
        h('div', { class: 'job__badges' }, badges)),
      open));
}

async function loadSheet(id) {
  const box = $('#ge-view-sheet');
  box.replaceChildren(h('ul', { class: 'staff-list' }, skeletons(2)));
  window.clearTimeout(state.timer);
  Object.assign(state, { stopped: false, retries: 0, failed: false });
  let data;
  try {
    data = await api(`/grades/sheets/${encodeURIComponent(id)}`);
  } catch (err) {
    box.replaceChildren(h('ul', { class: 'staff-list' }, errorState(() => loadSheet(id), err)), backLink());
    return;
  }
  state.sheet = data;
  drawSheet(box, data);
}

const backLink = () => h('a', { class: 'btn btn--outline btn--sm ge-back', href: '#sections' }, icon('chevron-left'), h('span', {}, t('gradestaff.sheet.back')));

function drawSheet(box, data) {
  const { sheet } = data;
  const summary = state.sections.find((x) => x.sectionId === sheet.sectionId);
  const title = sectionTitle(summary || data.section || sheet);
  const grid = createGrid({ sheet, entries: data.entries, scale: data.scale, onChange: scheduleSave });
  state.grid = grid;
  const saveText = h('p', { class: 'ge-savestate', id: 'ge-savestate', role: 'status' });
  const distribution = h('div', { class: 'ge-distribution' });
  const open = sheet.status === 'open';
  const buttons = [];
  const button = (label, name, handler, cls = 'btn--soft') => {
    const el = h('button', { type: 'button', class: `btn ${cls} btn--sm` }, icon(name), h('span', {}, label));
    el.addEventListener('click', () => handler(el));
    buttons.push(el);
    return el;
  };
  const actions = h('div', { class: 'job__actions ge-actions' },
    open ? button(t('gradestaff.sheet.save'), 'check', (el) => saveClick(el), 'btn--outline') : null,
    open && sheet.components && sheet.components.length ? button(t('gradestaff.sheet.fill'), 'refresh', fillProposed, 'btn--outline') : null,
    open ? button(t('gradestaff.sheet.setup'), 'settings', () => setUp(data, grid)) : null,
    open ? button(t('gradestaff.sheet.submit'), 'send', (el) => submit(el), 'btn--primary') : null,
    sheet.status === 'submitted' ? button(t('gradestaff.sheet.withdraw'), 'x', (el) => withdraw(el), 'btn--danger-soft') : null,
    sheet.status === 'published' ? button(t('gradestaff.sheet.requestChange'), 'pen', () => openChangeRequest(sheet.sectionId, title), 'btn--primary') : null);
  const redrawDistribution = () => {
    const counts = grid.counts();
    distribution.replaceChildren(h('h3', { class: 'case-decide__title' }, t('gradestaff.sheet.distribution')),
      distributionBars(counts, letterOrder(scaleList(data.scale), counts), t('gradestaff.sheet.distribution')),
      h('p', { class: 'ge-missing' }, grid.missing() ? t('gradestaff.sheet.missing', { count: grid.missing() }) : t('gradestaff.sheet.allGraded')));
  };
  box.replaceChildren(...[
    backLink(),
    h('div', { class: 'ge-sheet-head' },
      h('div', {}, h('h2', { class: 'section-title' }, title), h('p', { class: 'job__who' }, [sheet.termId, t(`gradestaff.mode.${sheet.mode}`)].join(' · '))),
      h('div', { class: 'job__badges' }, statusChip(sheet.status), releaseBadge(sheet))),
    open ? returnedNote(sheet.returned) : null,
    open ? null : notice(t(`gradestaff.sheet.locked.${sheet.status}`)),
    sheet.showScores && open ? notice(t('gradestaff.sheet.showScoresOn')) : null,
    actions,
    open ? saveText : null,
    h('div', { id: 'ge-banner' }),
    grid.hasRows() ? grid.el : emptyBox(),
    distribution,
    sheet.caseId ? caseBlock(sheet.caseId) : null,
    historyBlock(sheet.sectionId)].filter(Boolean));
  redrawDistribution();
  const update = () => {
    redrawDistribution();
    paintSave();
  };
  state.afterChange = update;
  paintSave();
}

const emptyBox = () => h('ul', { class: 'staff-list' }, emptyState(t('gradestaff.sheet.noStudents')));

function paintSave(textOverride = '') {
  const el = $('#ge-savestate');
  if (!el || !state.grid) return;
  el.textContent = textOverride || saveWords();
  el.classList.toggle('ge-savestate--warn', !state.saving && Boolean(state.stopped || state.retries || state.failed) && state.grid.dirtyCount() > 0);
}

function saveWords() {
  const count = state.grid.dirtyCount();
  const blocked = state.grid.blockedCount();
  if (state.saving) return t('gradestaff.save.saving');
  if (count && state.stopped) return t('gradestaff.save.stopped', { count });
  if (count && state.retries) return t('gradestaff.save.retrying', { count });
  if (blocked) return t('gradestaff.save.blocked', { count: blocked });
  if (count && (state.failed || !state.grid.sendableCount())) return t('gradestaff.save.notSaved', { count });
  return count ? t('gradestaff.save.pending', { count }) : t('gradestaff.save.saved');
}

const passing = (err) => err.status === 0 || err.status === 429 || err.status >= 500;

function tryAgain() {
  if (state.retries && state.grid && !state.saving) saveNow();
}

function scheduleSave() {
  window.clearTimeout(state.timer);
  if (state.afterChange) state.afterChange();
  state.timer = window.setTimeout(saveNow, SAVE_DELAY);
}

function banner(text, action) {
  const slot = $('#ge-banner');
  if (!slot) return;
  slot.replaceChildren(...(text ? [h('div', { class: 'gs-notice gs-notice--warn', role: 'alert' }, h('span', {}, text), action || null)] : []));
}

async function saveNow() {
  const grid = state.grid;
  if (!grid || grid.readOnly() || state.stopped) return false;
  if (state.saving) {
    state.again = true;
    return true;
  }
  const { items, sent } = grid.collect();
  if (!items.length) {
    paintSave();
    return true;
  }
  let ok = true;
  let wait = 0;
  state.saving = true;
  paintSave();
  try {
    const out = await api(`/grades/sheets/${encodeURIComponent(state.sheet.sheet.sectionId)}/entries`, {
      method: 'PUT',
      body: { sheetVersion: state.sheet.sheet.version, items: items.slice(0, 200) },
    });
    keepSheetVersion(state.sheet.sheet, out);
    const conflicts = grid.applyResults(out.results, sent, items);
    state.retries = 0;
    state.failed = false;
    banner(conflicts ? t('gradestaff.save.conflicts', { count: conflicts }) : '');
  } catch (err) {
    ok = false;
    if (err.code === 'sheet_changed' || err.code === 'sheet_locked') {
      state.stopped = true;
      const reload = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('gradestaff.save.reload'));
      reload.addEventListener('click', () => loadSheet(state.sheet.sheet.sectionId));
      banner(gradeError(err), reload);
    } else {
      if (!state.retries) toast(gradeError(err), { tone: 'error' });
      window.clearTimeout(state.timer);
      state.failed = true;
      state.retries = passing(err) ? state.retries + 1 : 0;
      wait = state.retries ? Math.max(RETRY_DELAYS[Math.min(state.retries, RETRY_DELAYS.length) - 1], (Number(err.retryAfter) || 0) * 1000) : 0;
    }
  } finally {
    state.saving = false;
    paintSave();
    if (state.afterChange) state.afterChange();
    if (wait) {
      state.again = false;
      state.timer = window.setTimeout(tryAgain, wait);
    } else if (state.again && !state.stopped) {
      state.again = false;
      state.timer = window.setTimeout(saveNow, 200);
    } else if (ok && !state.stopped && grid.sendableCount() > 0) {
      state.timer = window.setTimeout(saveNow, SAVE_DELAY);
    }
  }
  return ok;
}

async function allSaved() {
  await flush();
  if (!state.grid || !state.grid.dirtyCount()) return !state.stopped;
  toast(saveWords(), { tone: 'error' });
  if (!state.stopped && state.grid.blockedCount()) state.grid.focusProblem();
  return false;
}

async function saveClick(el) {
  busy(el, true);
  try {
    if (await allSaved()) toast(t('gradestaff.save.saved'));
  } finally {
    busy(el, false);
  }
}

function fillProposed() {
  const n = state.grid.fillProposed();
  toast(t('gradestaff.sheet.filled', { count: n }));
}

async function setUp(data, grid) {
  await flush();
  if (state.stopped) return;
  if (state.grid.sendableCount()) {
    toast(saveWords(), { tone: 'error' });
    return;
  }
  openSetup({ sheet: state.sheet.sheet, scale: data.scale, grid, done: () => loadSheet(state.sheet.sheet.sectionId) });
}

async function reviewSubmit(fresh, grid) {
  const counts = grid.counts();
  const order = letterOrder(scaleList(fresh.scale), counts);
  return new Promise((resolve) => {
    const go = h('button', { type: 'button', class: 'btn btn--primary' }, t('gradestaff.submit.go'));
    const cancel = h('button', { type: 'button', class: 'btn btn--outline' }, t('common.cancel'));
    const dialog = openSheetDialog(t('gradestaff.submit.title'),
      h('p', { class: 'sheet__intro' }, t('gradestaff.submit.intro', { count: grid.rows.length })),
      distributionBars(counts, order, t('gradestaff.sheet.distribution')),
      h('p', { class: 'case-decide__note' }, t('gradestaff.submit.lock')),
      h('div', { class: 'sheet__actions' }, cancel, go));
    let answer = false;
    go.addEventListener('click', () => { answer = true; dialog.close(); });
    cancel.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => resolve(answer));
  });
}

async function submit(el) {
  busy(el, true);
  try {
    if (!(await allSaved())) return;
    const id = state.sheet.sheet.sectionId;
    const fresh = await api(`/grades/sheets/${encodeURIComponent(id)}`);
    const freshGrid = createGrid({ sheet: fresh.sheet, entries: fresh.entries, scale: fresh.scale });
    if (freshGrid.missing()) {
      toast(t('gradestaff.error.incompleteCount', { missing: freshGrid.missing() }), { tone: 'error' });
      return;
    }
    if (!(await reviewSubmit(fresh, freshGrid))) return;
    await withProof((proof) => api(`/grades/sheets/${encodeURIComponent(id)}/submit`, { method: 'POST', body: { version: fresh.sheet.version, digest: fresh.currentDigest, ...proof } }));
    toast(t('gradestaff.submit.done'));
    await loadSheet(id);
  } catch (err) {
    if (err.code === 'cancelled') return;
    const missing = err.code === 'incomplete' && err.data ? err.data.missing : null;
    toast(missing != null ? t('gradestaff.error.incompleteCount', { missing }) : gradeError(err), { tone: 'error' });
    if (err.code === 'sheet_changed') await loadSheet(state.sheet.sheet.sectionId);
  } finally {
    busy(el, false);
  }
}

async function withdraw(el) {
  if (!(await confirmBox(t('gradestaff.withdraw.confirm'), { confirmLabel: t('gradestaff.sheet.withdraw'), danger: true }))) return;
  busy(el, true);
  try {
    await api(`/grades/sheets/${encodeURIComponent(state.sheet.sheet.sectionId)}/withdraw`, { method: 'POST', body: {} });
    toast(t('gradestaff.withdraw.done'));
    await loadSheet(state.sheet.sheet.sectionId);
  } catch (err) {
    toast(gradeError(err), { tone: 'error' });
  } finally {
    busy(el, false);
  }
}

function caseBlock(caseId) {
  const body = h('div', { class: 'ge-lazy' });
  let loaded = false;
  const details = h('details', { class: 'ge-details' }, h('summary', {}, t('gradestaff.sheet.progress')), body);
  details.addEventListener('toggle', async () => {
    if (!details.open || loaded) return;
    loaded = true;
    try {
      body.replaceChildren(caseTimeline((await api(`/workflow/cases/${encodeURIComponent(caseId)}`)).case));
    } catch (err) {
      loaded = false;
      body.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, gradeError(err)));
    }
  });
  return details;
}

function historyBlock(sectionId) {
  const body = h('div', { class: 'ge-lazy' });
  let loaded = false;
  const details = h('details', { class: 'ge-details' }, h('summary', {}, t('gradestaff.sheet.history')), body);
  details.addEventListener('toggle', async () => {
    if (!details.open || loaded) return;
    loaded = true;
    try {
      const out = await api(`/grades/audit?sectionId=${encodeURIComponent(sectionId)}&limit=100`);
      body.replaceChildren(out.items.length
        ? h('ul', { class: 'gs-history' }, out.items.map((x) => {
          const w = auditWords(x);
          return h('li', {},
            h('time', { datetime: x.at }, formatDateTime(x.at)),
            h('span', {}, [w.by, studentLabel(x.student), w.what, `${w.from} → ${w.to}`].filter(Boolean).join(' · ')),
            w.reason ? h('span', { class: 'case-history__note' }, w.reason) : null);
        }))
        : h('p', { class: 'job__who' }, t('gradestaff.audit.empty')));
    } catch (err) {
      loaded = false;
      body.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, gradeError(err)));
    }
  });
  return details;
}
