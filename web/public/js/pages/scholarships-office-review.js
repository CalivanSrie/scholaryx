import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { table } from './office-tabs.js';
import { enc, schError, statusBadge, field, facts, momentText } from './scholarships-apply.js';
import { pager as pagerBar } from '../components/pager.js';

const PAGE = 50;
const NOTE_MAX = 1000;

function reviewForm(app, reload) {
  const mine = app.reviews.find((r) => r.mine);
  const score = h('input', { type: 'number', min: '0', max: '100', step: '1', required: true, value: mine ? String(mine.score) : '' });
  const note = h('textarea', { maxlength: String(NOTE_MAX), rows: '3' });
  note.value = mine ? mine.note : '';
  const error = h('p', { class: 'sch-warn', role: 'alert', hidden: true });
  const save = h('button', { type: 'submit', class: 'btn btn--primary' }, t('scholarships.saveScore'));
  const form = h('form', { class: 'sch-form', novalidate: true },
    h('h3', { class: 'sch-subtitle' }, t('scholarships.yourScore')),
    h('div', { class: 'sch-grid-fields' }, field(t('scholarships.score'), score), field(t('scholarships.privateNote'), note, t('scholarships.privateNoteHint'))), error, h('div', { class: 'sch-actions' }, save));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const n = Number.parseInt(score.value, 10);
    if (!Number.isInteger(n) || n < 0 || n > 100) {
      error.textContent = t('scholarships.badScore');
      error.hidden = false;
      return;
    }
    save.setAttribute('aria-busy', 'true');
    try {
      await api(`/scholarships/office/applications/${enc(app.application.id)}/review`, { method: 'POST', body: { version: app.application.version, score: n, note: note.value } });
      await reload();
    } catch (err) {
      error.textContent = schError(err);
      error.hidden = false;
    } finally {
      save.removeAttribute('aria-busy');
    }
  });
  return form;
}

export async function applicationView(box, id, { say, back }) {
  const data = await api(`/scholarships/office/applications/${enc(id)}`);
  const a = data.application;
  const reload = () => applicationView(box, id, { say, back });
  const files = a.documents.map((d) => h('li', {}, h('a', { href: `/api/scholarships/office/applications/${enc(a.id)}/files/${enc(d.fileId)}`, download: '' }, pick(d.name) || d.key)));
  const reviews = data.reviews.map((r) => [r.by.name || t('scholarships.you'), String(r.score), h('span', { class: 'sch-cell-text' }, r.note || '-'), momentText(r.at)]);
  const backBtn = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('scholarships.back'));
  backBtn.addEventListener('click', back);
  box.replaceChildren(...[
    h('h2', { class: 'sch-title' }, `${data.call.code} · ${a.student ? `${a.student.studentId} ${a.student.name}` : ''}`),
    facts([
      [t('scholarships.statusLabel'), statusBadge(a.status)],
      [t('scholarships.sentOnLabel'), momentText(a.submittedAt)],
      [t('scholarships.unit'), a.student && a.student.unit ? pick(a.student.unit) : ''],
      [t('scholarships.minReviews'), String(data.call.minReviews)],
      ...(data.gpax !== undefined ? [[t('scholarships.gpax'), data.gpax === null ? '-' : Number(data.gpax).toFixed(2)]] : []),
    ]),
    a.statement ? h('h3', { class: 'sch-subtitle' }, t('scholarships.statement')) : null,
    a.statement ? h('p', { class: 'sch-text' }, a.statement) : null,
    files.length ? h('h3', { class: 'sch-subtitle' }, t('scholarships.documents')) : null,
    files.length ? h('ul', { class: 'sch-bullets' }, ...files) : null,
    h('h3', { class: 'sch-subtitle' }, t('scholarships.reviews')),
    reviews.length ? table('scho', [t('scholarships.member'), t('scholarships.score'), t('scholarships.privateNote'), t('scholarships.when')], reviews) : h('p', { class: 'sch-hint' }, t('scholarships.noReviews')),
    data.can.review ? reviewForm(data, reload) : null,
    a.caseId ? h('p', { class: 'sch-hint' }, t('scholarships.decideHint')) : null,
    h('div', { class: 'sch-actions' }, a.caseId ? h('a', { class: 'btn btn--primary btn--sm', href: `/inbox?open=${enc(a.caseId)}` }, t('scholarships.decide')) : null, backBtn),
  ].filter(Boolean));
}

export async function applicationsView(box, callId, { say, back }, filters = { status: '', q: '', offset: 0 }) {
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(filters.offset) });
  if (filters.status) qs.set('status', filters.status);
  if (filters.q) qs.set('q', filters.q);
  const data = await api(`/scholarships/office/calls/${enc(callId)}/applications?${qs}`);
  const again = () => applicationsView(box, callId, { say, back }, filters);
  const statuses = ['submitted', 'returned', 'awarded', 'not_awarded', ...(data.can.manage || data.can.award ? ['withdrawn'] : [])];
  const status = h('select', {}, h('option', { value: '' }, t('scholarships.allStatuses')), ...statuses.map((s) => h('option', { value: s, selected: s === filters.status }, t(`scholarships.status.${s}`))));
  const q = h('input', { type: 'search', maxlength: '60', value: filters.q });
  const bar = h('form', { class: 'sch-bar' }, field(t('scholarships.statusLabel'), status), field(t('scholarships.searchStudent'), q), h('button', { type: 'submit', class: 'btn btn--outline' }, t('scholarships.filter')));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    applicationsView(box, callId, { say, back }, { status: status.value, q: q.value.trim(), offset: 0 }).catch((err) => say(schError(err), { bad: true }));
  });
  const rows = data.items.map((a) => {
    const open = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('scholarships.open'));
    open.addEventListener('click', () => applicationView(box, a.id, { say, back: again }).catch((err) => say(schError(err), { bad: true })));
    return [
      `${a.student.studentId} ${a.student.name}`, statusBadge(a.status), momentText(a.submittedAt), String(a.reviews),
      a.meanScore === undefined ? (a.myScore === null || a.myScore === undefined ? '-' : String(a.myScore)) : (a.meanScore === null ? '-' : String(a.meanScore)), open,
    ];
  });
  const backBtn = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('scholarships.back'));
  backBtn.addEventListener('click', back);
  const pages = pagerBar({ offset: filters.offset, size: PAGE, total: data.total, go: (offset) => applicationsView(box, callId, { say, back }, { ...filters, offset }), keys: { prev: 'scholarships.prev', next: 'scholarships.next', of: 'scholarships.pageOf' } });
  box.replaceChildren(
    h('h2', { class: 'sch-title' }, `${data.call.code} ${pick(data.call.name)}`),
    bar,
    data.items.length
      ? table('scho', [t('scholarships.student'), t('scholarships.statusLabel'), t('scholarships.sentOnLabel'), t('scholarships.reviewedBy'), data.can.manage || data.can.award ? t('scholarships.meanScore') : t('scholarships.yourScore'), ''], rows)
      : h('p', { class: 'empty' }, t('scholarships.noApplications')),
    pages,
    h('div', { class: 'sch-actions' }, backBtn),
  );
}

export async function reviewView(box, { say, openApps }) {
  const me = await api('/me');
  const s = (me && me.scholarships) || {};
  const lists = [...(s.reviewing ? ['&committee=1'] : []), ...(s.office ? [''] : [])];
  const pages = await Promise.all(lists.flatMap((extra) => ['open', 'closed'].map((status) => api(`/scholarships/office/calls?status=${status}&limit=50${extra}`))));
  const seen = new Set();
  const list = pages.flatMap((p) => p.items).filter((c) => !seen.has(c.id) && seen.add(c.id));
  const rows = list.map((c) => {
    const b = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('scholarships.applications'));
    b.addEventListener('click', () => openApps(c.id));
    return [c.code, pick(c.name), t(`scholarships.callStatus.${c.status}`), b];
  });
  box.replaceChildren(
    h('p', { class: 'sch-hint' }, t('scholarships.reviewHint')),
    rows.length ? table('scho', [t('scholarships.code'), t('scholarships.name'), t('scholarships.statusLabel'), ''], rows) : h('p', { class: 'sch-hint' }, t('scholarships.noCalls')),
    h('p', { class: 'sch-hint' }, t('scholarships.inboxHint')),
    h('div', { class: 'sch-actions' }, h('a', { class: 'btn btn--primary btn--sm', href: '/inbox' }, t('scholarships.openInbox'))),
  );
}
