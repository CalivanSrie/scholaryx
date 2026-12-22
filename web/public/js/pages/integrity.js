import { boot, start } from '../core/boot.js';
import { api, uploadFile } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDate, formatDateTime } from '../core/format.js';
import { withProof } from '../components/proof-dialog.js';
import { table, field, input, select, textarea, card, chip, button, errorLine, notice, tabs, caseHref } from './registry-ui.js';

const KINDS = ['cheating_exam', 'plagiarism', 'fabrication', 'impersonation', 'other'];
const OUTCOMES = ['warning', 'redo_work', 'zero_component', 'fail_course', 'suspension', 'dismissal'];
const state = { me: {}, perms: new Set(), tab: 'own' };

start(async () => {
  const { me } = await boot({ page: 'integrity', titleKey: 'integrity.pageTitle' });
  state.me = me.integrity || {};
  state.perms = new Set(me.permissions || []);
  const caseId = new URLSearchParams(location.search).get('case');
  state.caseId = caseId || '';
  state.tab = state.me.office && (caseId || !state.me.own) ? 'office' : state.me.own ? 'own' : state.me.reporter ? 'reports' : 'office';
  draw();
});

function draw() {
  const list = [
    ...(state.me.own ? [{ id: 'own', label: t('integrity.tab.own') }] : []),
    ...(state.me.reporter ? [{ id: 'reports', label: t('integrity.tab.reports') }] : []),
    ...(state.me.office ? [{ id: 'office', label: t('integrity.tab.office') }] : []),
  ];
  const body = h('div', { 'aria-live': 'polite' });
  $('#ic-root').replaceChildren(list.length > 1 ? tabs(list, state.tab, (id) => { state.tab = id; draw(); }) : '', body);
  if (!list.length) body.replaceChildren(notice(t('integrity.nothing')));
  else if (state.tab === 'own') own(body);
  else if (state.tab === 'reports') reports(body);
  else office(body);
}

const kindText = (k) => t(`integrity.kind.${k}`);
const goneLine = (err, key) => (err && err.status === 404 ? notice(t(key), 'bad') : errorLine(err));
const statusText = (s) => t(`integrity.status.${s}`);

function filePicker(ids, out) {
  const picker = h('input', { type: 'file', accept: '.pdf,application/pdf,image/jpeg,image/png,image/webp' });
  const count = h('p', { class: 'rg-muted' }, t('integrity.files', { n: String(ids.length) }));
  picker.addEventListener('change', async () => {
    const file = picker.files && picker.files[0];
    if (!file) return;
    try {
      ids.push((await uploadFile('/integrity/files', file, 'student')).id);
      count.textContent = t('integrity.files', { n: String(ids.length) });
    } catch (err) {
      out.replaceChildren(errorLine(err));
    }
    picker.value = '';
  });
  return [field(t('integrity.evidence'), picker), count];
}

async function own(box) {
  let data;
  try {
    data = await api('/integrity/me');
  } catch (err) {
    box.replaceChildren(errorLine(err));
    return;
  }
  box.replaceChildren(...(data.items.length ? data.items.map((k) => {
    const out = h('div', { 'aria-live': 'polite' });
    const parts = [
      h('p', {}, chip(statusText(k.status)), k.courseCode ? ` · ${k.courseCode}` : ''),
      h('p', { class: 'rg-muted' }, t('integrity.reportedOn', { date: formatDate(k.reportedAt) })),
      k.outcome ? h('p', {}, t('integrity.outcomeLine', { outcome: t(`integrity.outcome.${k.outcome.code}`) })) : null,
      k.statement ? card(t('integrity.myStatement'), h('p', { class: 'rg-text' }, k.statement)) : null,
    ];
    if (k.canState) {
      const text = textarea({ maxlength: '5000' });
      const files = [];
      parts.push(notice(t('integrity.statementDue', { date: formatDate(k.statementDue) })), field(t('integrity.statement'), text), ...filePicker(files, out),
        button(t('integrity.sendStatement'), async () => {
          try {
            await api(`/integrity/me/${encodeURIComponent(k.id)}/statement`, { method: 'POST', body: { statement: text.value.trim(), evidenceIds: files } });
            own(box);
          } catch (err) {
            out.replaceChildren(goneLine(err, 'integrity.caseGone'));
          }
        }, 'primary'));
    }
    parts.push(out);
    return card(kindText(k.kind), ...parts);
  }) : [notice(t('integrity.none'))]));
}

async function reports(box) {
  const out = h('div', { 'aria-live': 'polite' });
  const student = input({ maxlength: '80' });
  const taught = h('datalist', { id: 'ig-sections' });
  const section = input({ maxlength: '80', list: 'ig-sections', autocomplete: 'off' });
  const kind = select(KINDS.map((k) => ({ value: k, label: kindText(k) })));
  const desc = textarea({ maxlength: '5000' });
  const files = [];
  const form = card(t('integrity.report'), notice(t('integrity.reportNote')),
    field(t('integrity.studentId'), student), field(t('integrity.sectionId'), section, t('integrity.sectionHint')), taught, field(t('integrity.kindLabel'), kind), field(t('integrity.description'), desc),
    ...filePicker(files, out),
    button(t('integrity.send'), async () => {
      try {
        await withProof((proof) => api('/integrity/reports', { method: 'POST', body: { studentId: student.value.trim(), sectionId: section.value.trim() || null, kind: kind.value, description: desc.value.trim(), evidenceIds: files, ...proof } }));
        reports(box);
      } catch (err) {
        out.replaceChildren(goneLine(err, 'integrity.reportGone'));
      }
    }, 'primary'), out);
  api('/academics/mine').then((mine) => {
    taught.replaceChildren(...(mine.teaching || []).map((x) => h('option', { value: x.id }, [x.courseCode, x.section, pick((x.course || {}).name)].filter(Boolean).join(' · '))));
  }).catch(() => {});
  let data = { items: [] };
  try {
    data = await api('/integrity/reports/mine');
  } catch (err) {
    out.replaceChildren(errorLine(err));
  }
  box.replaceChildren(form, card(t('integrity.myReports'), data.items.length ? table([t('integrity.col.student'), t('integrity.col.course'), t('integrity.col.kind'), t('integrity.col.status')], data.items.map((r) => [
    r.student ? `${r.student.studentId} ${r.student.name}` : '', r.courseCode || '-', kindText(r.kind), h('span', {}, chip(statusText(r.status)), r.gradeChange ? ` ${t('integrity.gradeChange')}` : ''),
  ])) : notice(t('integrity.none'))));
}

async function office(box) {
  let data;
  const caseId = state.caseId;
  state.caseId = '';
  try {
    data = await api(`/integrity/office?limit=200${caseId ? `&caseId=${encodeURIComponent(caseId)}` : ''}`);
  } catch (err) {
    box.replaceChildren(errorLine(err));
    return;
  }
  const detail = h('div', { 'aria-live': 'polite' });
  const follow = data.statusToUpdate.length ? card(t('integrity.statusToUpdate'), table([t('integrity.col.student'), t('integrity.col.recordStatus'), t('integrity.col.wanted'), ''], data.statusToUpdate.map((x) => [
    `${x.student.studentId} ${x.student.name}`, x.recordStatus || '-', x.wanted,
    state.perms.has('records.manage') ? button(t('integrity.askStatus'), async () => {
      try {
        await withProof((proof) => api(`/records/${encodeURIComponent(x.student.id)}/registry`, { method: 'POST', body: { values: { status: x.wanted }, ...proof } }));
        detail.replaceChildren(notice(t('integrity.asked')));
      } catch (err) {
        detail.replaceChildren(errorLine(err));
      }
    }) : '',
  ]))) : null;
  box.replaceChildren(card(t('integrity.tab.office'), data.items.length ? table([t('integrity.col.student'), t('integrity.col.kind'), t('integrity.col.status'), t('integrity.col.date'), ''], data.items.map((k) => [
    k.student ? `${k.student.studentId} ${k.student.name}` : '', kindText(k.kind), chip(statusText(k.status)), formatDate(k.reportedAt), button(t('integrity.open'), () => view(detail, k.id)),
  ])) : notice(t('integrity.none'))), follow, detail);
  if (caseId && data.items.length === 1) view(detail, data.items[0].id);
}

async function view(box, id) {
  let data;
  try {
    data = await api(`/integrity/cases/${encodeURIComponent(id)}`);
  } catch (err) {
    box.replaceChildren(goneLine(err, 'integrity.caseGone'));
    return;
  }
  const k = data.integrity;
  const out = h('div', { 'aria-live': 'polite' });
  const link = (f, n) => h('li', {}, h('a', { href: `/api/integrity/cases/${encodeURIComponent(k.id)}/evidence/${encodeURIComponent(f)}` }, t('integrity.file', { n: String(n + 1) })));
  const parts = [
    h('p', {}, `${k.student.studentId} ${k.student.name} · `, chip(statusText(k.status))),
    h('p', { class: 'rg-muted' }, t('integrity.reportedBy', { name: k.reporter ? k.reporter.name : '-', date: formatDate(k.reportedAt) })),
    k.section ? h('p', {}, `${k.section.courseCode} ${k.section.section} · ${k.section.termId}`) : null,
    h('h3', { class: 'rg-sub' }, t('integrity.description')), h('p', { class: 'rg-text' }, k.description),
    k.evidence.length ? h('ul', { class: 'rg-list' }, ...k.evidence.map(link)) : null,
    h('h3', { class: 'rg-sub' }, t('integrity.statement')), h('p', { class: 'rg-text' }, k.statement || t('integrity.noStatement')),
    k.statementFiles.length ? h('ul', { class: 'rg-list' }, ...k.statementFiles.map(link)) : null,
    k.outcome ? h('p', {}, t('integrity.outcomeLine', { outcome: t(`integrity.outcome.${k.outcome.code}`) }), k.outcome.note ? ` · ${k.outcome.note}` : '') : null,
  ];
  if (data.canPropose) {
    const code = select(OUTCOMES.map((o) => ({ value: o, label: t(`integrity.outcome.${o}`) })), k.outcome ? k.outcome.code : '');
    const note = textarea({ maxlength: '3000' });
    parts.push(field(t('integrity.proposeLabel'), code), field(t('integrity.note'), note), button(t('integrity.propose'), async () => {
      try {
        await api(`/integrity/cases/${encodeURIComponent(k.id)}/outcome`, { method: 'POST', body: { version: k.version, code: code.value, note: note.value.trim() } });
        view(box, id);
      } catch (err) {
        out.replaceChildren(goneLine(err, 'integrity.caseGone'));
      }
    }, 'primary'));
  }
  if (k.caseId) parts.push(h('a', { class: 'btn btn--outline btn--sm', href: caseHref(k.caseId) }, t('integrity.openCase')));
  parts.push(h('details', { class: 'rg-details' }, h('summary', {}, t('integrity.views')), h('ul', { class: 'rg-list' }, ...data.views.map((v) => h('li', {}, `${formatDateTime(v.at)} · ${v.name} · ${t(`integrity.view.${v.what}`)}`)))), out);
  box.replaceChildren(card(kindText(k.kind), ...parts));
}
