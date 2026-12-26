'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { HttpError } = require('../http');
const { createBase } = require('../exams/common');
const AR = require('../academics/rules');
const { isLive, identityOfThisProcess } = require('../running-server');
const PG = require('./pg');
const J = require('./json');
const C = require('./crypt');
const R = require('./records');
const T = require('./test-restore');
const A = require('./admissions');

const FEATURE = 'backups';
const RIGHT = 'admin.backups';
const LOCK = '.scholaryx-backup.lock';
const DEFAULTS = { schedule: { enabled: false, days: [1, 2, 3, 4, 5, 6, 7], hour: 2 }, testAfter: true, keep: 14 };
const SETTING_KEYS = ['schedule', 'testAfter', 'keep'];
const SCHEDULE_KEYS = ['enabled', 'days', 'hour'];
const CODE = /^[a-z][a-z0-9_]{1,59}$/;
const DRIVERS = [PG.driver, J.driver];
const WEEKDAYS = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
const FOLDERS = ['uploads', 'forms', 'private'];
const RESTORE_COMMAND = 'npm run db:restore -- --file <name> --yes-replace-all-data';
const LEFTOVER = /^\.\.?scholaryx-\d{8}-\d{6}\.(dump|json)(\.enc)?\.part(\.[0-9a-f]{12}\.tmp)?$/;
const TEST_FOLDER = /^(restore-)?[0-9a-f]{16}$/;
const STALE_MS = 60 * 60 * 1000;
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function codeError(code, status = 0) {
  const err = status ? new HttpError(status, code) : new Error(code);
  err.code = code;
  return err;
}

function readSettings(given, current = DEFAULTS) {
  const fields = {};
  if (!isPlain(given)) throw Object.assign(new HttpError(400, 'invalid_fields'), { fields: { settings: 'invalid' } });
  const out = { schedule: { ...current.schedule, days: [...current.schedule.days] }, testAfter: current.testAfter, keep: current.keep };
  for (const k of Object.keys(given)) if (!SETTING_KEYS.includes(k)) fields[k] = 'unknown_setting';
  if (given.schedule !== undefined) {
    const s = given.schedule;
    if (!isPlain(s)) fields.schedule = 'invalid';
    else {
      for (const k of Object.keys(s)) if (!SCHEDULE_KEYS.includes(k)) fields[`schedule.${k}`] = 'unknown_setting';
      if (s.enabled !== undefined) {
        if (typeof s.enabled !== 'boolean') fields['schedule.enabled'] = 'invalid';
        else out.schedule.enabled = s.enabled;
      }
      if (s.days !== undefined) {
        const ok = Array.isArray(s.days) && s.days.length >= 1 && s.days.length <= 7 && s.days.every((d) => Number.isInteger(d) && d >= 1 && d <= 7) && new Set(s.days).size === s.days.length;
        if (!ok) fields['schedule.days'] = 'invalid';
        else out.schedule.days = [...s.days].sort((a, b) => a - b);
      }
      if (s.hour !== undefined) {
        if (!Number.isInteger(s.hour) || s.hour < 0 || s.hour > 23) fields['schedule.hour'] = 'invalid';
        else out.schedule.hour = s.hour;
      }
    }
  }
  if (given.testAfter !== undefined) {
    if (typeof given.testAfter !== 'boolean') fields.testAfter = 'invalid';
    else out.testAfter = given.testAfter;
  }
  if (given.keep !== undefined) {
    if (!Number.isInteger(given.keep) || given.keep < 3 || given.keep > 60) fields.keep = 'invalid';
    else out.keep = given.keep;
  }
  if (Object.keys(fields).length) throw Object.assign(new HttpError(400, 'invalid_fields'), { fields });
  return out;
}

function appVersion() {
  try {
    const v = require('../../../package.json').version;
    return typeof v === 'string' ? v.slice(0, 40) : null;
  } catch {
    return null;
  }
}

const two = (n) => String(n).padStart(2, '0');
const stampOf = (d) => `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;

async function sha256Of(file) {
  const hash = crypto.createHash('sha256');
  const fh = await fsp.open(file, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024);
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (!bytesRead) break;
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    await fh.close();
  }
  return hash.digest('hex');
}

function lockHeld(file) {
  try {
    const info = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isLive(info);
  } catch (err) {
    return !(err && err.code === 'ENOENT') && fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < 60 * 60 * 1000;
  }
}

function takeLockFile(dir) {
  PG.makeBackupDir(dir);
  const file = path.join(dir, LOCK);
  const note = JSON.stringify({ pid: process.pid, at: new Date().toISOString(), ...identityOfThisProcess() });
  const open = () => {
    const fd = fs.openSync(file, 'wx', 0o600);
    try {
      fs.writeSync(fd, note);
    } finally {
      fs.closeSync(fd);
    }
  };
  try {
    open();
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    if (lockHeld(file)) return null;
    fs.rmSync(file, { force: true });
    try {
      open();
    } catch (again) {
      if (again.code === 'EEXIST') return null;
      throw again;
    }
  }
  return () => {
    try {
      const now = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (now.pid === process.pid) fs.rmSync(file, { force: true });
    } catch {
      fs.rmSync(file, { force: true });
    }
  };
}

function nearestWritable(dir) {
  let p = path.resolve(dir);
  while (!fs.existsSync(p)) {
    const up = path.dirname(p);
    if (up === p) return false;
    p = up;
  }
  try {
    if (!fs.statSync(p).isDirectory()) return false;
    fs.accessSync(p, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function createBackups({
  db, settings, access, features = null, ctx = null, siteMode = 'real', dir = '', privateDir = '', uploadsDir = '', database = null,
  env = process.env, spawnImpl = undefined, clientImpl = undefined, clock = Date.now, log = console, modeNow = null,
} = {}) {
  const svc = createBase({ db, settings, access, features, log, feature: FEATURE, tag: 'backups' });
  const baseOn = svc.on;
  Object.assign(svc, { db, settings, access, log, FEATURE, RIGHT, env });
  svc.ctx = ctx;
  svc.clock = clock;
  svc.dir = () => (dir ? path.resolve(dir) : '');
  svc.privateDir = () => (privateDir ? path.resolve(privateDir) : '');
  svc.uploadsDir = () => (uploadsDir ? path.resolve(uploadsDir) : '');
  svc.records = R.createRecords(svc.privateDir(), { exists: (file) => !svc.dir() || fs.existsSync(path.join(svc.dir(), file)) });
  svc.mode = () => (siteMode === 'demo' ? 'demo' : 'real');
  svc.modeNow = modeNow || (() => require('../site-mode').current());
  svc.zone = () => AR.settingsOf(settings).timezone;
  svc.rootId = () => access.tree().rootId;
  svc.holds = (user) => svc.can(user, RIGHT, { unitId: svc.rootId() });
  svc.driver = () => DRIVERS.find((d) => d.supported(db)) || null;
  svc.pgOptions = () => ((database && database.postgres) || {});
  svc.liveUrl = () => {
    const o = svc.pgOptions();
    return o.url || env.SCX_DB_URL || o.connectionString || '';
  };
  svc.writable = () => Boolean(svc.dir()) && Boolean(svc.privateDir()) && nearestWritable(svc.dir());
  svc.ready = () => {
    const d = svc.driver();
    if (!d || !svc.writable()) return false;
    return d.name !== 'postgres' || Boolean(svc.liveUrl());
  };
  svc.on = () => baseOn() && svc.ready();
  svc.key = () => C.keyFrom(env.SCX_BACKUP_KEY);
  svc.config = () => svc.settingsOf('backups', DEFAULTS, (saved) => readSettings(saved, DEFAULTS));
  svc.readSettings = (given) => readSettings(given, svc.config());
  svc.session = (user) => ({ manage: svc.mode() === 'real' && svc.on() && svc.holds(user) });
  svc.testPlace = () => {
    const d = svc.driver();
    if (!d) return null;
    if (d.name === 'json') return { kind: 'folder' };
    const place = T.testDatabase({ env, database, liveUrl: svc.liveUrl() });
    return place ? { kind: 'database', ...place } : null;
  };

  let busy = false;
  svc.running = () => busy;
  svc.withLock = async (fn) => {
    if (busy) throw codeError('backup_running', 409);
    busy = true;
    let release = null;
    try {
      release = takeLockFile(svc.dir());
      if (!release) throw codeError('backup_running', 409);
      return await fn();
    } finally {
      if (release) release();
      busy = false;
    }
  };

  svc.guard = () => {
    if (!svc.on()) throw new HttpError(404, 'not_found');
    if (svc.mode() === 'demo' || svc.modeNow() !== svc.mode()) throw new HttpError(403, 'demo_locked');
  };
  svc.requireManager = (user) => {
    if (!svc.holds(user)) throw new HttpError(403, 'forbidden');
  };
  svc.audit = (entry, by = null) => settings.audit({ ...entry, ...(by ? { by: by.id, byName: by.name || '' } : { by: 'system', byName: 'system' }) });

  svc.freshName = (started, ext) => {
    const taken = new Set(svc.records.list().map((r) => r.id));
    for (let i = 0; i < 120; i += 1) {
      const stamp = stampOf(new Date(started.getTime() + i * 1000));
      const name = `scholaryx-${stamp}.${ext}`;
      if (taken.has(`bk_${stamp}`) || fs.existsSync(path.join(svc.dir(), name)) || fs.existsSync(path.join(svc.dir(), `${name}.enc`))) continue;
      return { id: `bk_${stamp}`, name };
    }
    throw codeError('backup_running', 409);
  };

  svc.makeOne = async (by) => {
    const driver = svc.driver();
    const dirNow = svc.dir();
    const started = new Date(svc.clock());
    const { id, name } = svc.freshName(started, driver.ext);
    const base = {
      id, file: name, driver: driver.name, size: 0, sha256: '', startedAt: started.toISOString(), finishedAt: null, by, ok: false, error: null,
      manifest: { appVersion: appVersion(), tables: {} }, test: null,
    };
    const part = path.join(dirNow, `.${name}.part`);
    const encPart = path.join(dirNow, `.${name}.enc.part`);
    try {
      const key = svc.key();
      if (key.state === 'invalid') throw codeError('backup_key_invalid');
      PG.makeBackupDir(dirNow);
      if (driver.name === 'postgres') PG.startDumpFile(dirNow, name);
      const made = await driver.make({ db, part, url: svc.liveUrl(), opts: svc.pgOptions(), spawnImpl, clientImpl, env });
      fs.chmodSync(part, 0o600);
      if (fs.statSync(part).size < driver.minBytes) throw codeError('backup_too_small');
      let ready = part;
      let file = name;
      if (key.state === 'ok') {
        fs.rmSync(encPart, { force: true });
        await C.encryptFile(part, encPart, key.key);
        fs.rmSync(part, { force: true });
        ready = encPart;
        file = `${name}.enc`;
      }
      const sha256 = await sha256Of(ready);
      const size = fs.statSync(ready).size;
      const target = path.join(dirNow, file);
      if (fs.existsSync(target)) throw codeError('backup_exists');
      fs.renameSync(ready, target);
      const row = svc.records.add({ ...base, file, size, sha256, finishedAt: new Date(svc.clock()).toISOString(), ok: true, manifest: { appVersion: appVersion(), tables: (made && made.tables) || {} } });
      return row;
    } catch (err) {
      fs.rmSync(part, { force: true });
      fs.rmSync(encPart, { force: true });
      const code = err && typeof err.code === 'string' && CODE.test(err.code) ? err.code : 'backup_failed';
      return svc.records.add({ ...base, finishedAt: new Date(svc.clock()).toISOString(), ok: false, error: code });
    }
  };

  svc.makeAdmissions = (row, { keep = svc.config().keep } = {}) => A.makeAdmissions({
    backupsDir: svc.dir(), stamp: String(row.id).replace(/^bk_/, ''), driver: svc.driver(), env, admissionsDb: svc.ctx ? svc.ctx.admissionsDb : null,
    opts: svc.pgOptions(), key: svc.key(), keep, spawnImpl,
  });
  svc.admissionsAudit = (made) => (made.ok ? { action: 'backup_admissions_made', name: `${made.file} size=${made.size}` } : { action: 'backup_admissions_failed', name: made.error });

  svc.run = async ({ by, user = null } = {}) => {
    svc.guard();
    return svc.withLock(async () => {
      const row = await svc.makeOne(by);
      if (row.ok) {
        svc.audit({ action: 'backup_made', name: `${row.id} size=${row.size}` }, user);
        const made = await svc.makeAdmissions(row);
        if (made) svc.audit(svc.admissionsAudit(made), user);
        try {
          await svc.rotateNow();
        } catch (err) {
          log.warn(`[backups] rotation failed: ${(err && err.code) || 'error'}`);
        }
      } else {
        svc.audit({ action: 'backup_failed', name: `${row.id} ${row.error}` }, user);
      }
      return row;
    });
  };

  svc.fileOf = (row) => path.join(svc.dir(), row.file);

  svc.test = async (id, { by, user = null } = {}) => {
    svc.guard();
    const place = svc.testPlace();
    if (!place) throw codeError('test_unavailable', 409);
    const row = svc.records.get(id);
    if (!row) throw new HttpError(404, 'not_found');
    const driver = svc.driver();
    if (row.driver !== driver.name) throw codeError('test_unavailable', 409);
    if (!row.ok || row.removedAt || !fs.existsSync(svc.fileOf(row))) throw codeError('backup_missing', 409);
    return svc.withLock(async () => {
      const result = await T.runTest({ svc, row, driver, place, spawnImpl, clientImpl });
      const test = { at: new Date(svc.clock()).toISOString(), by, ok: result.ok === true, tables: result.tables || {}, missing: result.missing || [], error: result.ok ? null : result.error || 'test_failed', sealed: result.sealed || null };
      const saved = svc.records.update(row.id, { test });
      svc.audit({ action: 'backup_tested', name: `${row.id} ${test.ok ? 'ok' : `failed ${test.error}`}` }, user);
      return (saved && saved.test) || test;
    });
  };

  svc.cleanStale = () => {
    const before = svc.clock() - STALE_MS;
    const old = (p) => {
      try {
        return fs.lstatSync(p).mtimeMs < before;
      } catch {
        return false;
      }
    };
    let cleaned = 0;
    const dirNow = svc.dir();
    if (dirNow && fs.existsSync(dirNow)) {
      for (const n of fs.readdirSync(dirNow)) {
        const p = path.join(dirNow, n);
        if (!LEFTOVER.test(n) || !old(p)) continue;
        fs.rmSync(p, { force: true });
        cleaned += 1;
      }
    }
    const base = svc.privateDir() ? path.join(svc.privateDir(), 'restore-test') : '';
    if (base && fs.existsSync(base)) {
      for (const n of fs.readdirSync(base)) {
        const p = path.join(base, n);
        if (!TEST_FOLDER.test(n) || !old(p)) continue;
        fs.rmSync(p, { recursive: true, force: true });
        cleaned += 1;
      }
    }
    if (cleaned) log.warn(`[backups] removed ${cleaned} leftover part files or test folders`);
    return cleaned;
  };

  svc.sweep = async () => {
    if (!svc.on() || !fs.existsSync(svc.dir())) return { skipped: 'off' };
    try {
      return { cleaned: await svc.withLock(async () => svc.cleanStale()) };
    } catch (err) {
      if (err && err.code === 'backup_running') return { skipped: 'running' };
      throw err;
    }
  };

  svc.rotateNow = async () => {
    const dirNow = svc.dir();
    svc.cleanStale();
    if (!fs.existsSync(dirNow)) return { removed: 0 };
    const keep = svc.config().keep;
    const files = fs.readdirSync(dirNow).filter((n) => R.NAME.test(n)).sort();
    const rows = svc.records.list();
    const tested = rows.filter((r) => r.ok && !r.removedAt && r.test && r.test.ok && files.includes(r.file)).sort((a, b) => (a.id < b.id ? 1 : -1))[0];
    const kept = new Set(files.slice(-keep));
    if (tested) kept.add(tested.file);
    const gone = files.filter((f) => !kept.has(f));
    const at = new Date(svc.clock()).toISOString();
    for (const f of gone) {
      fs.rmSync(path.join(dirNow, f), { force: true });
      const row = rows.find((r) => r.file === f);
      if (row) svc.records.update(row.id, { removedAt: at });
    }
    if (gone.length) svc.audit({ action: 'backups_rotated', name: `removed=${gone.length} kept=${files.length - gone.length}` });
    return { removed: gone.length };
  };

  svc.rotate = async () => {
    if (!svc.on() || svc.mode() === 'demo' || svc.modeNow() !== svc.mode()) return { skipped: 'off' };
    try {
      return await svc.withLock(() => svc.rotateNow());
    } catch (err) {
      if (err && err.code === 'backup_running') return { skipped: 'running' };
      throw err;
    }
  };

  svc.localNow = () => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: svc.zone(), weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(svc.clock())).map((p) => [p.type, p.value]));
    return { weekday: WEEKDAYS[parts.weekday] || 0, hour: Number(parts.hour), key: `${parts.year}-${parts.month}-${parts.day}T${parts.hour}` };
  };
  svc.hourKeyOf = (iso) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: svc.zone(), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}`;
  };

  svc.tick = async () => {
    if (!svc.on()) return { skipped: 'off' };
    if (svc.mode() === 'demo' || svc.modeNow() !== svc.mode()) return { skipped: 'mode' };
    const cfg = svc.config();
    if (!cfg.schedule.enabled) return { skipped: 'schedule_off' };
    const now = svc.localNow();
    if (!cfg.schedule.days.includes(now.weekday) || now.hour !== cfg.schedule.hour) return { skipped: 'not_due' };
    if (svc.records.list().some((r) => r.by === 'schedule' && r.startedAt && svc.hourKeyOf(r.startedAt) === now.key)) return { skipped: 'done' };
    let row;
    try {
      row = await svc.run({ by: 'schedule' });
    } catch (err) {
      if (err && err.code === 'backup_running') return { skipped: 'running' };
      throw err;
    }
    let tested = null;
    if (row.ok && cfg.testAfter && svc.testPlace()) {
      try {
        tested = await svc.test(row.id, { by: 'schedule' });
      } catch (err) {
        tested = { ok: false, error: (err && err.code) || 'test_failed' };
      }
    }
    return { id: row.id, ok: row.ok, tested: tested ? tested.ok : null };
  };

  svc.byOf = (row, user) => (row.by === 'schedule' || row.by === 'restore' || row.by === 'cli' ? row.by : user && row.by === user.id ? 'you' : 'person');
  svc.itemView = (row, user) => {
    const total = Object.values(row.manifest.tables).reduce((a, b) => a + b, 0);
    return {
      id: row.id, file: row.file, driver: row.driver, size: row.size, sha256: row.sha256, startedAt: row.startedAt, finishedAt: row.finishedAt,
      by: svc.byOf(row, user), ok: row.ok, error: row.error, encrypted: row.file.endsWith('.enc'), removed: Boolean(row.removedAt),
      tables: Object.keys(row.manifest.tables).length, rows: total,
      test: row.test ? { at: row.test.at, by: svc.byOf(row.test, user), ok: row.test.ok, error: row.test.error, tables: Object.keys(row.test.tables).length, missing: row.test.missing.slice(0, 50), sealed: row.test.sealed } : null,
    };
  };

  svc.view = (user, query = null) => {
    const get = (k) => (query && typeof query.get === 'function' ? query.get(k) : '');
    const limit = Math.min(200, Math.max(1, Number.parseInt(get('limit'), 10) || 50));
    const offset = Math.max(0, Number.parseInt(get('offset'), 10) || 0);
    const rows = svc.records.list();
    const cfg = svc.config();
    const key = svc.key();
    const place = svc.testPlace();
    return {
      ready: true,
      driver: svc.driver().name,
      encrypted: key.state === 'ok',
      keyInvalid: key.state === 'invalid',
      testPlace: place ? place.kind : null,
      running: busy,
      schedule: cfg.schedule,
      testAfter: cfg.testAfter,
      keep: cfg.keep,
      folders: [...FOLDERS],
      restoreCommand: RESTORE_COMMAND,
      total: rows.length,
      items: rows.slice(offset, offset + limit).map((r) => svc.itemView(r, user)),
    };
  };

  svc.health = () => {
    if (!svc.on()) return { status: 'unknown', value: null, detail: ['backup_unavailable'] };
    const cfg = svc.config();
    const rows = svc.records.list();
    const lastOk = rows.find((r) => r.ok && r.finishedAt);
    const lastTest = rows.filter((r) => r.test && r.test.at).sort((a, b) => (a.test.at < b.test.at ? 1 : -1))[0];
    const key = svc.key();
    const ageHours = lastOk ? Math.max(0, Math.round(((svc.clock() - Date.parse(lastOk.finishedAt)) / 36e5) * 10) / 10) : null;
    const detail = [];
    let rank = 1;
    const raise = (code, level) => {
      detail.push(code);
      rank = Math.max(rank, level);
    };
    if (ageHours === null) raise('backup_none', cfg.schedule.enabled ? 3 : 2);
    else if (ageHours > 7 * 24) raise('backup_old', cfg.schedule.enabled ? 3 : 2);
    else if (cfg.schedule.enabled && ageHours > 2 * 24) raise('backup_old', 2);
    if (lastTest && !lastTest.test.ok) raise('backup_test_failed', 2);
    if (lastTest && lastTest.test.sealed && lastTest.test.sealed.files.failed) raise('backup_files_unreadable', 2);
    if (key.state === 'invalid') raise('backup_key_invalid', 3);
    else if (key.state === 'none') raise('backup_not_encrypted', 2);
    if (rows[0] && !rows[0].ok) raise('backup_last_failed', 2);
    return {
      status: rank === 3 ? 'fail' : rank === 2 ? 'warn' : 'ok',
      value: { lastOkAt: lastOk ? lastOk.finishedAt : null, ageHours, scheduleOn: cfg.schedule.enabled, lastTestOk: lastTest ? lastTest.test.ok : null, encrypted: key.state === 'ok', count: rows.filter((r) => r.ok && !r.removedAt).length },
      detail,
    };
  };

  require('./notices')(svc);
  return svc;
}

const byDb = new WeakMap();
const byCtx = new WeakMap();

function optionsOf(ctx) {
  const sm = require('../site-mode');
  const config = ctx.config || {};
  const mode = ctx.siteMode === 'demo' ? 'demo' : 'real';
  let dir = '';
  let database = config.database || null;
  try {
    dir = sm.paths(mode, config).backups;
    if (config.database) database = sm.dbConfig(mode, config.database);
  } catch {
    dir = '';
  }
  return { dir, database, privateDir: (ctx.settings && ctx.settings.privateDir) || '', uploadsDir: (ctx.uploads && ctx.uploads.dir) || '' };
}

function forCtx(ctx) {
  if (!byCtx.has(ctx)) {
    const svc = createBackups({
      db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, ctx, siteMode: ctx.siteMode, ...optionsOf(ctx), ...(ctx.backupsOptions || {}),
    });
    byCtx.set(ctx, svc);
    if (ctx.db && typeof ctx.db === 'object') byDb.set(ctx.db, svc);
  }
  return byCtx.get(ctx);
}

const forDb = (db) => (db && typeof db === 'object' ? byDb.get(db) || null : null);

module.exports = {
  createBackups, forCtx, forDb, readSettings, takeLockFile, sha256Of, stampOf, appVersion, DEFAULTS, FEATURE, RIGHT, LOCK, FOLDERS, RESTORE_COMMAND, DRIVERS, LEFTOVER, STALE_MS,
};
