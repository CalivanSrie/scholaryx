// Admin back office: settings, university account sign-in, secrets, change history
import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { formatDateTime } from '../core/format.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { withProof } from '../components/proof-dialog.js';
import { setUpUsers } from './admin-users.js';
import { setUpTimetable } from './admin-timetable.js';
import { setUpNetwork } from './admin-network.js';
import { setUpLanding } from './admin-landing.js';
import { setUpOrg } from './admin-org.js';
import { setUpRoles } from './admin-roles.js';
import { setUpFlows } from './admin-flows.js';
import { setUpViews, renderOverview } from './admin-overview.js';
import { setUpSystems } from './admin-features.js';
import { setUpTranslations } from './admin-translate.js';
import { setUpLanguages } from './admin-languages.js';
import { setUpDocTemplates } from './admin-docgen.js';
import { setUpSiteMode } from './admin-site-mode.js';
import { setUpDirSync } from './admin-dirsync.js';
import { setUpRecordLists } from './admin-reclists.js';
import { ADMIN_TABS, featureOn } from '../core/features.js';
import { debounce } from '../core/dom.js';
import { confirmBox } from '../components/confirm.js';
import { clampText } from '../components/reveal.js';
import { differs, confirmSourceHold } from '../components/hold-notice.js';
import { holdDialogs } from './view-only.js';

const form = $('#settings-form');
const secretInput = $('#clientSecret');

start(async () => {
  const { me } = await boot({ page: 'admin', titleKey: 'admin.pageTitle' });
  const mine = new Set((me && me.permissions) || []);
  const viewOnly = Boolean(me && me.demoReadOnly);
  if (viewOnly) holdDialogs();
  if (!mine.has('admin.settings')) return partOfBackOffice(mine);

  form.querySelectorAll('[name="provider"]').forEach((r) => r.addEventListener('change', showProviderFields));
  form.addEventListener('submit', save);
  $('#sso-test').addEventListener('click', testConnection);
  $('#copy-redirect').addEventListener('click', copyRedirect);
  $('#secret-form').addEventListener('submit', addSecret);

  const demo = document.documentElement.dataset.siteMode === 'demo';
  let snapshot = null;
  if (!demo) {
    try {
      snapshot = await api('/admin/settings');
    } catch (err) {
      // The back office is limited to listed network addresses, and this one is not listed.
      if (err.code === 'admin_address_not_allowed') return showAddressRefused((err.data && err.data.detail) || '');
      throw err;
    }
  }
  const systems = demo ? { on: featureOn } : await setUpSystems({ onChange: renderAudit });
  showSystems(systems.on);
  if (demo) removeDemoLocked();
  setUpViews();
  if (snapshot) fill(snapshot);
  if (snapshot && snapshot.canSave === false) form.remove();
  $('#audit-q').addEventListener('input', debounce(() => renderAudit(), 250));
  $('#audit-action').addEventListener('change', () => renderAudit());
  await Promise.all([
    renderOverview(), demo ? null : renderSecrets(), renderAudit(), setUpUsers({ onChange: renderAudit }),
    systems.on('timetable') ? setUpTimetable({ onChange: renderAudit, viewOnly }) : null,
    demo ? null : setUpNetwork({ onChange: renderAudit }), !demo && systems.on('landing') ? setUpLanding({ onChange: renderAudit }) : null,
    setUpOrg({ onChange: renderAudit }), setUpRoles({ onChange: renderAudit }), setUpFlows({ onChange: renderAudit }),
    !demo && systems.on('translator') ? setUpTranslations({ onChange: renderAudit }) : null,
    demo ? null : setUpLanguages({ onChange: renderAudit }),
    demo ? null : setUpDocTemplates({ onChange: renderAudit }),
    snapshot && snapshot.siteModeSwitch ? setUpSiteMode({ onChange: renderAudit }) : $('#site-mode')?.remove(),
    !demo && systems.on('dirSync') ? setUpDirSync({ onChange: renderAudit }) : null,
    !demo && systems.on('studentRecords') ? setUpRecordLists({ onChange: renderAudit }) : null,
  ]);
});

const PART_RIGHTS = { users: ['admin.users'], history: ['admin.audit'], roles: ['admin.roles', 'admin.users'], org: ['admin.org'] };

async function partOfBackOffice(mine) {
  const allowed = (view) => (PART_RIGHTS[view] || []).some((k) => mine.has(k));
  document.querySelectorAll('#admin-tabs [data-view], .admin > [data-group]').forEach((el) => {
    if (!allowed(el.dataset.view || el.dataset.group)) el.remove();
  });
  setUpViews();
  const audit = allowed('history') ? renderAudit : async () => null;
  if (allowed('history')) {
    $('#audit-q').addEventListener('input', debounce(() => renderAudit(), 250));
    $('#audit-action').addEventListener('change', () => renderAudit());
  }
  try {
    await Promise.all([
      allowed('history') ? renderAudit() : null,
      allowed('users') ? setUpUsers({ onChange: audit }) : null,
      allowed('org') ? setUpOrg({ onChange: audit }) : null,
      allowed('roles') ? setUpRoles({ onChange: audit }) : null,
    ]);
  } catch (err) {
    if (err.code === 'admin_address_not_allowed') return showAddressRefused((err.data && err.data.detail) || '');
    throw err;
  }
}

function removeDemoLocked() {
  for (const view of ['security', 'landing', 'translations', 'templates', 'dirsync', 'reclists']) {
    document.querySelectorAll(`#admin-tabs [data-view="${view}"], .admin > [data-group="${view}"]`).forEach((el) => el.remove());
  }
  for (const id of ['#systems', '#languages', '#site-mode', '#translate-note', '#users-export']) $(id)?.remove();
}

function showSystems(on) {
  for (const [feature, views] of Object.entries(ADMIN_TABS)) {
    if (on(feature)) continue;
    for (const view of views) document.querySelectorAll(`#admin-tabs [data-view="${view}"], .admin > [data-group="${view}"]`).forEach((el) => el.remove());
  }
  $('#sso-card').hidden = !on('sso');
  $('#status-sso').hidden = !on('sso');
  $('#status-passkey').hidden = !on('passkey');
  $('#pk-note').hidden = !on('passkey');
  form.querySelectorAll('[data-passkey]').forEach((el) => { el.hidden = !on('passkey'); });
}

function showAddressRefused(address) {
  $('.admin').replaceChildren(
    h('section', { class: 'card network-refused', role: 'alert' },
      h('h2', { class: 'card__title' }, t('admin.network.refusedTitle')),
      h('p', {}, t('admin.network.refusedText', { address })),
      h('p', { class: 'field__hint' }, t('admin.network.refusedHelp'))),
  );
}

// ---------- Settings form ----------

const getPath = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
function setPath(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  keys.slice(0, -1).forEach((k) => { o = o[k] = o[k] || {}; });
  o[keys[keys.length - 1]] = value;
}

let savedSettings = null;
const SIGN_IN_SECRETS = new Set(['SCX_SMTP_URL', 'SCX_SSO_CLIENT_SECRET', 'SCX_DIRSYNC_MS_SECRET', 'SCX_DIRSYNC_GOOGLE_KEY']);
const SSO_KEYS = ['provider', 'tenantId', 'issuer', 'clientId', 'matchBy', 'studentIdClaim', 'allowedDomains'];

function fill(snapshot) {
  savedSettings = snapshot.settings;
  form.querySelectorAll('[data-path]').forEach((el) => {
    const value = getPath(snapshot.settings, el.dataset.path);
    if (el.type === 'checkbox') el.checked = Boolean(value);
    else if (el.type === 'radio') el.checked = el.value === value;
    else if ('list' in el.dataset) el.value = (value || []).join(', ');
    else el.value = value ?? '';
  });
  secretInput.value = '';
  secretInput.placeholder = t(snapshot.secretsSet.ssoClientSecret ? 'admin.sso.secretSaved' : 'admin.sso.secretMissing');
  $('#redirect-uri').textContent = snapshot.ssoRedirectUri;
  $('#private-dir').textContent = snapshot.privateDir;
  renderStatus(snapshot.status);
  showProviderFields();
}

function renderStatus({ ssoReady, passkeyReady }) {
  const pill = (el, on, onKey, offKey) => {
    el.classList.toggle('status-pill--on', on);
    el.replaceChildren(icon(on ? 'check' : 'info'), h('span', {}, t(on ? onKey : offKey)));
  };
  pill($('#status-sso'), ssoReady, 'admin.status.ssoOn', 'admin.status.ssoOff');
  pill($('#status-passkey'), passkeyReady, 'admin.status.passkeyOn', 'admin.status.passkeyOff');
}

function showProviderFields() {
  const provider = form.querySelector('[name="provider"]:checked')?.value || 'microsoft';
  form.querySelectorAll('[data-show-for]').forEach((el) => {
    el.hidden = el.dataset.showFor !== provider;
  });
}

function collect() {
  const out = {};
  form.querySelectorAll('[data-path]').forEach((el) => {
    if (el.type === 'radio') {
      if (el.checked) setPath(out, el.dataset.path, el.value);
    } else if (el.type === 'checkbox') {
      setPath(out, el.dataset.path, el.checked);
    } else if ('list' in el.dataset) {
      setPath(out, el.dataset.path, el.value.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean));
    } else {
      setPath(out, el.dataset.path, el.value.trim());
    }
  });
  return out;
}

function clearErrors() {
  form.querySelectorAll('[data-error-for]').forEach((p) => { p.hidden = true; p.textContent = ''; });
  form.querySelectorAll('[aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
  $('#save-error').hidden = true;
}

function showErrors(fields) {
  let first = null;
  for (const [path, code] of Object.entries(fields)) {
    const box = form.querySelector(`[data-error-for="${path}"]`);
    if (box) {
      box.textContent = t(`admin.error.${code}`);
      box.hidden = false;
    }
    const input = path === 'auth.sso.clientSecret' ? secretInput : form.querySelector(`[data-path="${path}"]`);
    if (input) {
      input.setAttribute('aria-invalid', 'true');
      const details = input.closest('details');
      if (details) details.open = true;
      first = first || input;
    }
  }
  $('#save-error').textContent = t('admin.saveInvalid');
  $('#save-error').hidden = false;
  if (first) first.focus();
}

async function save(event) {
  event.preventDefault();
  clearErrors();
  const button = $('#save');
  button.setAttribute('aria-busy', 'true');
  try {
    const body = { settings: collect(), ssoClientSecret: secretInput.value };
    const was = savedSettings || {};
    const signInChanges = secretInput.value.trim() || differs(getPath(was, 'auth.sso'), getPath(body.settings, 'auth.sso'), SSO_KEYS)
      || differs(getPath(was, 'site'), getPath(body.settings, 'site'), ['publicUrl']);
    if (signInChanges && !(await confirmSourceHold())) return;
    const snapshot = await withProof((proof) => api('/admin/settings', { method: 'POST', body: { ...body, ...proof } }));
    fill(snapshot);
    toast(t('admin.saved'));
    renderAudit();
  } catch (err) {
    if (err.code === 'invalid_settings' && err.data && err.data.fields) {
      showErrors(err.data.fields);
      // Not switched on because the provider did not answer: say what the connection test found.
      if (err.data.fields['auth.sso.enabled'] && err.data.detail) showTestResult(false, `${t('admin.sso.testBad')} ${err.data.detail}`);
    } else if (err.code !== 'cancelled') toast(errorText(err), { tone: 'error' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}

function showTestResult(ok, text) {
  const out = $('#sso-test-result');
  out.className = `test-row__result test-row__result--${ok ? 'ok' : 'bad'}`;
  out.textContent = text;
  out.hidden = false;
}

async function testConnection() {
  const button = $('#sso-test');
  const settings = collect();
  button.setAttribute('aria-busy', 'true');
  $('#sso-test-result').hidden = true;
  try {
    const r = await api('/admin/sso/test', {
      method: 'POST',
      body: { provider: settings.auth.sso.provider, tenantId: settings.auth.sso.tenantId, issuer: settings.auth.sso.issuer },
    });
    showTestResult(true, t('admin.sso.testOk', { host: r.signInPage, keys: r.keys }));
  } catch (err) {
    const why = err.code === 'bad_tenant' ? t('admin.error.shared_tenant')
      : err.code === 'sso_test_failed' ? (err.data && err.data.detail) || '' : errorText(err);
    showTestResult(false, `${t('admin.sso.testBad')} ${why}`.trim());
  } finally {
    button.removeAttribute('aria-busy');
  }
}

async function copyRedirect() {
  try {
    await navigator.clipboard.writeText($('#redirect-uri').textContent);
    toast(t('admin.copied'));
  } catch {
    toast(t('admin.copyFailed'), { tone: 'error' });
  }
}

// ---------- Secrets ----------

// Answers the secrets API gives that have their own words; anything else (offline, too many tries) the usual text.
const SECRET_ERRORS = new Set(['bad_secret_name', 'bad_secret_value', 'secret_from_server', 'secret_locked']);
const secretError = (err) => (err && SECRET_ERRORS.has(err.code) ? t(`admin.error.${err.code}`) : errorText(err));

async function renderSecrets() {
  const { secrets } = await api('/admin/secrets');
  $('#secret-list').replaceChildren(
    ...secrets.map((s) => {
      // Keys that lock stored data (files, two-step codes, signatures) cannot be changed or removed once set;
      // database addresses and the server's other keys are the installer's.
      const state = s.fromServer ? t('admin.secrets.fromServer') : s.locked ? t('admin.secrets.locked')
        : s.editable === false ? t('admin.secrets.fromServer') : s.set ? t('admin.secrets.isSet') : t('admin.secrets.empty');
      const remove = s.fromServer || s.locked || s.editable === false || s.mayChange === false ? null : h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm' }, t('admin.secrets.remove'));
      if (remove) {
        remove.addEventListener('click', async () => {
          if (!(await confirmBox(t('admin.secrets.removeConfirm', { name: s.name }), { danger: true }))) return;
          try {
            await withProof((proof) => api(`/admin/secrets/${encodeURIComponent(s.name)}/delete`, { method: 'POST', body: { ...proof } }));
            toast(t('admin.secrets.removed'));
            await Promise.all([renderSecrets(), renderAudit(), refreshStatus()]);
          } catch (err) {
            if (err.code !== 'cancelled') toast(secretError(err), { tone: 'error' });
          }
        });
      }
      return h('li', { class: 'secret' }, h('code', {}, s.name), h('span', { class: 'secret__state' }, state), remove);
    }),
  );
}

async function addSecret(event) {
  event.preventDefault();
  const name = $('#secret-name').value.trim().toUpperCase();
  const value = $('#secret-value').value;
  if (SIGN_IN_SECRETS.has(name) && value && !(await confirmSourceHold())) return;
  try {
    await withProof((proof) => api('/admin/secrets', { method: 'POST', body: { name, value, ...proof } }));
    $('#secret-name').value = '';
    $('#secret-value').value = '';
    toast(t('admin.secrets.saved'));
    await Promise.all([renderSecrets(), renderAudit(), refreshStatus()]);
  } catch (err) {
    if (err.code !== 'cancelled') toast(secretError(err), { tone: 'error' });
  }
}

async function refreshStatus() {
  const snapshot = await api('/admin/settings');
  renderStatus(snapshot.status);
  secretInput.placeholder = t(snapshot.secretsSet.ssoClientSecret ? 'admin.sso.secretSaved' : 'admin.sso.secretMissing');
}

// ---------- History ----------

/** The change history: searchable, one kind of change at a time, and as a spreadsheet with the same filter. */
async function renderAudit() {
  const qs = new URLSearchParams({ limit: '300' });
  const q = $('#audit-q').value.trim();
  const action = $('#audit-action').value;
  if (q) qs.set('q', q);
  if (action) qs.set('action', action);
  const { entries, integrity, actions } = await api(`/admin/audit/search?${qs}`);
  const exportQs = new URLSearchParams(qs);
  exportQs.delete('limit');
  $('#audit-export').href = `/api/admin/audit.csv?${exportQs}`;
  const select = $('#audit-action');
  if (select.options.length !== actions.length + 1) {
    select.replaceChildren(h('option', { value: '' }, t('admin.audit.allActions')),
      ...actions.map((a) => h('option', { value: a, selected: a === action }, t(`admin.audit.${a}`))));
  }
  const list = $('#audit-list');
  // Whether the history is complete (a hash chain: removing or editing a line shows here).
  const note = $('#audit-integrity');
  if (note && integrity) {
    note.textContent = integrity.ok ? t('admin.audit.intact', { count: integrity.chained }) : t('admin.audit.broken', { line: integrity.brokenAt });
    note.className = `audit-integrity ${integrity.ok ? 'audit-integrity--ok' : 'audit-integrity--bad'}`;
    note.hidden = false;
  }
  if (!entries.length) {
    list.replaceChildren(h('li', {}, t('admin.audit.empty')));
    return;
  }
  list.replaceChildren(
    ...entries.map((e) => {
      const detail = e.fields ? e.fields.join(', ') : e.name || '';
      return h('li', {},
        h('time', { datetime: e.at }, formatDateTime(e.at)),
        h('span', {}, `${t(`admin.audit.${e.action}`)}${e.byName ? ` · ${e.byName}` : ''}${e.ip ? ` · ${e.ip}` : ''}`),
        detail ? clampText(detail, { lines: 2, className: 'fields' }) : null,
      );
    }),
  );
}
