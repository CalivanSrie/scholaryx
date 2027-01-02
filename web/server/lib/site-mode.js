'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { ROOT } = require('./config');
const { privateDirFor, createSettings } = require('./settings');
const { makePrivateDir } = require('./owner-only');
const { siteDirFor } = require('./landing');
const { formsDirFor } = require('./uploads');
const { backupDirFor } = require('./org-migrate');
const { byKey: FEATURE_KEYS } = require('./features');
const { normalize: normalizeLanguages } = require('./languages');
const { isStrict } = require('./strict-mode');

const MODES = ['real', 'demo'];
const DERIVED_SECRETS = ['SCX_FILES_KEY', 'SCX_2FA_KEY', 'SCX_SIGNING_KEY', 'SCX_AUDIT_KEY', 'SCX_FORM_KEY', 'SCX_RECORDS_KEY'];
const DEMO_FEATURES_OFF = ['sso', 'translator', 'dirSync', 'admissions'];
const DEMO_HIDDEN_SECRETS = ['SCX_ANTHROPIC_API_KEY', 'SCX_SSO_CLIENT_SECRET', 'SCX_TURNSTILE_SECRET_KEY', 'SCX_TURNSTILE_SITE_KEY', 'SCX_DIRSYNC_MS_SECRET', 'SCX_DIRSYNC_GOOGLE_KEY', 'SCX_ADMISSIONS_KEY', 'SCX_ADMISSIONS_KEY_PREVIOUS'];
const DEMO_LOCKED_PERMISSIONS = ['system.mode', 'admin.roles', 'site.edit', 'faculty.site', 'staff.content', 'announcements.post', 'docgen.manage', 'translate.use', 'academics.manage', 'fees.manage', 'stats.manage'];
const PRIVATE_FILES = ['settings.json', 'admin-audit.log', 'admin-audit.head', 'sessions.json', 'sessions.reset', 'login-locks.json', 'notifications-seen.json', 'password-resets.json', 'known-secrets.json', 'jobs.json', 'imports', 'dirsync.json'];
const QUICK_TRY = { student: '64000001', teacher: 'teacher-001', staff: 'staff-001', approver: 'approver-001', admin: 'admin' };
const SAMPLE_SEED = path.join(ROOT, 'scripts', 'fixtures', 'seed.json');
const SAMPLE_FILES = path.join(ROOT, 'scripts', 'fixtures', 'files');
const DEMO_SUFFIX = '_demo';

class SiteModeError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const privateRoot = () => privateDirFor(ROOT);
const stateFile = () => path.join(privateRoot(), 'site-mode.json');
const demoDir = () => path.join(privateRoot(), 'demo');

const datedSeedFile = () => path.join(demoDir(), 'seed.json');
const demoSeed = () => (fs.existsSync(datedSeedFile()) ? datedSeedFile() : SAMPLE_SEED);

function lockedMode() {
  const v = String(process.env.SCX_SITE_MODE_LOCK || '').trim().toLowerCase();
  if (MODES.includes(v)) return v;
  return isStrict() || !fs.existsSync(SAMPLE_SEED) ? 'real' : '';
}

function readState() {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return {
      mode: MODES.includes(raw.mode) ? raw.mode : 'real',
      changedAt: typeof raw.changedAt === 'string' ? raw.changedAt : '',
      changedBy: typeof raw.changedBy === 'string' ? raw.changedBy.slice(0, 120) : '',
      via: raw.via === 'cli' ? 'cli' : 'web',
      demoResetOn: typeof raw.demoResetOn === 'string' ? raw.demoResetOn : '',
      demoResetAt: typeof raw.demoResetAt === 'string' ? raw.demoResetAt : '',
      demoResetFailedAt: typeof raw.demoResetFailedAt === 'string' ? raw.demoResetFailedAt : '',
      resetRequestedAt: typeof raw.resetRequestedAt === 'string' ? raw.resetRequestedAt : '',
      resetRequestedBy: typeof raw.resetRequestedBy === 'string' ? raw.resetRequestedBy.slice(0, 120) : '',
      resetPending: raw.resetPending === true,
    };
  } catch {
    return {};
  }
}

function writeState(patch) {
  const next = { mode: 'real', ...readState(), ...patch };
  makePrivateDir(privateRoot());
  const file = stateFile();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
  return next;
}

function current() {
  return lockedMode() || readState().mode || 'real';
}

function realJsonFile(config) {
  const db = config.database || {};
  return path.resolve(config.root || ROOT, (db.json && db.json.file) || 'data/db.json');
}

function paths(mode, config) {
  const root = config.root || ROOT;
  if (mode === 'real') {
    return {
      mode,
      privateDir: privateRoot(),
      uploads: path.resolve(process.env.SCX_UPLOAD_DIR || path.join(root, 'data', 'uploads')),
      site: siteDirFor(root),
      forms: formsDirFor(root),
      backups: backupDirFor(root),
      json: realJsonFile(config),
      snapshot: '',
    };
  }
  const dir = demoDir();
  return {
    mode,
    privateDir: dir,
    uploads: path.join(dir, 'uploads'),
    site: path.join(dir, 'site'),
    forms: path.join(dir, 'files'),
    backups: path.join(dir, 'backups'),
    json: path.join(path.dirname(realJsonFile(config)), 'demo', 'db.json'),
    snapshot: path.join(dir, 'snapshot'),
  };
}

function stores(mode, config) {
  const p = paths(mode, config);
  const list = PRIVATE_FILES.map((f) => path.join(p.privateDir, f));
  list.push(p.uploads, p.site, p.forms, p.backups);
  if ((config.database || {}).adapter === 'json') list.push(p.json);
  if (mode === 'demo') list.push(p.privateDir, p.snapshot);
  return list.map((x) => path.resolve(x));
}

const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
function overlaps(a, b) {
  const x = norm(a);
  const y = norm(b);
  return x === y || x.startsWith(`${y}${path.sep}`) || y.startsWith(`${x}${path.sep}`);
}

function canonicalHost(text) {
  const raw = String(text || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!raw || raw.startsWith('/')) return raw;
  let host = raw;
  try {
    host = new URL(`http://${raw.includes(':') ? `[${raw}]` : raw}`).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  } catch {
    return raw;
  }
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (!mapped) return host;
  const [hi, lo] = [parseInt(mapped[1], 16), parseInt(mapped[2], 16)];
  return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.');
}

function hostKey(u) {
  const raw = canonicalHost(u.searchParams.get('host') || u.hostname);
  const local = !raw || raw.startsWith('/') || raw === 'localhost' || raw.endsWith('.localhost') || /^127(\.\d{1,3}){3}$/.test(raw) || raw === '::1' || raw === '0.0.0.0' || raw === '::';
  return `${local ? 'localhost' : raw}:${u.searchParams.get('port') || u.port || '5432'}`;
}

function parseDbUrl(text) {
  try {
    const u = new URL(text);
    const name = decodeURIComponent(u.pathname.replace(/^\//, ''));
    if (!name) return null;
    return { url: u, name, host: hostKey(u) };
  } catch {
    return null;
  }
}

function realDbUrl(database) {
  return process.env.SCX_DB_URL || ((database || {}).postgres || {}).connectionString || '';
}

function demoDbUrl(database) {
  const real = parseDbUrl(realDbUrl(database));
  if (!real) throw new SiteModeError('demo_db_missing');
  let demo;
  if (process.env.SCX_DEMO_DB_URL) {
    demo = parseDbUrl(process.env.SCX_DEMO_DB_URL);
    if (!demo) throw new SiteModeError('demo_db_bad_url');
  } else {
    const u = new URL(real.url.href);
    u.pathname = `/${encodeURIComponent(`${real.name}${DEMO_SUFFIX}`)}`;
    demo = parseDbUrl(u.href);
  }
  if (!demo.name.endsWith(DEMO_SUFFIX)) throw new SiteModeError('demo_db_name');
  if (demo.name === real.name && demo.host === real.host) throw new SiteModeError('demo_db_same');
  return demo.url.href;
}

function dbIdentity(mode, config) {
  const database = config.database || {};
  if (database.adapter === 'json') return `json:${norm(paths(mode, config).json)}`;
  if (database.adapter === 'postgres') {
    const d = parseDbUrl(mode === 'demo' ? demoDbUrl(database) : realDbUrl(database));
    return d ? `postgres:${d.host}/${d.name}` : '';
  }
  return `${database.adapter}:${mode}`;
}

function dbConfig(mode, database) {
  if (mode === 'real') return database;
  if (database.adapter === 'json') {
    return { ...database, json: { ...(database.json || {}), file: paths('demo', { database }).json, seed: demoSeed() } };
  }
  if (database.adapter === 'postgres') return { ...database, postgres: { ...(database.postgres || {}), url: demoDbUrl(database) } };
  throw new SiteModeError('demo_not_supported');
}

function assertSeparate(config) {
  const real = stores('real', config);
  const demo = stores('demo', config);
  for (const a of real) for (const b of demo) if (overlaps(a, b)) throw new SiteModeError('demo_overlaps_real');
  const dbReal = dbIdentity('real', config);
  const dbDemo = dbIdentity('demo', config);
  if (!dbDemo || dbReal === dbDemo) throw new SiteModeError('demo_overlaps_real');
  if (!overlaps(paths('demo', config).privateDir, demoDir()) || norm(demoDir()) === norm(privateRoot())) throw new SiteModeError('demo_overlaps_real');
  if (admissionsIdentity('real', config)) {
    assertAdmissionsSeparate(config, 'real');
    assertAdmissionsSeparate(config, 'demo');
  }
  return true;
}

const ADMISSIONS_FILE = 'admissions.json';

function withDemoName(file) {
  const ext = path.extname(file);
  return `${path.basename(file, ext)}${DEMO_SUFFIX}${ext}`;
}

function admissionsJsonFile(mode, config) {
  const root = config.root || ROOT;
  const given = String(process.env.SCX_ADMISSIONS_JSON_FILE || '').trim();
  const real = given ? path.resolve(root, given) : path.join(path.dirname(realJsonFile(config)), ADMISSIONS_FILE);
  if (mode !== 'demo') return real;
  return path.join(path.dirname(paths('demo', config).json), withDemoName(real));
}

function admissionsDbUrl(mode) {
  const real = parseDbUrl(String(process.env.SCX_ADMISSIONS_DB_URL || '').trim());
  if (!real) return '';
  if (mode !== 'demo') return real.url.href;
  const u = new URL(real.url.href);
  u.pathname = `/${encodeURIComponent(`${real.name}${DEMO_SUFFIX}`)}`;
  return u.href;
}

function admissionsIdentity(mode, config) {
  const database = config.database || {};
  if (database.adapter === 'json') return `json:${norm(admissionsJsonFile(mode, config))}`;
  if (database.adapter === 'postgres') {
    const d = parseDbUrl(admissionsDbUrl(mode));
    return d ? `postgres:${d.host}/${d.name}` : '';
  }
  return '';
}

function quietIdentity(fn) {
  try {
    return fn() || '';
  } catch {
    return '';
  }
}

function assertAdmissionsSeparate(config, mode = 'real') {
  const mine = admissionsIdentity(mode, config);
  if (!mine) throw new SiteModeError('admissions_db_missing');
  const other = admissionsIdentity(mode === 'demo' ? 'real' : 'demo', config);
  const taken = [dbIdentity('real', config), quietIdentity(() => dbIdentity('demo', config)), other].filter(Boolean);
  if (taken.includes(mine)) throw new SiteModeError('admissions_db_same');
  return true;
}

function demoAvailable(config) {
  try {
    dbConfig('demo', config.database);
    assertSeparate(config);
    return { ok: true, reason: '' };
  } catch (err) {
    return { ok: false, reason: err.code || 'demo_not_supported' };
  }
}

const deriveFrom = (real, name) => (real ? crypto.createHmac('sha256', real).update(`scholaryx-site-mode-demo:${name}`).digest('base64url') : '');

function deriveSecret(name) {
  return deriveFrom(process.env[name] || '', name);
}

const PREVIOUS_SUFFIX = '_PREVIOUS';
const previousOf = (name) => (name.endsWith(PREVIOUS_SUFFIX) && DERIVED_SECRETS.includes(name.slice(0, -PREVIOUS_SUFFIX.length)) ? name.slice(0, -PREVIOUS_SUFFIX.length) : '');

function envFor(mode) {
  if (mode !== 'demo') return process.env;
  const off = String(process.env.SCX_FEATURES_OFF || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const key of DEMO_FEATURES_OFF) if (FEATURE_KEYS.has(key) && !off.includes(key)) off.push(key);
  const cap = (name, max) => String(Math.min(max, /^\d+$/.test(String(process.env[name] || '')) ? Number(process.env[name]) : max));
  return {
    ...process.env,
    SCX_FEATURES_OFF: off.join(','),
    SCX_TURNSTILE_SITE_KEY: '',
    SCX_TURNSTILE_SECRET_KEY: '',
    SCX_MAIL_MAX_PER_HOUR: cap('SCX_MAIL_MAX_PER_HOUR', 20),
    SCX_MAIL_MAX_ACCOUNT_PER_HOUR: cap('SCX_MAIL_MAX_ACCOUNT_PER_HOUR', 10),
    SCX_MAIL_MAX_SECURITY_PER_HOUR: cap('SCX_MAIL_MAX_SECURITY_PER_HOUR', 5),
    SCX_MAIL_MAX_PER_ADDRESS: cap('SCX_MAIL_MAX_PER_ADDRESS', 3),
    SCX_MAIL_MAX_PER_SENDER: cap('SCX_MAIL_MAX_PER_SENDER', 5),
    SCX_MAIL_MAX_PER_STAFF: cap('SCX_MAIL_MAX_PER_STAFF', 10),
  };
}

const demoEmailDomain = () => String(process.env.SCX_DEMO_EMAIL_DOMAIN || '').trim().toLowerCase().replace(/^@/, '');

function demoSecret(name) {
  if (DERIVED_SECRETS.includes(name)) return deriveSecret(name);
  if (previousOf(name)) return deriveFrom(process.env[name] || '', previousOf(name));
  if (DEMO_HIDDEN_SECRETS.includes(name)) return '';
  return process.env[name] || '';
}

const copyOf = (value) => JSON.parse(JSON.stringify(value));

function sharedWithReal(real) {
  const site = real.site || {};
  const server = real.server || {};
  return {
    languages: real.languages ? normalizeLanguages(real.languages) : null,
    publicUrl: typeof site.publicUrl === 'string' ? site.publicUrl : '',
    allowedOrigins: Array.isArray(server.allowedOrigins) ? copyOf(server.allowedOrigins) : [],
    network: real.network && typeof real.network === 'object' && !Array.isArray(real.network) ? copyOf(real.network) : {},
    security: real.security && typeof real.security === 'object' && !Array.isArray(real.security) ? copyOf(real.security) : {},
  };
}

const LIMIT_KEYS = ['rateLimits', 'uploads', 'loginAccountLock', 'loginMaxAttempts', 'loginMaxAttemptsPerAddress', 'loginWindowMinutes'];
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const positive = (v) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
};

function stricter(mine, real, key) {
  if (isPlain(mine) && isPlain(real)) {
    const out = { ...mine };
    for (const k of Object.keys(real)) out[k] = Object.prototype.hasOwnProperty.call(mine, k) ? stricter(mine[k], real[k], k) : copyOf(real[k]);
    return out;
  }
  if (mine === undefined) return real === undefined ? undefined : copyOf(real);
  if (isPlain(mine) || isPlain(real)) return copyOf(real);
  const a = positive(mine);
  const b = positive(real);
  if (b === null) return mine;
  if (a === null) return b;
  return /Minutes$/.test(key) ? Math.max(a, b) : Math.min(a, b);
}

function stricterSecurity(mine, real) {
  const out = isPlain(mine) ? { ...mine } : {};
  for (const key of LIMIT_KEYS) {
    if (!isPlain(real) || real[key] === undefined) continue;
    out[key] = stricter(out[key], real[key], key);
  }
  return out;
}

function realEnvState() {
  const dir = privateRoot();
  return { dir, file: path.join(dir, 'secrets.env'), external: new Set(), fileValues: {} };
}

function realShared(appConfig, envState = realEnvState()) {
  return sharedWithReal(createSettings({ appConfig, envState: { ...envState, dir: privateRoot() } }).get());
}

function withReal(settings, shared) {
  const read = settings.get;
  let from = null;
  let shown = null;
  settings.get = () => {
    const now = read();
    if (now !== from) {
      from = now;
      shown = {
        ...now,
        site: { ...(now.site || {}), publicUrl: shared.publicUrl },
        server: { ...(now.server || {}), allowedOrigins: copyOf(shared.allowedOrigins) },
        network: copyOf(shared.network),
        security: stricterSecurity(now.security, shared.security),
        languages: shared.languages || normalizeLanguages(null),
      };
    }
    return shown;
  };
  return settings;
}

function settingsFor(mode, { appConfig, envState }) {
  if (mode !== 'demo') {
    const settings = createSettings({ appConfig, envState });
    settings.siteMode = 'real';
    return settings;
  }
  const settings = createSettings({
    appConfig,
    envState: { ...envState, dir: demoDir() },
    secrets: { readOnly: true, get: demoSecret },
  });
  settings.siteMode = 'demo';
  const without = (entry, keys) => Object.fromEntries(Object.entries(entry || {}).filter(([key]) => !keys.includes(key)));
  const audit = settings.audit;
  settings.audit = (entry) => audit(without(entry, ['ip']));
  const readAudit = settings.readAudit;
  settings.readAudit = (...args) => readAudit(...args).map((entry) => without(entry, ['ip', 'hash', 'prev', 'mac']));
  return withReal(settings, realShared(appConfig, envState));
}

function ensureRealKeys(realSettings, { recordsFree = false } = {}) {
  for (const name of DERIVED_SECRETS) {
    if (process.env[name] || (name === 'SCX_RECORDS_KEY' && (recordsFree !== true || (realSettings.getOverrides().vaultChecks || {}).records))) continue;
    realSettings.setSecret(name, crypto.randomBytes(32).toString('base64url'));
  }
}

function megabytes(name, fallback) {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

const demoLimits = () => ({
  uploadBytes: Math.round(megabytes('SCX_DEMO_UPLOAD_MB', 2) * 1024 * 1024),
  quotaBytes: Math.round(megabytes('SCX_DEMO_QUOTA_MB', 300) * 1024 * 1024),
});

function manifestOf() {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(demoDir(), 'snapshot', 'manifest.json'), 'utf8'));
    return m && typeof m === 'object' && Array.isArray(m.accounts) ? m : null;
  } catch {
    return null;
  }
}

function bangkokDay(now = Date.now()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(now)).map((p) => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

function nightlyDue(state, now = Date.now()) {
  const { day, hour } = bangkokDay(now);
  return hour >= 3 && state.demoResetOn !== day;
}

function nextNightly(state, now = Date.now()) {
  if (nightlyDue(state, now)) return new Date(now).toISOString();
  const at = Date.parse(`${bangkokDay(now).day}T03:00:00+07:00`);
  return new Date(at > now ? at : at + 24 * 3600e3).toISOString();
}

module.exports = {
  MODES, DERIVED_SECRETS, DEMO_FEATURES_OFF, DEMO_HIDDEN_SECRETS, demoSecret, DEMO_LOCKED_PERMISSIONS, PRIVATE_FILES, QUICK_TRY, SAMPLE_SEED, SAMPLE_FILES, DEMO_SUFFIX,
  demoSeed, datedSeedFile, SiteModeError, privateRoot, stateFile, demoDir, lockedMode, readState, writeState, current, paths, stores, overlaps,
  parseDbUrl, realDbUrl, demoDbUrl, dbIdentity, dbConfig, assertSeparate, demoAvailable, admissionsJsonFile, admissionsDbUrl, admissionsIdentity, assertAdmissionsSeparate, ADMISSIONS_FILE, deriveSecret, deriveFrom, envFor, demoEmailDomain,
  settingsFor, realShared, ensureRealKeys, demoLimits, manifestOf, bangkokDay, nightlyDue, nextNightly,
};
