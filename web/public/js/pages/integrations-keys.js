import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDateTime, formatNumber } from '../core/format.js';
import { toast } from '../core/toast.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';
import { say, problemText, showSecret } from './integrations.js';
import { pager as pagerBar } from '../components/pager.js';
import { cardTable } from '../components/table-cards.js';

const enc = encodeURIComponent;
const PAGE = 20;
const state = { status: '', offset: 0, data: null, caseId: '', detail: '' };

const unitText = (u) => (u ? [u.code, pick(u.name)].filter(Boolean).join(' · ') : t('integrations.wholeOrg'));
const scopeText = (s) => t(`integrations.scope.${s}`);

function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

async function act(send) {
  say('');
  try {
    return await withProof(send);
  } catch (err) {
    if (err && err.code === 'cancelled') return null;
    say(problemText(err));
    return null;
  }
}

function openForm() {
  const d = state.data;
  const form = $('#ig-key-form');
  const first = addDays(d.today, 1);
  const last = addDays(d.today, d.settings.maxDays);
  const scopes = d.scopes.map((s) => h('label', { class: 'ig-check' },
    h('input', { type: 'checkbox', name: 'scopes', value: s.key }),
    h('span', {}, h('code', { class: 'ig-code ig-code--inline' }, s.key), ' ', scopeText(s.key)),
    s.personal ? h('span', { class: 'status-tag ig-badge ig-badge--warn' }, t('integrations.personalBadge')) : null));
  form.replaceChildren(
    h('h3', { class: 'ig-subtitle' }, t('integrations.newKey')),
    h('div', { class: 'ig-grid' },
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'ig-k-name' }, t('integrations.field.name')),
        h('input', { class: 'field__input', id: 'ig-k-name', name: 'name', maxlength: 60, required: true, autocomplete: 'off' })),
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'ig-k-unit' }, t('integrations.field.unitId')),
        h('select', { class: 'field__input', id: 'ig-k-unit', name: 'unitId' }, ...d.units.map((u) => h('option', { value: u.id, selected: u.root }, u.root ? t('integrations.wholeOrg') : unitText(u))))),
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'ig-k-expires' }, t('integrations.field.expiresOn')),
        h('input', { class: 'field__input', id: 'ig-k-expires', name: 'expiresOn', type: 'date', min: first, max: last, value: last, required: true })),
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'ig-k-rate' }, t('integrations.field.ratePerMinute')),
        h('input', { class: 'field__input', id: 'ig-k-rate', name: 'ratePerMinute', type: 'number', min: 1, max: 600, step: 1, value: d.settings.defaultRate, inputmode: 'numeric', required: true }))),
    h('fieldset', { class: 'ig-fieldset' }, h('legend', { class: 'field__label' }, t('integrations.field.scopes')), ...scopes),
    h('p', { class: 'ig-hint' }, t('integrations.personalHint')),
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'ig-k-allow' }, t('integrations.field.allowFrom')),
      h('textarea', { class: 'field__input field__input--area', id: 'ig-k-allow', name: 'allowFrom', rows: 3, spellcheck: 'false' }),
      h('p', { class: 'field__hint' }, t('integrations.allowHint'))),
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'ig-k-note' }, t('integrations.field.note')),
      h('input', { class: 'field__input', id: 'ig-k-note', name: 'note', maxlength: 200, autocomplete: 'off' })),
    h('div', { class: 'ig-actions' },
      h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, t('integrations.createKey')),
      h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: closeForm }, t('integrations.cancel'))));
  form.hidden = false;
  $('#ig-k-name').focus();
}

function closeForm() {
  const form = $('#ig-key-form');
  form.replaceChildren();
  form.hidden = true;
}

async function createKey(event) {
  event.preventDefault();
  const f = event.target.elements;
  const body = {
    name: f.name.value.trim(),
    note: f.note.value.trim(),
    scopes: [...event.target.querySelectorAll('input[name="scopes"]:checked')].map((x) => x.value),
    unitId: f.unitId.value,
    allowFrom: f.allowFrom.value.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean),
    ratePerMinute: Number(f.ratePerMinute.value),
    expiresOn: f.expiresOn.value,
  };
  const out = await act((proof) => api('/admin/integrations/keys', { method: 'POST', body: { ...body, ...proof } }));
  if (!out) return;
  closeForm();
  if (out.secret) showSecret(out.secret, 'integrations.secretKeyHint');
  else toast(t('integrations.sentForApproval'));
  await load();
}

async function reveal(k) {
  const out = await act((proof) => api(`/admin/integrations/keys/${enc(k.id)}/reveal`, { method: 'POST', body: { ...proof } }));
  if (!out) return;
  showSecret(out.secret, 'integrations.secretKeyHint');
  await load();
}

async function rotate(k) {
  if (!await confirmBox(t('integrations.rotateConfirm', { name: k.name }), { title: t('integrations.rotate'), confirmLabel: t('integrations.rotate') })) return;
  const out = await act((proof) => api(`/admin/integrations/keys/${enc(k.id)}/rotate`, { method: 'POST', body: { version: k.version, ...proof } }));
  if (!out) return;
  showSecret(out.secret, 'integrations.secretRotatedHint');
  await load();
}

async function revoke(k) {
  if (!await confirmBox(t('integrations.revokeConfirm', { name: k.name }), { title: t('integrations.revoke'), confirmLabel: t('integrations.revoke'), danger: true })) return;
  const out = await act((proof) => api(`/admin/integrations/keys/${enc(k.id)}/revoke`, { method: 'POST', body: { version: k.version, ...proof } }));
  if (!out) return;
  toast(t('integrations.revoked'));
  await load();
}

async function showCalls(k, range = {}) {
  state.detail = k.id;
  const box = $('#ig-key-detail');
  const q = new URLSearchParams({ limit: '50' });
  if (range.from) q.set('from', range.from);
  if (range.to) q.set('to', range.to);
  say('');
  let out;
  try {
    out = await api(`/admin/integrations/keys/${enc(k.id)}/calls?${q}`);
  } catch (err) {
    say(problemText(err));
    return;
  }
  const from = h('input', { class: 'field__input', type: 'date', id: 'ig-c-from', value: range.from || '' });
  const to = h('input', { class: 'field__input', type: 'date', id: 'ig-c-to', value: range.to || '' });
  const filter = h('form', { class: 'ig-inline-form', onsubmit: (e) => { e.preventDefault(); showCalls(k, { from: from.value, to: to.value }); } },
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'ig-c-from' }, t('integrations.from')), from),
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'ig-c-to' }, t('integrations.to')), to),
    h('button', { type: 'submit', class: 'btn btn--outline btn--sm' }, t('integrations.show')));
  const byRoute = out.byRoute.length
    ? h('div', { class: 'ig-table-wrap', tabindex: '0', role: 'region', 'aria-label': t('integrations.byRoute') }, cardTable(h('table', { class: 'data-table ig-table' }, h('caption', { class: 'visually-hidden' }, t('integrations.byRoute')),
      h('thead', {}, h('tr', {}, ...['integrations.col.route', 'integrations.col.status', 'integrations.col.count'].map((x) => h('th', { scope: 'col' }, t(x))))),
      h('tbody', {}, ...out.byRoute.map((r) => h('tr', {}, h('th', { scope: 'row' }, h('code', { class: 'ig-code ig-code--inline' }, r.route)), h('td', {}, String(r.status)), h('td', { class: 'ig-num' }, formatNumber(r.n))))))))
    : h('p', { class: 'ig-hint' }, t('integrations.noCalls'));
  const recent = out.calls.length
    ? h('div', { class: 'ig-table-wrap', tabindex: '0', role: 'region', 'aria-label': t('integrations.recentCalls') }, cardTable(h('table', { class: 'data-table ig-table' }, h('caption', { class: 'visually-hidden' }, t('integrations.recentCalls')),
      h('thead', {}, h('tr', {}, ...['integrations.col.when', 'integrations.col.route', 'integrations.col.status', 'integrations.col.rows', 'integrations.col.ms', 'integrations.col.ip'].map((x) => h('th', { scope: 'col' }, t(x))))),
      h('tbody', {}, ...out.calls.map((c) => h('tr', {},
        h('td', {}, formatDateTime(c.at)), h('th', { scope: 'row' }, h('code', { class: 'ig-code ig-code--inline' }, `${c.method} ${c.route}`)),
        h('td', {}, String(c.status)), h('td', { class: 'ig-num' }, formatNumber(c.rows)), h('td', { class: 'ig-num' }, formatNumber(c.ms)), h('td', {}, c.ip)))))))
    : null;
  box.replaceChildren(...[
    h('div', { class: 'ig-head' }, h('h3', { class: 'ig-subtitle' }, t('integrations.callsTitle', { name: k.name })),
      h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => { box.hidden = true; state.detail = ''; } }, t('integrations.close'))),
    filter, h('p', { class: 'ig-hint' }, t('integrations.callsTotal', { n: formatNumber(out.total) })), byRoute, recent].filter(Boolean));
  box.hidden = false;
}

function statusCell(k) {
  const parts = [h('span', { class: `ig-status ig-status--${k.status}` }, t(`integrations.keyStatus.${k.status}`))];
  if (k.personal) parts.push(h('span', { class: 'status-tag ig-badge ig-badge--warn' }, t('integrations.personalBadge')));
  if (k.caseId && k.status === 'pending') parts.push(h('a', { class: 'link ig-sub', href: `/inbox?open=${enc(k.caseId)}` }, t('integrations.openCase')));
  if (k.canReveal) parts.push(h('span', { class: 'ig-sub' }, t('integrations.revealUntil', { at: formatDateTime(k.revealUntil) })));
  return parts;
}

function renderList() {
  const d = state.data;
  if (!d.keys.length) {
    $('#ig-key-list').replaceChildren(h('p', { class: 'ig-hint' }, t('integrations.noKeys')));
    $('#ig-key-pager').replaceChildren();
    return;
  }
  const head = h('tr', {}, ...['integrations.col.name', 'integrations.col.scopes', 'integrations.col.unit', 'integrations.col.status', 'integrations.col.expires', 'integrations.col.lastUsed', 'integrations.col.actions']
    .map((k) => h('th', { scope: 'col' }, t(k))));
  const rows = d.keys.map((k) => {
    const actions = [h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => showCalls(k) }, t('integrations.calls'))];
    if (k.canReveal) actions.push(h('button', { type: 'button', class: 'btn btn--primary btn--sm', onclick: () => reveal(k) }, t('integrations.reveal')));
    if (k.status === 'active') actions.push(h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => rotate(k) }, t('integrations.rotate')));
    if (k.status === 'active' || k.status === 'pending') actions.push(h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => revoke(k) }, t('integrations.revoke')));
    return h('tr', { class: state.caseId && k.caseId === state.caseId ? 'ig-row--case' : null },
      h('th', { scope: 'row' }, k.name, h('span', { class: 'ig-sub' }, h('code', { class: 'ig-code ig-code--inline' }, `scx_${k.prefix}_…`)), k.note ? h('span', { class: 'ig-sub' }, k.note) : null),
      h('td', {}, h('ul', { class: 'ig-list' }, ...k.scopes.map((s) => h('li', {}, h('code', { class: 'ig-code ig-code--inline' }, s))))),
      h('td', {}, unitText(k.unit), k.allowFrom.length ? h('span', { class: 'ig-sub' }, t('integrations.onlyFrom', { list: k.allowFrom.join(', ') })) : null),
      h('td', {}, ...statusCell(k)),
      h('td', {}, k.expiresOn || '—'),
      h('td', {}, k.lastUsedAt ? formatDateTime(k.lastUsedAt) : t('integrations.never')),
      h('td', {}, h('div', { class: 'ig-row-actions' }, ...actions)));
  });
  $('#ig-key-list').replaceChildren(cardTable(h('table', { class: 'data-table ig-table' }, h('caption', { class: 'visually-hidden' }, t('integrations.keysTitle')), h('thead', {}, head), h('tbody', {}, ...rows))));
  $('#ig-key-pager').replaceChildren(pagerBar({ offset: state.offset, size: PAGE, total: d.total, shown: d.keys.length, keys: { prev: 'integrations.previous', next: 'integrations.next', of: 'integrations.pageOf' },
    go: (to) => { state.offset = to; return load().catch((err) => say(problemText(err))); } }));
}

function renderCase() {
  const box = $('#ig-case');
  if (!state.caseId) return;
  const k = state.data.keys.find((x) => x.caseId === state.caseId);
  const text = k ? t('integrations.caseKey', { name: k.name, scopes: k.scopes.join(', ') }) : t('integrations.caseDone');
  box.replaceChildren(h('p', {}, text), h('a', { class: 'btn btn--outline btn--sm', href: `/inbox?open=${enc(state.caseId)}` }, t('integrations.openCase')));
  box.hidden = false;
}

async function load() {
  const q = new URLSearchParams({ limit: String(PAGE), offset: String(state.offset) });
  if (state.status) q.set('status', state.status);
  state.data = await api(`/admin/integrations/keys?${q}`);
  renderList();
  renderCase();
}

let wired = false;

export async function startKeys({ caseId }) {
  if (!wired) {
    wired = true;
    state.caseId = /^wf_[A-Za-z0-9_-]{1,80}$/.test(caseId) ? caseId : '';
    if (state.caseId) state.status = 'pending';
    $('#ig-key-status').value = state.status;
    $('#ig-key-status').addEventListener('change', (event) => {
      state.status = event.target.value;
      state.offset = 0;
      load().catch((err) => say(problemText(err)));
    });
    $('#ig-key-new').addEventListener('click', openForm);
    $('#ig-key-form').addEventListener('submit', createKey);
  }
  await load();
}
