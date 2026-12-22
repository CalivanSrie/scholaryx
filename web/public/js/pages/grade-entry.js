import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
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
import { setUpChanges, openChangeRequest, showAppeal } from './grade-entry-changes.js';
import { gradeError, keepSheetVersion, studentLabel, scaleList, termName, statusChip, sectionTitle, dateOrDash, returnedNote, notice, busy, openSheetDialog } from './grade-staff-common.js';

const SAVE_DELAY = 1500;
const SECTION_ID = /^sheet=([\w.:|-]{1,80})$/;
const state = { terms: [], termId: '', sections: [], sheet: null, grid: null, timer: 0, saving: false, again: false, stopped: false, changes: null };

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
  window.addEventListener('hashchange', show);
  state.changes = setUpChanges($('#ge-view-changes'), { sections: () => state.sections });
  await loadTerms();
  await show();
  const appeal = new URLSearchParams(location.search).get('appeal');
  if (appeal) {
    location.hash = 'changes';
    showAppeal(appeal);
  }
});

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

async function show() {
  const route = routeOf();
  document.querySelectorAll('#ge-tabs [role="tab"]').forEach((tab) => tab.setAttribute('aria-selected', String(tab.dataset.view === (route.view === 'sheet' ? 'sections' : route.view))));
  $('#ge-view-sections').hidden = route.view !== 'sections';
  $('#ge-view-changes').hidden = route.view !== 'changes';
  $('#ge-view-sheet').hidden = route.view !== 'sheet';
  if (route.view === 'sections') {
    if (state.grid && state.grid.dirtyCount()) await flush();
    state.grid = null;
    await loadSections();
  } else if (route.view === 'changes') {
    if (!state.sections.length) await fetchSections().catch(() => {});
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
  list.replaceChildren(...(data.items.length ? data.items.map(sectionRow) : [emptyState(t('gradestaff.sections.empty'))]));
}

function sectionRow(item) {
  const open = h('a', { class: 'btn btn--outline btn--sm', href: `#sheet=${encodeURIComponent(item.sectionId)}` }, t('gradestaff.sections.open'));
  const badges = [
    statusChip(item.status),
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
  state.stopped = false;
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
      statusChip(sheet.status)),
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
  const dirty = state.grid.dirtyCount();
  const blocked = state.grid.blockedCount();
  el.textContent = textOverride || (state.saving ? t('gradestaff.save.saving') : blocked ? t('gradestaff.save.blocked', { count: blocked }) : dirty ? t('gradestaff.save.pending', { count: dirty }) : t('gradestaff.save.saved'));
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
  state.saving = true;
  paintSave();
  try {
    const out = await api(`/grades/sheets/${encodeURIComponent(state.sheet.sheet.sectionId)}/entries`, {
      method: 'PUT',
      body: { sheetVersion: state.sheet.sheet.version, items: items.slice(0, 200) },
    });
    keepSheetVersion(state.sheet.sheet, out);
    const conflicts = grid.applyResults(out.results, sent);
    banner(conflicts ? t('gradestaff.save.conflicts', { count: conflicts }) : '');
  } catch (err) {
    ok = false;
    if (err.code === 'sheet_changed' || err.code === 'sheet_locked') {
      state.stopped = true;
      const reload = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('gradestaff.save.reload'));
      reload.addEventListener('click', () => loadSheet(state.sheet.sheet.sectionId));
      banner(gradeError(err), reload);
    } else {
      toast(gradeError(err), { tone: 'error' });
      window.clearTimeout(state.timer);
    }
  } finally {
    state.saving = false;
    paintSave();
    if (state.afterChange) state.afterChange();
    if (state.again && !state.stopped) {
      state.again = false;
      state.timer = window.setTimeout(saveNow, 200);
    } else if (ok && !state.stopped && grid.sendableCount() > 0) {
      state.timer = window.setTimeout(saveNow, SAVE_DELAY);
    }
  }
  return ok;
}

async function saveClick(el) {
  busy(el, true);
  try {
    await flush();
    if (state.grid.blockedCount()) toast(t('gradestaff.save.blocked', { count: state.grid.blockedCount() }), { tone: 'error' });
    else if (!state.stopped) toast(t('gradestaff.save.saved'));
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
    await flush();
    if (state.stopped) return;
    if (state.grid.blockedCount()) {
      toast(t('gradestaff.save.blocked', { count: state.grid.blockedCount() }), { tone: 'error' });
      return;
    }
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
        ? h('ul', { class: 'gs-history' }, out.items.map((x) => h('li', {},
          h('time', { datetime: x.at }, formatDateTime(x.at)),
          h('span', {}, [x.by && x.by.name, studentLabel(x.student), t(`gradestaff.audit.${x.what}`), `${x.from == null ? '' : x.from} → ${x.to == null ? '' : x.to}`].filter(Boolean).join(' · ')),
          x.reason ? h('span', { class: 'case-history__note' }, x.reason) : null)))
        : h('p', { class: 'job__who' }, t('gradestaff.audit.empty')));
    } catch (err) {
      loaded = false;
      body.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, gradeError(err)));
    }
  });
  return details;
}
