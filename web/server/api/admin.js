'use strict';

/**
 * Admin back office: settings, university account sign-in, secrets, change history.
 * Only accounts with role "admin". Secret values are write-only: they are never sent back.
 */

const net = require('node:net');
const { HttpError, str } = require('../lib/http');
const { isAllowedUrl, originOf } = require('../lib/urls');
const { SettingsError, isEditableSecret } = require('../lib/settings');
const oidc = require('../lib/oidc');
const { isSsoReady, testConnection, forgetSsoHealth, pinOf, redirectUriFor, SECRET_NAME } = require('./sso');
const { isPasskeyReady } = require('./passkey');
const { clientIp } = require('../lib/security');
const { areasOf } = require('../lib/own-hosts');
const { shownEntry } = require('../lib/audit-entry');
const { createNetwork, parseEntry, entryText, asNumber, MAX_ENTRIES } = require('../lib/network');
const { createProof } = require('../lib/proof');
const { ANY, rejectUnknown, holdsEveryRight, assertHoldsEveryRight } = require('../lib/admin-guard');
const { stateOf, holdChangedSources, SECRET_SOURCES } = require('../lib/protected-holds/sources');

const PROVIDERS = new Set(['microsoft', 'google', 'other']);
const MATCH_BY = new Set(['email', 'studentId']);
const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const TENANT = /^[A-Za-z0-9.-]{1,100}$/;
const CLIENT_ID = /^[\w.\-:/@]{1,200}$/;
const SCOPES = /^[\w:./-]+( [\w:./-]+)*$/;
const CLAIM = /^[\w.:-]{1,64}$/;
const ORDINARY_SECRETS = new Set(['SCX_TURNSTILE_SITE_KEY', 'SCX_TURNSTILE_SECRET_KEY', 'SCX_ANTHROPIC_API_KEY']);


/** The parts of the settings the back office may read and change. */
function editable(s) {
  const auth = s.auth || {};
  const pk = auth.passkey || {};
  const sso = auth.sso || {};
  return {
    site: { publicUrl: (s.site || {}).publicUrl || '' },
    auth: {
      twoFactor: { everyone: (auth.twoFactor || {}).everyone === true },
      passkey: { enabled: Boolean(pk.enabled), rpId: pk.rpId || '', origins: pk.origins || [] },
      sso: {
        enabled: Boolean(sso.enabled),
        provider: PROVIDERS.has(sso.provider) ? sso.provider : 'microsoft',
        tenantId: sso.tenantId || '',
        issuer: sso.issuer || '',
        clientId: sso.clientId || '',
        scopes: sso.scopes || 'openid email profile',
        matchBy: MATCH_BY.has(sso.matchBy) ? sso.matchBy : 'email',
        studentIdClaim: sso.studentIdClaim || '',
        allowedDomains: sso.allowedDomains || [],
      },
    },
    server: { allowedOrigins: (s.server || {}).allowedOrigins || [] },
  };
}

/** Validates a submitted settings object. Returns { value, errors } where errors maps field → code. */
function validate(input, { hasSecret, ssoOn = false, passkeyOn = false, current = {}, ownHosts = {} }) {
  const errors = {};
  const now = editable(current).auth;
  const flag = (sent, kept) => (typeof sent === 'boolean' ? sent : kept);
  const src = input && typeof input === 'object' ? input : {};
  const site = src.site || {};
  const auth = src.auth || {};
  const pk = auth.passkey || {};
  const sso = auth.sso || {};
  const bool = (v) => v === true;
  const text = (v, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const list = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,]+/) : []).map((x) => text(x)).filter(Boolean);

  const urlList = (field, v) => {
    const items = list(v);
    if (items.length > 20) errors[field] = 'too_many';
    const bad = items.find((u) => !isAllowedUrl(u));
    if (bad) errors[field] = 'bad_url';
    return bad ? [] : [...new Set(items.map(originOf))];
  };

  const publicUrl = text(site.publicUrl, 2000);
  if (publicUrl && !isAllowedUrl(publicUrl)) errors['site.publicUrl'] = 'bad_url';
  else if (areasOf(ownHosts, publicUrl).problems.length > areasOf(ownHosts, (current.site || {}).publicUrl).problems.length) errors['site.publicUrl'] = 'own_host';

  const rpId = text(pk.rpId, 253).toLowerCase();
  if (rpId && (!DOMAIN.test(rpId) || net.isIP(rpId))) errors['auth.passkey.rpId'] = 'bad_domain';

  const provider = PROVIDERS.has(sso.provider) ? sso.provider : 'microsoft';
  const tenantId = text(sso.tenantId, 100);
  const issuer = text(sso.issuer, 2000).replace(/\/+$/, '');
  const clientId = text(sso.clientId, 200);
  const scopes = (text(sso.scopes, 300) || 'openid email profile').split(' ').filter((s) => s !== 'offline_access').join(' ');
  const matchBy = MATCH_BY.has(sso.matchBy) ? sso.matchBy : 'email';
  const studentIdClaim = text(sso.studentIdClaim, 64);
  const allowedDomains = [...new Set(list(sso.allowedDomains).map((d) => d.toLowerCase().replace(/^@/, '')))];
  const enabled = ssoOn && Boolean(text(sso.clientId) || text(sso.tenantId) || text(sso.issuer) || hasSecret);

  if (tenantId && !TENANT.test(tenantId)) errors['auth.sso.tenantId'] = 'bad_format';
  // A shared Microsoft address lets any organisation's accounts in (server/lib/oidc.js): only the university's own.
  else if (oidc.isSharedTenant({ provider, tenantId })) errors['auth.sso.tenantId'] = 'shared_tenant';
  if (issuer && !isAllowedUrl(issuer)) errors['auth.sso.issuer'] = 'bad_url';
  if (clientId && !CLIENT_ID.test(clientId)) errors['auth.sso.clientId'] = 'bad_format';
  if (!SCOPES.test(scopes) || !scopes.split(' ').includes('openid')) errors['auth.sso.scopes'] = 'needs_openid';
  if (studentIdClaim && !CLAIM.test(studentIdClaim)) errors['auth.sso.studentIdClaim'] = 'bad_format';
  if (allowedDomains.length > 20) errors['auth.sso.allowedDomains'] = 'too_many';
  if (allowedDomains.some((d) => !DOMAIN.test(d))) errors['auth.sso.allowedDomains'] = 'bad_domain';
  if (enabled) {
    if (provider === 'microsoft' && !tenantId) errors['auth.sso.tenantId'] = 'required';
    if (provider === 'other' && !issuer) errors['auth.sso.issuer'] = 'required';
    if (!clientId) errors['auth.sso.clientId'] = 'required';
    if (!hasSecret) errors['auth.sso.clientSecret'] = 'required';
    if (matchBy === 'studentId' && !studentIdClaim) errors['auth.sso.studentIdClaim'] = 'required';
  }

  return {
    errors,
    value: {
      site: { publicUrl: publicUrl && isAllowedUrl(publicUrl) ? originOf(publicUrl) : '' },
      auth: {
        twoFactor: { everyone: flag((auth.twoFactor || {}).everyone, now.twoFactor.everyone) },
        passkey: { enabled: passkeyOn, rpId, origins: urlList('auth.passkey.origins', pk.origins) },
        sso: { enabled: ssoOn, provider, tenantId, issuer, clientId, scopes, matchBy, studentIdClaim, allowedDomains },
      },
      server: { allowedOrigins: urlList('server.allowedOrigins', (src.server || {}).allowedOrigins) },
    },
  };
}

// ---------- Network addresses and limits ----------

// Limits shown in the back office: [key, where it lives in settings.security, default].
const LIMIT_FIELDS = [
  ['apiPerAccount', ['rateLimits', 'api', 'perAccount'], 300],
  ['apiPerAddress', ['rateLimits', 'api', 'perAddress'], 600],
  ['uploads', ['rateLimits', 'uploads', 'maxPerWindow'], 60],
  ['downloads', ['rateLimits', 'downloads', 'maxPerWindow'], 300],
  ['loginPerAccount', ['loginMaxAttempts'], 10],
  ['loginPerAddress', ['loginMaxAttemptsPerAddress'], 100],
];
const LISTED_FIELDS = [['apiPerAddress', 6000], ['loginPerAddress', 1000]];
const MAX_LIMIT = 1000000;
const LIMIT_MIN = { apiPerAccount: 60, apiPerAddress: 30, uploads: 5, downloads: 10, loginPerAccount: 3, loginPerAddress: 5 };
const LISTED_MIN = { apiPerAddress: 30, loginPerAddress: 5 };
const LIMIT_MAX = { apiPerAccount: 30000, apiPerAddress: 60000, uploads: 6000, downloads: 30000, loginPerAccount: 100, loginPerAddress: 10000 };
const LISTED_MAX = { apiPerAddress: 600000, loginPerAddress: 100000 };
const SETTINGS_SHAPE = {
  settings: {
    site: { publicUrl: ANY },
    auth: {
      twoFactor: { everyone: ANY },
      passkey: { enabled: ANY, rpId: ANY, origins: ANY },
      sso: { enabled: ANY, provider: ANY, tenantId: ANY, issuer: ANY, clientId: ANY, scopes: ANY, matchBy: ANY, studentIdClaim: ANY, allowedDomains: ANY },
    },
    server: { allowedOrigins: ANY },
  },
  ssoClientSecret: ANY,
};
const NETWORK_SHAPE = {
  allowlist: [{ address: ANY, note: ANY }],
  adminOnlyFromAllowlist: ANY,
  listedLimits: Object.fromEntries(Object.keys(LISTED_MIN).map((k) => [k, ANY])),
  limits: Object.fromEntries(Object.keys(LIMIT_MIN).map((k) => [k, ANY])),
};
const NOTE = /[\u0000-\u001f\u007f<>]/g;
const text = (v) => (typeof v === 'string' ? v : '');

function editableNetwork(s) {
  const n = s.network || {};
  const sec = s.security || {};
  const at = (keys) => keys.reduce((o, k) => (o == null ? undefined : o[k]), sec);
  return {
    allowlist: (Array.isArray(n.allowlist) ? n.allowlist : []).map((e) => ({ address: text(e && e.address), note: text(e && e.note) })),
    adminOnlyFromAllowlist: n.adminOnlyFromAllowlist === true,
    listedLimits: Object.fromEntries(LISTED_FIELDS.map(([k, d]) => [k, asNumber((n.listedLimits || {})[k]) || d])),
    limits: Object.fromEntries(LIMIT_FIELDS.map(([k, keys, d]) => [k, asNumber(at(keys)) || d])),
  };
}

/** Validates the network form. Returns { value, errors }; value is { network, security } for the overrides. */
function validateNetwork(input, { currentSecurity }) {
  const errors = {};
  const src = input && typeof input === 'object' ? input : {};
  const rows = Array.isArray(src.allowlist) ? src.allowlist : [];
  if (src.allowlist != null && !Array.isArray(src.allowlist)) errors['network.allowlist'] = 'bad_address';
  if (rows.length > MAX_ENTRIES) errors['network.allowlist'] = 'too_many';
  if (src.adminOnlyFromAllowlist != null && typeof src.adminOnlyFromAllowlist !== 'boolean') errors['network.adminOnlyFromAllowlist'] = 'bad_format';
  const allowlist = [];
  const seen = new Set();
  rows.slice(0, MAX_ENTRIES).forEach((row, i) => {
    const plain = row && typeof row === 'object' && (row.note == null || typeof row.note === 'string');
    const e = plain ? parseEntry(row.address) : { error: 'bad_address' };
    if (e.error) {
      errors['network.allowlist'] = errors['network.allowlist'] || e.error;
      errors[`network.allowlist.${i}`] = e.error;
      return;
    }
    const address = entryText(e);
    if (seen.has(address)) return;
    seen.add(address);
    const note = text(row.note).replace(NOTE, '').trim().slice(0, 60);
    allowlist.push({ address, note });
  });

  const count = (v, field, min, max) => {
    const n = typeof v === 'number' || (typeof v === 'string' && /^\s*\d+\s*$/.test(v)) ? Number(v) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) {
      errors[field] = 'bad_limit';
      return null;
    }
    if (n < min) {
      errors[field] = 'limit_too_low';
      return null;
    }
    if (n > max) {
      errors[field] = 'limit_too_high';
      return null;
    }
    return n;
  };
  const listedIn = src.listedLimits || {};
  const listedLimits = Object.fromEntries(LISTED_FIELDS.map(([k]) => [k, count(listedIn[k], `network.listedLimits.${k}`, LISTED_MIN[k], LISTED_MAX[k])]));
  const limitsIn = src.limits || {};
  const limits = Object.fromEntries(LIMIT_FIELDS.map(([k]) => [k, count(limitsIn[k], `limits.${k}`, LIMIT_MIN[k], LIMIT_MAX[k])]));

  // Keep the parts of security this form does not show (time windows, avatar limit, two-step rules…).
  const security = JSON.parse(JSON.stringify(currentSecurity || {}));
  for (const [k, keys] of LIMIT_FIELDS) {
    let o = security;
    keys.slice(0, -1).forEach((key) => { o = o[key] = o[key] && typeof o[key] === 'object' ? o[key] : {}; });
    o[keys[keys.length - 1]] = limits[k];
  }
  return {
    errors,
    value: { network: { allowlist, adminOnlyFromAllowlist: src.adminOnlyFromAllowlist === true, listedLimits }, security },
  };
}

/** Field names that changed, for the history log (never values). */
function changedFields(before, after, prefix = '') {
  const out = [];
  for (const key of new Set([...Object.keys(before || {}), ...Object.keys(after || {})])) {
    const a = before ? before[key] : undefined;
    const b = after ? after[key] : undefined;
    const name = prefix ? `${prefix}.${key}` : key;
    if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
      out.push(...changedFields(a, b, name));
    } else if (JSON.stringify(a) !== JSON.stringify(b)) {
      out.push(name);
    }
  }
  return out;
}

function register(route, { db, auth, config, settings, access, features, network, mail = null, protectedHolds = null, secondAdmin = null, siteHost = null }) {
  const secondFor = async (user, after, sources) => { if (secondAdmin) await secondAdmin.forSources(user, stateOf(settings, features), after, sources); };
  const requireAdmin = (user) => access.require(user, 'admin.settings');
  const requireSecretChange = (user, name) => {
    if (!ORDINARY_SECRETS.has(name)) assertHoldsEveryRight(access, user);
  };
  const who = (user) => ({ by: user.id, byName: user.name });
  const settable = (name) => !settings.listSecrets().some((s) => s.name === name && (s.fromServer || s.locked));
  const proof = createProof({ db, auth, mail, audit: (user, req, entry) => settings.audit({ ...entry, ...who(user) }) });

  function snapshot(req, user) {
    return {
      canSave: holdsEveryRight(access, user),
      siteModeSwitch: Boolean(siteHost) && !siteHost.locked() && access.can(user, 'system.mode'),
      settings: editable(settings.get()),
      secretsSet: { ssoClientSecret: Boolean(settings.secret(SECRET_NAME)) },
      status: { ssoReady: isSsoReady(settings), passkeyReady: isPasskeyReady(db, settings) },
      ssoRedirectUri: redirectUriFor(req, settings, config),
      privateDir: settings.privateDir,
    };
  }

  route('GET', '/api/admin/settings', async ({ req, user }) => {
    requireAdmin(user);
    return snapshot(req, user);
  }, { feature: 'admin' });

  route('POST', '/api/admin/settings', async ({ req, user, body }) => {
    requireAdmin(user);
    assertHoldsEveryRight(access, user);
    rejectUnknown(body, SETTINGS_SHAPE);
    const newSecret = typeof body.ssoClientSecret === 'string' ? body.ssoClientSecret.trim() : '';
    const hasSecret = Boolean(newSecret || settings.secret(SECRET_NAME));
    const { value, errors } = validate(body.settings, { hasSecret, ssoOn: features.on('sso'), passkeyOn: features.on('passkey'), current: settings.get(), ownHosts: config.app.ownHosts });
    if (Object.keys(errors).length) {
      const err = new HttpError(400, 'invalid_settings');
      err.fields = errors;
      throw err;
    }
    await proof.prove(req, user, body);
    const before = editable(settings.get());
    // Switching the university sign-in on (or pointing it at another provider) only when the provider answers:
    // otherwise every visitor would get a button that ends in an error. Saved settings that do not change it
    // are not tested again, so other settings can be saved while the provider is briefly down.
    const next = value.auth.sso;
    const prev = before.auth.sso;
    const fields = changedFields(before, value);
    if (newSecret) fields.push('auth.sso.clientSecret');
    const kept = { ...next, issuerPin: ((settings.get().auth || {}).sso || {}).issuerPin };
    const moved = !isSsoReady(settings) || ['provider', 'tenantId', 'issuer'].some((k) => prev[k] !== next[k]);
    if (pinOf(kept)) next.issuerPin = kept.issuerPin;
    if (next.enabled && next.clientId && (moved || !next.issuerPin)) {
      try {
        const { issuer } = await testConnection(next, settings);
        next.issuerPin = { for: oidc.issuerFor(next), is: issuer };
      } catch (e) {
        if (moved) {
          const err = new HttpError(400, 'invalid_settings');
          err.fields = { 'auth.sso.enabled': 'sso_unreachable' };
          err.detail = String(e.message || e).slice(0, 300);
          throw err;
        }
      }
    }
    const after = stateOf(settings, features, { settingsValue: { ...settings.get(), ...value }, secrets: newSecret ? { [SECRET_NAME]: newSecret } : {} });
    await secondFor(user, after, ['sso', 'mail']);
    await holdChangedSources(protectedHolds, stateOf(settings, features), after, user, ['sso', 'mail']);
    try {
      if (newSecret) settings.setSecret(SECRET_NAME, newSecret);
    } catch (e) {
      if (e instanceof SettingsError) throw new HttpError(400, e.code);
      throw e;
    }
    settings.saveOverrides({ ...settings.getOverrides(), ...value });
    forgetSsoHealth(); // the sign-in button asks the provider again
    settings.audit({ action: 'settings_saved', fields, ...who(user) });
    return snapshot(req, user);
  }, { feature: 'admin' });

  route('POST', '/api/admin/sso/test', async ({ user, body }) => {
    requireAdmin(user);
    const sso = {
      provider: PROVIDERS.has(body.provider) ? body.provider : 'other',
      tenantId: str(body.tenantId, 100),
      issuer: str(body.issuer, 2000),
    };
    if (sso.provider === 'microsoft' && (!TENANT.test(sso.tenantId) || oidc.isSharedTenant(sso))) throw new HttpError(400, 'bad_tenant');
    try {
      return { ok: true, ...(await testConnection(sso, settings)) };
    } catch (err) {
      const e = new HttpError(400, 'sso_test_failed');
      e.detail = String(err.message || err).slice(0, 300);
      throw e;
    }
  }, { feature: 'sso' });

  // Allowed network addresses, back-office lock and limits. Applies at once (server/lib/network.js).
  const trustProxy = Boolean((config.app.server || {}).trustProxy);
  const networkSnapshot = (req) => {
    const yourAddress = clientIp(req, trustProxy);
    return { ...editableNetwork(settings.get()), yourAddress, yourAddressListed: network.isListed(yourAddress), behindProxy: trustProxy };
  };

  route('GET', '/api/admin/network', async ({ req, user }) => {
    requireAdmin(user);
    return networkSnapshot(req);
  }, { feature: 'admin' });

  route('POST', '/api/admin/network', async ({ req, user, body }) => {
    requireAdmin(user);
    rejectUnknown(body, NETWORK_SHAPE);
    const { value, errors } = validateNetwork(body, { currentSecurity: (settings.getOverrides() || {}).security });
    // Turning the lock on must not shut out the admin who is saving it.
    if (value.network.adminOnlyFromAllowlist && !errors['network.allowlist']) {
      const check = createNetwork({ settings: { get: () => ({ network: value.network }) } });
      if (!check.isListed(clientIp(req, trustProxy))) errors['network.adminOnlyFromAllowlist'] = 'would_lock_you_out';
    }
    if (Object.keys(errors).length) {
      const err = new HttpError(400, 'invalid_settings');
      err.fields = errors;
      throw err;
    }
    await proof.prove(req, user, body);
    const before = editableNetwork(settings.get());
    settings.saveOverrides({ ...settings.getOverrides(), ...value });
    const after = editableNetwork(settings.get());
    settings.audit({ action: 'network_saved', fields: changedFields(before, after), ...who(user), ip: clientIp(req, trustProxy) });
    return networkSnapshot(req);
  }, { feature: 'admin' });

  route('GET', '/api/admin/secrets', async ({ user }) => {
    requireAdmin(user);
    const guarded = holdsEveryRight(access, user);
    return { secrets: settings.listSecrets().map((s) => ({ ...s, mayChange: guarded || ORDINARY_SECRETS.has(s.name) })), privateDir: settings.privateDir };
  }, { feature: 'admin' });

  route('POST', '/api/admin/secrets', async ({ req, user, body }) => {
    requireAdmin(user);
    rejectUnknown(body, { name: ANY, value: ANY });
    const name = str(body.name, 64).toUpperCase();
    // Only the secrets the back office is for: a server switch (SCX_TRUST_PROXY, SCX_TWO_FACTOR_ROLES…) or a
    // database address is the installer's (.env), and keys the server made are not replaced from here.
    if (!isEditableSecret(name)) throw new HttpError(400, 'bad_secret_name');
    requireSecretChange(user, name);
    await proof.prove(req, user, body);
    if (SECRET_SOURCES[name] && settable(name) && typeof body.value === 'string' && body.value && !/[\r\n\0]/.test(body.value) && body.value.length <= 4096) {
      const after = stateOf(settings, features, { secrets: { [name]: body.value } });
      await secondFor(user, after, [SECRET_SOURCES[name]]);
      await holdChangedSources(protectedHolds, stateOf(settings, features), after, user, [SECRET_SOURCES[name]]);
    }
    try {
      settings.setSecret(name, typeof body.value === 'string' ? body.value : '');
    } catch (e) {
      if (e instanceof SettingsError) throw new HttpError(400, e.code);
      throw e;
    }
    settings.audit({ action: 'secret_set', name, ...who(user) });
    return { secrets: settings.listSecrets() };
  }, { feature: 'admin' });

  route('POST', '/api/admin/secrets/:name/delete', async ({ req, user, params, body }) => {
    requireAdmin(user);
    if (!isEditableSecret(params.name)) throw new HttpError(400, 'bad_secret_name');
    requireSecretChange(user, params.name);
    await proof.prove(req, user, body);
    if (SECRET_SOURCES[params.name] && settable(params.name)) await holdChangedSources(protectedHolds, stateOf(settings, features), stateOf(settings, features, { secrets: { [params.name]: '' } }), user, [SECRET_SOURCES[params.name]]);
    let removed;
    try {
      removed = settings.deleteSecret(params.name);
    } catch (e) {
      if (e instanceof SettingsError) throw new HttpError(400, e.code);
      throw e;
    }
    if (!removed) throw new HttpError(404, 'not_found');
    settings.audit({ action: 'secret_deleted', name: params.name, ...who(user) });
    return { secrets: settings.listSecrets() };
  }, { feature: 'admin' });

  route('GET', '/api/admin/audit', async ({ user }) => {
    access.require(user, 'admin.audit');
    // integrity: whether any line of the history was removed or changed since it was written.
    return { entries: settings.readAudit(100).map(shownEntry), integrity: settings.verifyAudit() };
  }, { feature: 'admin' });
}

module.exports = { register, validate, validateNetwork };
