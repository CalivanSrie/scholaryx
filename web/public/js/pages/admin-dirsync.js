import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { formatDateTime, formatNumber } from '../core/format.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';
import { differs, confirmSourceHold } from '../components/hold-notice.js';

const state = { data: null, scopes: [], rows: 0, onChange: () => {} };
const KNOWN_ERRORS = new Set(['dirsync_not_configured', 'dirsync_busy', 'dirsync_plan_changed', 'dirsync_preview_expired', 'dirsync_refused', 'dirsync_unreachable',
  'dirsync_timeout', 'dirsync_provider_error', 'dirsync_bad_response', 'dirsync_not_found', 'dirsync_too_many_pages', 'dirsync_too_large', 'dirsync_bad_key', 'dirsync_redirected']);

const errorFor = (err) => (err && KNOWN_ERRORS.has(err.code) ? t(`dirsync.error.${err.code.slice(8)}`) : errorText(err));
const provider = () => document.querySelector('[name="dirsync-provider"]:checked')?.value || 'microsoft';

function drop() {
  document.querySelectorAll('#admin-tabs [data-view="dirsync"]').forEach((el) => el.remove());
  $('#dirsync')?.remove();
}

export async function setUpDirSync({ onChange } = {}) {
  state.onChange = onChange || (() => {});
  try {
    state.data = await api('/admin/dirsync');
  } catch {
    drop();
    return;
  }
  document.querySelectorAll('[name="dirsync-provider"]').forEach((el) => el.addEventListener('change', showProvider));
  $('#dirsync-add').addEventListener('click', () => {
    addRow({ scope: '', label: '', roleId: (state.data.roles[0] || {}).id || '', unitId: '' });
    $('#dirsync-mappings').lastElementChild?.querySelector('input')?.focus();
  });
  $('#dirsync-load').addEventListener('click', loadScopes);
  $('#dirsync-form').addEventListener('submit', save);
  $('#dirsync-preview-btn').addEventListener('click', preview);
  $('#dirsync-now').addEventListener('click', runNow);
  fill();
  $('#dirsync').hidden = false;
}

function fill() {
  const { config, secretSet } = state.data;
  document.querySelectorAll('[name="dirsync-provider"]').forEach((el) => { el.checked = el.value === config.provider; });
  $('#dirsync-tenant').value = config.tenantId;
  $('#dirsync-client').value = config.clientId;
  $('#dirsync-google-admin').value = config.googleAdmin;
  $('#dirsync-google-customer').value = config.googleCustomer;
  $('#dirsync-domains').value = config.domains.join(', ');
  $('#dirsync-schedule').checked = config.schedule.on;
  $('#dirsync-hours').value = String(config.schedule.hours);
  $('#dirsync-share').value = String(config.maxShare);
  $('#dirsync-ms-secret').value = '';
  $('#dirsync-ms-secret').placeholder = t(secretSet.microsoft ? 'dirsync.secretSaved' : 'dirsync.secretMissing');
  $('#dirsync-google-key').value = '';
  $('#dirsync-google-key').placeholder = t(secretSet.google ? 'dirsync.secretSaved' : 'dirsync.keyMissing');
  $('#dirsync-google-account').textContent = config.googleClientEmail ? t('dirsync.googleAccount', { email: config.googleClientEmail }) : t('dirsync.keyHint');
  $('#dirsync-forget').checked = false;
  $('#dirsync-mappings').replaceChildren();
  config.mappings.forEach(addRow);
  showProvider();
  renderStatus();
}

function showProvider() {
  const p = provider();
  document.querySelectorAll('[data-dirsync-for]').forEach((el) => { el.hidden = el.dataset.dirsyncFor !== p; });
  $('#dirsync-forget-row').hidden = !state.data.secretSet[p];
}

function unitLabel(u) {
  return `${'— '.repeat(Math.max(0, u.depth))}${pick(u.name)}`;
}

function addRow(m) {
  state.rows += 1;
  const id = `dirsync-row-${state.rows}`;
  const field = (key, label, control) => h('div', { class: 'field' },
    h('label', { class: 'field__label', for: `${id}-${key}` }, label),
    control,
    h('p', { class: 'field__error', 'data-row-error': key, hidden: true }));
  const roles = h('select', { class: 'field__input', id: `${id}-role`, 'data-key': 'roleId' },
    state.data.roles.map((r) => h('option', { value: r.id, selected: r.id === m.roleId }, pick(r.name) || r.id)));
  const units = h('select', { class: 'field__input', id: `${id}-unit`, 'data-key': 'unitId' },
    h('option', { value: '' }, t('dirsync.chooseUnit')),
    state.data.units.map((u) => h('option', { value: u.id, selected: u.id === m.unitId }, unitLabel(u))));
  const li = h('li', { class: 'dirsync__mapping' },
    field('scope', t('dirsync.scope'), h('input', { class: 'field__input', id: `${id}-scope`, 'data-key': 'scope', value: m.scope, list: 'dirsync-scopes', autocomplete: 'off', spellcheck: 'false', maxlength: '420', placeholder: t('dirsync.scopeExample') })),
    field('label', t('dirsync.label'), h('input', { class: 'field__input', id: `${id}-label`, 'data-key': 'label', value: m.label, autocomplete: 'off', maxlength: '200' })),
    field('roleId', t('dirsync.role'), roles),
    field('unitId', t('dirsync.unit'), units),
    h('button', {
      type: 'button', class: 'btn btn--danger-soft btn--sm dirsync__remove', 'aria-label': t('dirsync.removeMappingOf', { n: String(state.rows) }),
      onclick: (e) => {
        const row = e.currentTarget.closest('li');
        const next = row.nextElementSibling || row.previousElementSibling;
        row.remove();
        (next ? next.querySelector('input') : $('#dirsync-add')).focus();
      },
    }, t('dirsync.removeMapping')));
  li.querySelector('[data-key="scope"]').addEventListener('change', (e) => {
    const found = state.scopes.find((s) => s.scope === e.target.value);
    const label = li.querySelector('[data-key="label"]');
    if (found && !label.value) label.value = found.name;
  });
  $('#dirsync-mappings').append(li);
}

async function loadScopes() {
  const button = $('#dirsync-load');
  const out = $('#dirsync-load-result');
  button.setAttribute('aria-busy', 'true');
  try {
    const { scopes } = await api('/admin/dirsync/scopes');
    state.scopes = scopes;
    $('#dirsync-scopes').replaceChildren(...scopes.map((s) => h('option', { value: s.scope }, s.name)));
    out.textContent = t('dirsync.scopesLoaded', { count: formatNumber(scopes.length) });
  } catch (err) {
    out.textContent = errorFor(err);
  } finally {
    out.hidden = false;
    button.removeAttribute('aria-busy');
  }
}

function collect() {
  const num = (el) => Number(el.value);
  return {
    provider: provider(),
    tenantId: $('#dirsync-tenant').value.trim(),
    clientId: $('#dirsync-client').value.trim(),
    googleAdmin: $('#dirsync-google-admin').value.trim(),
    googleCustomer: $('#dirsync-google-customer').value.trim(),
    domains: $('#dirsync-domains').value.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean),
    mappings: [...document.querySelectorAll('#dirsync-mappings > li')].map((li) => Object.fromEntries(
      [...li.querySelectorAll('[data-key]')].map((el) => [el.dataset.key, el.value.trim()]),
    )),
    schedule: { on: $('#dirsync-schedule').checked, hours: num($('#dirsync-hours')) },
    maxShare: num($('#dirsync-share')),
  };
}

function clearErrors() {
  document.querySelectorAll('#dirsync [data-error-for], #dirsync [data-row-error]').forEach((p) => { p.hidden = true; p.textContent = ''; });
  document.querySelectorAll('#dirsync [aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
  $('#dirsync-error').hidden = true;
}

function showErrors(fields) {
  let first = null;
  const rows = [...document.querySelectorAll('#dirsync-mappings > li')];
  for (const [key, code] of Object.entries(fields)) {
    const m = /^mappings\.(\d+)\.(\w+)$/.exec(key);
    const text = t(`dirsync.field.${code}`);
    if (m && rows[Number(m[1])]) {
      const row = rows[Number(m[1])];
      const box = row.querySelector(`[data-row-error="${m[2]}"]`);
      const input = row.querySelector(`[data-key="${m[2]}"]`);
      if (box) { box.textContent = text; box.hidden = false; }
      if (input) { input.setAttribute('aria-invalid', 'true'); first = first || input; }
      continue;
    }
    const box = document.querySelector(`#dirsync [data-error-for="${key}"]`);
    if (box) { box.textContent = text; box.hidden = false; }
  }
  $('#dirsync-error').textContent = t('dirsync.fixFields');
  $('#dirsync-error').hidden = false;
  (first || $('#dirsync-error')).focus?.();
}

async function save(event) {
  event.preventDefault();
  clearErrors();
  const p = provider();
  const secret = p === 'microsoft' ? $('#dirsync-ms-secret').value.trim() : $('#dirsync-google-key').value.trim();
  const body = { config: collect(), ...(secret ? { secret } : {}), ...($('#dirsync-forget').checked && !secret ? { forgetSecret: true } : {}) };
  const was = (state.data && state.data.config) || {};
  const mapped = (list) => (list || []).map((m) => `${m.scope}>${m.roleId}@${m.unitId}`);
  const signInChanges = secret || differs(was, body.config, ['provider', 'tenantId', 'clientId', 'googleAdmin', 'googleCustomer', 'domains'])
    || differs({ m: mapped(was.mappings) }, { m: mapped(body.config.mappings) }, ['m']);
  if (signInChanges && !(await confirmSourceHold())) return;
  const button = $('#dirsync-save');
  button.setAttribute('aria-busy', 'true');
  try {
    state.data = await withProof((proof) => api('/admin/dirsync', { method: 'POST', body: { ...body, ...proof } }));
    fill();
    toast(t('dirsync.saved'));
    state.onChange();
  } catch (err) {
    if (err.code === 'invalid_settings' && err.data && err.data.fields) showErrors(err.data.fields);
    else if (err.code !== 'cancelled') {
      $('#dirsync-error').textContent = errorFor(err);
      $('#dirsync-error').hidden = false;
    }
  } finally {
    button.removeAttribute('aria-busy');
  }
}

function renderStatus() {
  const s = state.data.status;
  const box = $('#dirsync-status');
  if (!state.data.configured) {
    box.textContent = t('dirsync.notReady');
    return;
  }
  if (!s) {
    box.textContent = t('dirsync.neverRun');
    return;
  }
  const when = formatDateTime(s.at);
  if (s.error) box.textContent = t('dirsync.lastFailed', { when, why: t(`dirsync.error.${s.error}`) });
  else if (s.held && s.held.length) box.textContent = t('dirsync.lastHeld', { when, why: s.held.map((x) => t(`dirsync.held.${x}`)).join(' ') });
  else box.textContent = t('dirsync.lastOk', { when, created: formatNumber(s.counts.create), updated: formatNumber(s.counts.update), off: formatNumber(s.counts.deactivate) });
}

function list(titleKey, rows, line) {
  if (!rows.length) return null;
  return h('details', { class: 'dirsync__list' },
    h('summary', {}, t(titleKey, { count: formatNumber(rows.length) })),
    h('ul', {}, rows.map((r) => h('li', {}, line(r)))));
}

const who = (r) => [r.name, r.studentId, r.email].filter(Boolean).join(' · ');

function renderPreview(p) {
  const box = $('#dirsync-preview');
  const c = p.counts;
  const onlyShare = p.held.length === 1 && p.held[0] === 'too_many_leaving';
  const allow = onlyShare ? h('label', { class: 'dirsync__check' }, h('input', { type: 'checkbox', id: 'dirsync-allow' }), ' ', h('span', {}, t('dirsync.allowLarge'))) : null;
  const commit = p.held.length && !onlyShare ? null : h('button', { type: 'button', class: 'btn btn--primary', id: 'dirsync-commit', onclick: () => commitPreview(p.previewId) }, t('dirsync.commit'));
  const roleName = (id) => pick((state.data.roles.find((r) => r.id === id) || {}).name) || id;
  box.replaceChildren(...[
    h('ul', { class: 'dirsync__counts' },
      [['create', c.create], ['update', c.update], ['deactivate', c.deactivate], ['conflicts', c.conflicts], ['unchanged', c.unchanged]]
        .map(([k, v]) => h('li', { class: `dirsync__count dirsync__count--${k}` }, h('strong', {}, formatNumber(v)), h('span', {}, t(`dirsync.count.${k}`))))),
    p.held.length ? h('p', { class: 'dirsync__held', role: 'alert' }, p.held.map((x) => t(`dirsync.held.${x}`)).join(' ')) : null,
    list('dirsync.list.create', p.rows.create, (r) => `${who(r)} → ${roleName(r.roleId)}`),
    list('dirsync.list.update', p.rows.update, (r) => `${who(r)}: ${r.changes.map((x) => t(`dirsync.change.${x}`)).join(', ')}`),
    list('dirsync.list.deactivate', p.rows.deactivate, who),
    list('dirsync.list.conflicts', p.rows.conflicts, (r) => `${who(r)}: ${t(`dirsync.reason.${r.reason}`)}`),
    (c.create + c.update + c.deactivate) > 200 ? h('p', { class: 'field__hint' }, t('dirsync.listCut')) : null,
    allow,
    commit && (c.create + c.update + c.deactivate) ? h('div', { class: 'dirsync__actions' }, commit) : h('p', { class: 'field__hint' }, t(p.held.length ? 'dirsync.cannotCommit' : 'dirsync.nothingToDo')),
  ].filter(Boolean));
}

async function preview() {
  const button = $('#dirsync-preview-btn');
  button.setAttribute('aria-busy', 'true');
  try {
    renderPreview(await api('/admin/dirsync/preview', { method: 'POST', body: {} }));
    state.onChange();
  } catch (err) {
    $('#dirsync-preview').replaceChildren(h('p', { class: 'form-error', role: 'alert' }, errorFor(err)));
  } finally {
    button.removeAttribute('aria-busy');
  }
}

async function afterRun(r) {
  state.data = await api('/admin/dirsync');
  renderStatus();
  state.onChange();
  if (r.applied) toast(t('dirsync.applied', { created: formatNumber(r.done.created), updated: formatNumber(r.done.updated), off: formatNumber(r.done.deactivated) }));
  else toast(t('dirsync.heldToast'), { tone: 'error' });
}

async function commitPreview(previewId) {
  const allowLarge = Boolean($('#dirsync-allow') && $('#dirsync-allow').checked);
  if (!(await confirmBox(t('dirsync.confirmCommit'), { title: t('dirsync.commit'), confirmLabel: t('dirsync.commit') }))) return;
  try {
    const r = await withProof((proof) => api('/admin/dirsync/commit', { method: 'POST', body: { previewId, allowLarge, ...proof } }));
    $('#dirsync-preview').replaceChildren();
    await afterRun(r);
  } catch (err) {
    if (err.code !== 'cancelled') $('#dirsync-preview').replaceChildren(h('p', { class: 'form-error', role: 'alert' }, errorFor(err)));
  }
}

async function runNow() {
  if (!(await confirmBox(t('dirsync.confirmNow'), { title: t('dirsync.runNow'), confirmLabel: t('dirsync.runNow') }))) return;
  const button = $('#dirsync-now');
  button.setAttribute('aria-busy', 'true');
  try {
    await afterRun(await withProof((proof) => api('/admin/dirsync/run', { method: 'POST', body: { ...proof } })));
  } catch (err) {
    if (err.code !== 'cancelled') toast(errorFor(err), { tone: 'error' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}
