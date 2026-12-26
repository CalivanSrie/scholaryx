import { boot, start } from '../core/boot.js';
import { api, uploadFile } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDate } from '../core/format.js';
import { withProof } from '../components/proof-dialog.js';
import { reasonBox } from '../components/confirm.js';
import { table, field, input, select, card, chip, button, errorLine, notice, tabs, caseHref } from './registry-ui.js';
import { nothingHere } from '../components/states.js';
import { showRefusal } from '../core/field-errors.js';

const state = { me: null, tab: 'own', data: null, rows: [], evidence: [] };
const statusText = (s) => t(`transfer.status.${s}`);
const decisionText = (s) => t(`transfer.decision.${s}`);

start(async () => {
  const { me } = await boot({ page: 'credit-transfer', titleKey: 'transfer.pageTitle' });
  state.me = me.transfer || {};
  const caseId = new URLSearchParams(location.search).get('case');
  if (caseId && !state.me.office && !state.me.own) {
    byCase(caseId);
    return;
  }
  if (!state.me.office && !state.me.own) {
    $('#tr-root').replaceChildren(nothingHere());
    return;
  }
  state.tab = state.me.office && (!state.me.own || caseId) ? 'office' : 'own';
  draw(caseId);
});

async function byCase(caseId) {
  const box = h('div', { 'aria-live': 'polite' });
  $('#tr-root').replaceChildren(box);
  try {
    view(box, (await api(`/transfer/cases/${encodeURIComponent(caseId)}`)).id);
  } catch (err) {
    box.replaceChildren(errorLine(err));
  }
}

function draw(caseId = '') {
  const root = $('#tr-root');
  const list = [...(state.me.own ? [{ id: 'own', label: t('transfer.tab.own') }] : []), ...(state.me.office ? [{ id: 'office', label: t('transfer.tab.office') }] : [])];
  const body = h('div', { 'aria-live': 'polite' });
  root.replaceChildren(list.length > 1 ? tabs(list, state.tab, (id) => { state.tab = id; draw(); }) : '', body);
  if (state.tab === 'office') office(body, caseId);
  else own(body);
}

async function own(box) {
  try {
    state.data = await api('/transfer/me');
  } catch (err) {
    box.replaceChildren(errorLine(err, () => own(box)));
    return;
  }
  const d = state.data;
  const parts = [];
  parts.push(card(t('transfer.credits'), d.credits.length ? table([t('transfer.col.course'), t('transfer.col.credits'), t('transfer.col.date')], d.credits.map((c) => [c.courseCode, String(c.credits), formatDate(c.createdAt)])) : notice(t('transfer.noCredits'))));
  parts.push(d.curriculum ? draftCard(d) : notice(t('transfer.noCurriculum')));
  parts.push(card(t('transfer.requests'), d.requests.length ? table([t('transfer.col.date'), t('transfer.col.courses'), t('transfer.col.status'), ''], d.requests.map((r) => [
    formatDate(r.createdAt), r.items.map((i) => `${i.to} (${decisionText(i.decision)})`).join(', '), chip(statusText(r.status)),
    r.status === 'pending' ? button(t('transfer.withdraw'), async () => { await api(`/transfer/requests/${encodeURIComponent(r.id)}/withdraw`, { method: 'POST', body: {} }); own(box); }) : '',
  ])) : notice(t('transfer.noRequests'))));
  box.replaceChildren(...parts);
}

function draftCard(d) {
  const draft = d.draft || { version: 0, institution: { name: '', country: 'TH' }, items: [], evidenceIds: [] };
  state.rows = draft.items.length ? draft.items.map((i) => ({ ...i })) : [{ from: { code: '', name: '', credits: 3, letter: '', term: '' }, to: '' }];
  state.evidence = [...draft.evidenceIds];
  const name = input({ maxlength: '200', value: draft.institution.name });
  const country = input({ maxlength: '2', value: draft.institution.country, autocapitalize: 'characters' });
  const rowsBox = h('div', { class: 'rg-rows', role: 'group', 'aria-label': t('transfer.col.courses') });
  const picker = h('input', { type: 'file', accept: '.pdf,application/pdf,image/jpeg,image/png,image/webp' });
  const out = h('div', { 'aria-live': 'polite' });
  const files = h('p', { class: 'rg-muted' });
  const open = (d.choices || []).map((c) => ({ value: c.code, label: `${c.code} ${c.name ? pick(c.name) : ''}`.trim() }));
  const kept = state.rows.map((r) => r.to).filter((code, i, all) => code && all.indexOf(code) === i && !open.some((o) => o.value === code));
  const courses = [{ value: '', label: t('transfer.pickCourse') }, ...open, ...kept.map((code) => ({ value: code, label: code }))];
  const showFiles = () => { files.textContent = t('transfer.files', { n: String(state.evidence.length) }); };
  const inputs = { 'institution.name': name, 'institution.country': country, items: rowsBox, evidenceIds: picker };
  const refuse = (err) => {
    const line = notice('', 'bad');
    out.replaceChildren(line);
    showRefusal({ inputs, err, box: line });
  };
  const drawRows = () => rowsBox.replaceChildren(...state.rows.map((r, i) => {
    const f = r.from;
    const bind = (el, set, key) => {
      el.addEventListener('input', () => set(el.value));
      inputs[`items.${i}.${key}`] = el;
      return el;
    };
    return h('fieldset', { class: 'rg-row' },
      h('legend', {}, t('transfer.item', { n: String(i + 1) })),
      field(t('transfer.from.code'), bind(input({ maxlength: '20', value: f.code }), (v) => { f.code = v; }, 'from.code')),
      field(t('transfer.from.name'), bind(input({ maxlength: '200', value: f.name }), (v) => { f.name = v; }, 'from.name')),
      field(t('transfer.from.credits'), bind(input({ type: 'number', min: '0.5', max: '30', step: '0.5', value: String(f.credits) }), (v) => { f.credits = Number(v); }, 'from.credits')),
      field(t('transfer.from.letter'), bind(input({ maxlength: '4', value: f.letter }), (v) => { f.letter = v; }, 'from.letter')),
      field(t('transfer.from.term'), bind(input({ maxlength: '40', value: f.term }), (v) => { f.term = v; }, 'from.term')),
      field(t('transfer.to'), bind(select(courses, r.to), (v) => { r.to = v; }, 'to')),
      button(t('transfer.removeItem'), () => { state.rows.splice(i, 1); drawRows(); }));
  }));
  drawRows();
  showFiles();
  picker.addEventListener('change', async () => {
    const file = picker.files && picker.files[0];
    if (!file) return;
    try {
      const up = await uploadFile('/transfer/me/evidence', file, 'student');
      state.evidence.push(up.id);
      showFiles();
    } catch (err) {
      out.replaceChildren(errorLine(err));
    }
    picker.value = '';
  });
  const payload = () => ({ version: (state.data.draft || { version: 0 }).version, institution: { name: name.value.trim(), country: country.value.trim().toUpperCase() }, items: state.rows.map((r) => ({ from: r.from, to: r.to })), evidenceIds: state.evidence });
  const save = async () => {
    try {
      const r = await api('/transfer/me/draft', { method: 'PUT', body: payload() });
      state.data.draft = r.draft;
      const about = (c) => {
        const item = r.draft.items.find((x) => x.itemId === c.itemId);
        return `${item ? `${item.to}: ` : ''}${t(`transfer.check.${c.code}`)}`;
      };
      out.replaceChildren(r.checks.length ? notice(r.checks.map(about).join(' · '), 'bad') : notice(t('transfer.saved')));
      return true;
    } catch (err) {
      refuse(err);
      return false;
    }
  };
  const submit = async () => {
    if (!(await save())) return;
    try {
      await withProof((proof) => api('/transfer/me/submit', { method: 'POST', body: { version: state.data.draft.version, ...proof } }));
      own($('#tr-root').lastChild);
    } catch (err) {
      refuse(err);
    }
  };
  return card(t('transfer.draft'),
    notice(t('transfer.rules', { share: String(Math.round(state.data.settings.maxShare * 100)), points: state.data.settings.minPoints.toFixed(2) })),
    field(t('transfer.institution'), name), field(t('transfer.country'), country, t('transfer.countryHint')),
    rowsBox,
    h('div', { class: 'rg-actions' }, button(t('transfer.addItem'), () => { state.rows.push({ from: { code: '', name: '', credits: 3, letter: '', term: '' }, to: '' }); drawRows(); })),
    field(t('transfer.evidence'), picker), files,
    h('div', { class: 'rg-actions' }, button(t('transfer.saveDraft'), save), button(t('transfer.submit'), submit, 'primary')),
    out);
}

async function office(box, caseId = '') {
  let data;
  try {
    data = await api(`/transfer/office?limit=200${caseId ? `&caseId=${encodeURIComponent(caseId)}` : ''}`);
  } catch (err) {
    box.replaceChildren(errorLine(err, () => office(box, caseId)));
    return;
  }
  const detail = h('div', { 'aria-live': 'polite' });
  box.replaceChildren(card(t('transfer.tab.office'), data.items.length ? table([t('transfer.col.student'), t('transfer.col.courses'), t('transfer.col.status'), ''], data.items.map((r) => [
    r.student ? `${r.student.studentId} ${r.student.name}` : '', String(r.count), chip(statusText(r.status)), button(t('transfer.open'), () => view(detail, r.id)),
  ])) : notice(t('transfer.noRequests'))), detail);
  if (caseId && data.items.length === 1) view(detail, data.items[0].id);
}

async function view(box, id) {
  let data;
  try {
    data = await api(`/transfer/requests/${encodeURIComponent(id)}`);
  } catch (err) {
    box.replaceChildren(errorLine(err));
    return;
  }
  const r = data.request;
  const checks = new Map((data.checks || []).filter((c) => c.itemId).map((c) => [c.itemId, c.code]));
  const picks = new Map();
  const rows = r.items.map((i) => {
    const pickEl = data.canDecideItems ? select(['pending', 'accepted', 'refused'].map((v) => ({ value: v, label: decisionText(v) })), i.decision) : null;
    const note = data.canDecideItems ? input({ maxlength: '300', value: i.note || '' }) : null;
    if (pickEl) picks.set(i.itemId, { pickEl, note });
    return [`${i.from.code} ${i.from.name} (${i.from.credits}${i.from.letter ? `, ${i.from.letter}` : ''})`, `${i.to} (${i.credits})`, checks.has(i.itemId) ? t(`transfer.check.${checks.get(i.itemId)}`) : t('transfer.check.ok'), pickEl || decisionText(i.decision), note || i.note || ''];
  });
  const out = h('div', { 'aria-live': 'polite' });
  const save = async () => {
    try {
      await api(`/transfer/requests/${encodeURIComponent(id)}/decisions`, { method: 'PUT', body: { version: r.version, items: [...picks].map(([itemId, x]) => ({ itemId, decision: x.pickEl.value, note: x.note.value.trim() })) } });
      view(box, id);
    } catch (err) {
      out.replaceChildren(errorLine(err));
    }
  };
  const credits = await api(`/transfer/students/${encodeURIComponent(data.student.id)}/credits`).catch(() => ({ items: [] }));
  box.replaceChildren(...[card(`${data.student.studentId} ${data.student.name}`,
    h('p', {}, `${r.institution.name} (${r.institution.country}) · ${statusText(r.status)}`),
    table([t('transfer.col.from'), t('transfer.col.to'), t('transfer.col.check'), t('transfer.col.decision'), t('transfer.col.note')], rows),
    (data.checks || []).some((c) => c.code === 'share_exceeded') ? notice(t('transfer.check.share_exceeded'), 'bad') : null,
    h('div', { class: 'rg-actions' },
      data.canDecideItems ? button(t('transfer.saveDecisions'), save, 'primary') : null,
      r.caseId ? h('a', { class: 'btn btn--outline btn--sm', href: caseHref(r.caseId) }, t('transfer.openCase')) : null),
    r.evidenceIds.length ? h('ul', { class: 'rg-list' }, ...r.evidenceIds.map((f, n) => h('li', {}, h('a', { href: `/api/transfer/requests/${encodeURIComponent(id)}/evidence/${encodeURIComponent(f)}` }, t('transfer.file', { n: String(n + 1) }))))) : null,
    out),
  credits.items.length ? card(t('transfer.credits'), table([t('transfer.col.course'), t('transfer.col.credits'), t('transfer.col.status'), ''], credits.items.map((c) => [c.courseCode, String(c.credits), statusText(c.status === 'void' ? 'void' : 'current'),
    c.status === 'current' ? button(t('transfer.void'), async () => {
      const reason = await reasonBox(t('transfer.voidReason'), { title: `${c.courseCode} · ${t('transfer.void')}`, confirmLabel: t('transfer.void'), cancelLabel: t('common.back'), danger: true });
      if (!reason) return;
      try {
        await withProof((proof) => api(`/transfer/credits/${encodeURIComponent(c.id)}/void`, { method: 'POST', body: { reason, ...proof } }));
        view(box, id);
      } catch (err) {
        out.replaceChildren(errorLine(err));
      }
    }) : '']))) : null].filter(Boolean));
}
