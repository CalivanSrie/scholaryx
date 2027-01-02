'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const { readIntSettings, isPlain } = require('../exams/common');
const K = require('./kinds');
const { createRights } = require('./rights');

const DB_METHODS = ['addDataAccess', 'listDataAccess', 'countDataAccess', 'listPersonalViews', 'countPersonalViews', 'dataAccessHeavy', 'findUserById', 'listUsers'];
const supported = (db) => Boolean(db) && DB_METHODS.every((m) => typeof db[m] === 'function');
const DEFAULTS = Object.freeze({ heavyMinSubjects: 50 });
const LIMITS = Object.freeze({ heavyMinSubjects: [10, 1000] });
const REPEAT_MS = 10 * 60 * 1000;
const MAX_SEEN = 50000;
const MAX_SUBJECTS = 500;
const WARN_MS = 60 * 1000;
const SETTINGS_WARN_MS = 60 * 60 * 1000;
const VIEWER_KINDS = new Set(['user', 'apikey', 'system']);
const REF = /^[A-Za-z0-9_|.:-]{0,80}$/;

function readSettings(given) {
  return readIntSettings(given, DEFAULTS, LIMITS, (fields) => {
    const err = new HttpError(400, 'invalid_fields');
    err.fields = fields;
    return err;
  });
}

function createAccessLog({ db, settings, access, features = null, log = console, now = () => Date.now() }) {
  const svc = { db, settings, access, log, kinds: K };
  svc.rights = createRights({ access });
  svc.featureOn = (key) => !features || typeof features.on !== 'function' || features.on(key);
  svc.on = () => supported(db) && svc.featureOn('accessLog');
  svc.clock = now;
  let toldAt = -Infinity;
  svc.config = () => {
    const saved = settings && typeof settings.get === 'function' ? (settings.get() || {}).accessLog : null;
    if (!isPlain(saved)) return { ...DEFAULTS };
    try {
      return readSettings(saved);
    } catch (err) {
      const t = svc.clock();
      if (t - toldAt >= SETTINGS_WARN_MS) {
        toldAt = t;
        log.warn(`[access-log] the saved settings cannot be used, so the built-in ones are in force: ${JSON.stringify(err.fields || {}).slice(0, 200)}`);
      }
      return { ...DEFAULTS };
    }
  };
  svc.readSettings = readSettings;
  svc.saveSettings = (value) => settings.saveOverrides({ ...settings.getOverrides(), accessLog: value });

  const seen = new Map();
  const inflight = new Map();
  const remember = (key, at) => {
    seen.delete(key);
    seen.set(key, at);
    while (seen.size > MAX_SEEN) seen.delete(seen.keys().next().value);
  };
  const recent = (key, at) => {
    const was = seen.get(key);
    return was !== undefined && at - was < REPEAT_MS;
  };
  svc.forgetRecent = () => seen.clear();

  let warnedAt = 0;
  const warn = (err) => {
    const t = svc.clock();
    if (t - warnedAt < WARN_MS) return;
    warnedAt = t;
    log.warn(`[access-log] could not write an access row: ${err && err.message}`);
  };

  async function unitsOf(ids) {
    const out = new Map();
    for (let i = 0; i < ids.length; i += 200) {
      for (const u of await db.listUsers({ ids: ids.slice(i, i + 200), limit: 200 })) out.set(u.id, u.orgUnitId || null);
    }
    return out;
  }

  svc.log = async ({ viewer = null, viewerKind = 'user', viewerRef = null, subjects = null, what, ref = '', answer = undefined, ctx = null } = {}) => {
    const kind = K.kindOf(what);
    if (!kind) throw new Error(`access log: unknown kind "${what}"`);
    if (!svc.on() || !svc.featureOn(kind.feature)) return 0;
    const vk = VIEWER_KINDS.has(viewerKind) ? viewerKind : 'user';
    const viewerId = vk === 'user' ? (viewer && viewer.id) || null : null;
    if (vk === 'user' && !viewerId) return 0;
    const vref = vk === 'user' ? null : String(viewerRef || '').slice(0, 80) || null;
    const refText = typeof ref === 'string' && REF.test(ref) ? ref : '';
    let given;
    try {
      given = Array.isArray(subjects) ? subjects : kind.subjects ? await kind.subjects({ db, answer, ref: refText, viewer, ctx }) : [];
    } catch (err) {
      warn(err);
      throw new HttpError(503, 'access_log_unavailable');
    }
    const list = new Map();
    for (const s of Array.isArray(given) ? given : []) {
      const id = typeof s === 'string' ? s : s && typeof s.id === 'string' ? s.id : '';
      if (!id || id.length > 80 || id === viewerId || list.has(id)) continue;
      list.set(id, s && typeof s === 'object' && 'unitId' in s ? s.unitId || null : undefined);
      if (list.size >= MAX_SUBJECTS) break;
    }
    if (!list.size) return 0;
    const at = svc.clock();
    const who = viewerId || `${vk}:${vref || ''}`;
    const keyOf = (id) => `${who}|${id}|${what}|${refText}`;
    const waits = new Set();
    const fresh = [];
    for (const id of list.keys()) {
      const key = keyOf(id);
      if (recent(key, at)) continue;
      if (inflight.has(key)) waits.add(inflight.get(key));
      else fresh.push(id);
    }
    if (fresh.length) {
      const write = (async () => {
        const missing = fresh.filter((id) => list.get(id) === undefined);
        const units = missing.length ? await unitsOf(missing) : new Map();
        const iso = new Date(at).toISOString();
        await db.addDataAccess(fresh.map((id) => ({
          id: `da_${crypto.randomUUID()}`, subjectId: id, viewerId, viewerKind: vk, viewerRef: vref, what, ref: refText,
          unitId: list.get(id) === undefined ? units.get(id) || null : list.get(id), at: iso,
        })));
      })();
      for (const id of fresh) inflight.set(keyOf(id), write);
      try {
        await write;
        for (const id of fresh) remember(keyOf(id), at);
      } catch (err) {
        warn(err);
        throw new HttpError(503, 'access_log_unavailable');
      } finally {
        for (const id of fresh) if (inflight.get(keyOf(id)) === write) inflight.delete(keyOf(id));
      }
    }
    if (waits.size) {
      try {
        await Promise.all(waits);
      } catch {
        throw new HttpError(503, 'access_log_unavailable');
      }
    }
    return fresh.length;
  };

  const systemNames = [];
  svc.useSystemNames = (fn) => {
    if (typeof fn === 'function') systemNames.push(fn);
  };
  svc.systemNamesOf = async (kind, refs) => {
    const out = new Map();
    for (const fn of systemNames) {
      try {
        const got = await fn(kind, refs);
        if (got instanceof Map) for (const [k, v] of got) if (typeof v === 'string' && !out.has(k)) out.set(k, v.slice(0, 120));
      } catch (err) {
        warn(err);
      }
    }
    return out;
  };

  require('./heavy')(svc);
  require('./views')(svc);

  svc.session = (user) => ({ own: svc.rights.active(user), audit: svc.rights.audits(user), root: svc.rights.auditsRoot(user) });

  return svc;
}

const made = new WeakMap();
function forCtx(ctx) {
  if (!made.has(ctx.db)) made.set(ctx.db, createAccessLog({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features }));
  return made.get(ctx.db);
}

async function log(ctx, opts) {
  return forCtx(ctx).log({ ...opts, ctx });
}

module.exports = { createAccessLog, forCtx, log, supported, readSettings, DB_METHODS, DEFAULTS, LIMITS, REPEAT_MS, defineKind: K.defineKind };
