'use strict';

const oidc = require('../oidc');
const { parseUrl } = require('../mailer');

const SSO_SECRET = 'SCX_SSO_CLIENT_SECRET';
const SMTP = 'SCX_SMTP_URL';
const MS_SECRET = 'SCX_DIRSYNC_MS_SECRET';
const GOOGLE_KEY = 'SCX_DIRSYNC_GOOGLE_KEY';
const SECRET_SOURCES = { [SSO_SECRET]: 'sso', [SMTP]: 'mail', [MS_SECRET]: 'directory', [GOOGLE_KEY]: 'directory' };
const FEATURE_SOURCES = { sso: 'sso', dirSync: 'directory' };

const list = (v) => (Array.isArray(v) ? [...v].map(String).sort() : []);

function stateOf(settings, features, { settingsValue = null, secrets = {}, on = {} } = {}) {
  return {
    settings: settingsValue || settings.get() || {},
    secret: (name) => (Object.prototype.hasOwnProperty.call(secrets, name) ? secrets[name] || '' : settings.secret(name) || ''),
    on: (key) => (Object.prototype.hasOwnProperty.call(on, key) ? on[key] === true : !features || typeof features.on !== 'function' || features.on(key)),
  };
}

function ssoPrint(state) {
  const sso = (state.settings.auth || {}).sso || {};
  const ready = state.on('sso') && sso.enabled === true && Boolean(sso.clientId) && Boolean(oidc.issuerFor(sso)) && !oidc.isSharedTenant(sso) && Boolean(state.secret(SSO_SECRET));
  if (!ready) return null;
  return {
    issuer: String(oidc.issuerFor(sso)), tenantId: String(sso.tenantId || ''), clientId: String(sso.clientId), provider: String(sso.provider || ''),
    allowedDomains: list(sso.allowedDomains), matchBy: String(sso.matchBy || 'email'), studentIdClaim: String(sso.studentIdClaim || ''),
  };
}

function directoryPrint(state) {
  if (!state.on('dirSync')) return null;
  const d = state.settings.dirSync || {};
  const provider = d.provider === 'google' ? 'google' : 'microsoft';
  const creds = provider === 'microsoft'
    ? Boolean(d.tenantId && d.clientId && state.secret(MS_SECRET))
    : Boolean(d.googleClientEmail && d.googleAdmin && state.secret(GOOGLE_KEY));
  const mappings = (Array.isArray(d.mappings) ? d.mappings : []).filter((m) => m && typeof m.scope === 'string').map((m) => `${m.scope}>${m.roleId}@${m.unitId}`).sort();
  const domains = list(d.domains);
  if (!creds || !mappings.length || !domains.length) return null;
  return {
    provider, tenantId: String(d.tenantId || ''), clientId: String(d.clientId || ''), googleClientEmail: String(d.googleClientEmail || ''), googleAdmin: String(d.googleAdmin || ''),
    googleCustomer: String(d.googleCustomer || ''), domains, mappings,
  };
}

function mailPrint(state) {
  const smtp = parseUrl(state.secret(SMTP));
  if (!smtp) return null;
  const publicUrl = String((state.settings.site || {}).publicUrl || process.env.SCX_PUBLIC_URL || '').replace(/\/+$/, '');
  return { smtpServer: `${smtp.host}:${smtp.port}`, smtpAccount: smtp.user, publicUrl };
}

const PRINTS = { sso: ssoPrint, directory: directoryPrint, mail: mailPrint };

function changedFields(before, after) {
  if (!after) return [];
  if (!before) return ['turnedOn', ...Object.keys(after).filter((k) => JSON.stringify(after[k]) !== JSON.stringify(Array.isArray(after[k]) ? [] : ''))];
  return Object.keys(after).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
}

function changes(before, after, sources = Object.keys(PRINTS)) {
  const out = [];
  for (const source of sources) {
    const fields = changedFields(PRINTS[source](before), PRINTS[source](after));
    if (fields.length) out.push({ source, fields });
  }
  return out;
}

const turnedOff = (before, after, sources = Object.keys(PRINTS)) => sources
  .filter((source) => PRINTS[source](before) && !PRINTS[source](after))
  .map((source) => ({ source, fields: ['turnedOff'] }));

async function holdChangedSources(holds, before, after, by, sources) {
  if (!holds) return [];
  const found = [...changes(before, after, sources), ...turnedOff(before, after, sources)];
  for (const c of found) await holds.holdSource(c.source, { by, fields: c.fields });
  return found;
}

module.exports = { stateOf, ssoPrint, directoryPrint, mailPrint, changes, changedFields, turnedOff, holdChangedSources, SECRET_SOURCES, FEATURE_SOURCES };
