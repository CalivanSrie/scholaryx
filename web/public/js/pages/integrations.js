import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, hasText } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { withProof } from '../components/proof-dialog.js';
import { startKeys } from './integrations-keys.js';
import { startWebhooks } from './integrations-webhooks.js';
import { setUpTabs } from './office-tabs.js';
import { cardTable } from '../components/table-cards.js';

const ROUTES = [
  ['/api/v1/org/units', 'org.read', 'units'],
  ['/api/v1/terms', 'academics.read', 'terms'],
  ['/api/v1/calendar/events', 'academics.read', 'events'],
  ['/api/v1/courses', 'academics.read', 'courses'],
  ['/api/v1/curricula', 'academics.read', 'curricula'],
  ['/api/v1/sections', 'academics.read', 'sections'],
  ['/api/v1/announcements', 'announcements.read', 'announcements'],
  ['/api/v1/verify/:code', 'documents.verify', 'verify'],
  ['/api/v1/people', 'people.read', 'people'],
  ['/api/v1/people/:id', 'people.read', 'person'],
  ['/api/v1/sections/:id/enrolments', 'enrolments.read', 'enrolments'],
];
const SCOPES = ['org.read', 'academics.read', 'announcements.read', 'documents.verify', 'people.read', 'enrolments.read'];
const ERRORS = ['401 invalid_key', '403 scope_missing', '403 address_not_allowed', '404 not_found', '400 bad_request', '429 too_many_requests'].map((x) => x.split(' '));
const SETTINGS = ['maxKeys', 'maxWebhooks', 'defaultRate', 'maxDays'];

export function say(text) {
  const box = $('#ig-message');
  box.textContent = text || '';
  box.hidden = !text;
  if (text) box.scrollIntoView({ block: 'nearest' });
}

export function problemText(err) {
  if (err && err.code === 'invalid_fields' && err.data && err.data.fields) {
    const parts = Object.entries(err.data.fields).map(([field, reason]) => {
      const name = hasText(`integrations.field.${field}`) ? t(`integrations.field.${field}`) : field;
      return `${name}: ${hasText(`integrations.reason.${reason}`) ? t(`integrations.reason.${reason}`) : reason}`;
    });
    return `${t('integrations.fixFields')} ${parts.join(' · ')}`;
  }
  return errorText(err);
}

export function showSecret(text, hintKey) {
  const box = $('#ig-secret');
  $('#ig-secret-text').textContent = text;
  $('#ig-secret-hint').textContent = t(hintKey);
  box.hidden = false;
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function hideSecret() {
  $('#ig-secret-text').textContent = '';
  $('#ig-secret').hidden = true;
}

async function copySecret() {
  const text = $('#ig-secret-text').textContent;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    toast(t('integrations.copied'));
  } catch {
    say(t('integrations.copyFailed'));
  }
}

function docTable(caption, heads, rows) {
  return h('div', { class: 'ig-table-wrap', tabindex: '0', role: 'region', 'aria-label': caption }, cardTable(h('table', { class: 'data-table ig-table' },
    h('caption', { class: 'visually-hidden' }, caption),
    h('thead', {}, h('tr', {}, ...heads.map((x) => h('th', { scope: 'col' }, x)))),
    h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((cell, i) => (i === 0 ? h('th', { scope: 'row' }, cell) : h('td', {}, cell)))))))));
}

function renderDocs() {
  const code = (x) => h('code', { class: 'ig-code ig-code--inline' }, x);
  $('#ig-docs').replaceChildren(
    h('p', { class: 'ig-hint' }, t('integrations.docs.intro')),
    h('h3', { class: 'ig-subtitle' }, t('integrations.docs.authTitle')),
    h('p', { class: 'ig-hint' }, t('integrations.docs.auth')),
    h('pre', { class: 'ig-pre' }, 'Authorization: Bearer scx_XXXXXXXX_...'),
    h('h3', { class: 'ig-subtitle' }, t('integrations.docs.routesTitle')),
    docTable(t('integrations.docs.routesTitle'), [t('integrations.docs.col.route'), t('integrations.docs.col.scope'), t('integrations.docs.col.what')],
      ROUTES.map(([route, scope, what]) => [code(`GET ${route}`), code(scope), t(`integrations.docs.route.${what}`)])),
    h('p', { class: 'ig-hint' }, t('integrations.docs.paging')),
    h('p', { class: 'ig-hint' }, t('integrations.docs.answerSigned')),
    h('pre', { class: 'ig-pre' }, 'X-Scholaryx-Signature: t=1765432100,v1=5f2c...\nexpected = HMAC_SHA256(hex(SHA256(key)), t + "." + "GET " + pathAndQuery + "\\n" + rawBody)  (hex)'),
    h('h3', { class: 'ig-subtitle' }, t('integrations.docs.scopesTitle')),
    docTable(t('integrations.docs.scopesTitle'), [t('integrations.docs.col.scope'), t('integrations.docs.col.what')],
      SCOPES.map((s) => [code(s), t(`integrations.scope.${s}`)])),
    h('h3', { class: 'ig-subtitle' }, t('integrations.docs.errorsTitle')),
    docTable(t('integrations.docs.errorsTitle'), [t('integrations.docs.col.status'), t('integrations.docs.col.code'), t('integrations.docs.col.what')],
      ERRORS.map(([status, c]) => [status, code(c), t(`integrations.docs.error.${c}`)])),
    h('h3', { class: 'ig-subtitle' }, t('integrations.docs.hooksTitle')),
    h('p', { class: 'ig-hint' }, t('integrations.docs.hooks')),
    h('pre', { class: 'ig-pre' }, 'X-Scholaryx-Event: case.decided\nX-Scholaryx-Delivery: wd_...\nX-Scholaryx-Signature: t=1765432100,v1=5f2c...'),
    h('p', { class: 'ig-hint' }, t('integrations.docs.signature')),
    h('pre', { class: 'ig-pre' }, 'expected = HMAC_SHA256(secret, t + "." + rawBody)  (hex)\nok = constantTimeEqual(expected, v1) && |now - t| <= 300'),
    h('p', { class: 'ig-hint' }, t('integrations.docs.retries')));
}

async function loadSettings() {
  const out = await api('/admin/integrations/settings');
  const form = $('#ig-settings-form');
  const fields = SETTINGS.map((k) => {
    const [min, max] = out.limits[k];
    return h('div', { class: 'field' },
      h('label', { class: 'field__label', for: `ig-set-${k}` }, t(`integrations.setting.${k}`)),
      h('input', { class: 'field__input', id: `ig-set-${k}`, name: k, type: 'number', min, max, step: 1, required: true, value: out.settings[k], inputmode: 'numeric' }),
      h('p', { class: 'field__hint' }, t('integrations.between', { min, max })));
  });
  const hosts = out.hosts.length ? t('integrations.hostsList', { hosts: out.hosts.join(', ') }) : t('integrations.hostsNone');
  form.replaceChildren(h('div', { class: 'ig-grid' }, ...fields), h('p', { class: 'ig-hint' }, hosts),
    h('div', { class: 'ig-actions' }, h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, t('integrations.save'))));
}

async function saveSettings(event) {
  event.preventDefault();
  const form = event.target;
  const next = {};
  for (const k of SETTINGS) next[k] = Number(form.elements[k].value);
  say('');
  try {
    await withProof((proof) => api('/admin/integrations/settings', { method: 'POST', body: { settings: next, ...proof } }));
    toast(t('integrations.saved'));
    await loadSettings();
  } catch (err) {
    if (err && err.code === 'cancelled') return;
    say(problemText(err));
  }
}

function onceDone(fn) {
  let done = false;
  return async () => {
    if (done) return;
    await fn();
    done = true;
  };
}

start(async () => {
  const { me } = await boot({ page: 'integrations', titleKey: 'integrations.pageTitle' });
  const session = (me && me.integrations) || {};
  renderDocs();
  $('#ig-secret-copy').addEventListener('click', copySecret);
  $('#ig-secret-done').addEventListener('click', hideSecret);
  const manage = Boolean(session.manage);
  if (manage) $('#ig-settings-form').addEventListener('submit', saveSettings);
  const caseId = new URLSearchParams(location.search).get('case') || '';
  const show = setUpTabs('ig', 'integrations', manage ? ['keys', 'webhooks', 'docs', 'settings'] : ['docs'], {
    keys: onceDone(() => startKeys({ me, caseId })),
    webhooks: onceDone(() => startWebhooks({ on: Boolean(session.webhooks) })),
    docs: async () => { if (!manage) say(t('integrations.noAccess')); },
    settings: onceDone(loadSettings),
  });
  await show();
  window.addEventListener('hashchange', show);
});
