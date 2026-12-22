'use strict';

const AR = require('../academics/rules');
const BR = require('../bookings/rules');
const { createBase, sha } = require('../exams/common');
const { DEFAULTS, readSettings } = require('./settings');
const { createRights } = require('./rights');

const TYPE = 'internships.application';
const DB_METHODS = ['getInternCompany', 'listInternCompanies', 'countInternCompanies', 'saveInternCompany', 'getInternPlacement', 'listInternPlacements', 'countInternPlacements',
  'saveInternPlacement', 'placementsFor', 'countPlacementsFor', 'getInternship', 'getInternshipByLink', 'listInternships', 'countInternships', 'saveInternship', 'approveInternship',
  'submitMentorEvaluation', 'getInternLog', 'listInternLogs', 'countInternLogs', 'saveInternLog', 'logCounts', 'internshipCounts', 'listTerms', 'listUsers', 'findUserById'];
const supported = (db) => DB_METHODS.every((m) => typeof db[m] === 'function');
const CACHE_MS = 5 * 60 * 1000;
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

function createInternships({ db, settings, access, features = null, engine = () => null, log = console }) {
  const svc = createBase({ db, settings, access, features, engine, log, feature: 'internships', tag: 'internships' });
  const baseOn = svc.on;
  svc.TYPE = TYPE;
  svc.db = db;
  svc.access = access;
  svc.log = log;
  svc.settings = settings;
  svc.featureOn = (key) => !features || typeof features.on !== 'function' || features.on(key);
  svc.on = () => supported(db) && baseOn();
  svc.clock = () => Date.now();
  svc.nowIso = () => new Date(svc.clock()).toISOString();
  svc.timezone = () => AR.settingsOf(settings).timezone;
  svc.today = () => BR.dayOf(svc.clock(), svc.timezone());
  svc.rights = createRights({ access });
  svc.sha = sha;
  const baseText = svc.text;
  const baseLong = svc.longText;
  svc.text = (v, max) => baseText(typeof v === 'string' ? v.replace(UNSAFE, ' ') : v, max);
  svc.longText = (v, max) => baseLong(typeof v === 'string' ? v.replace(UNSAFE, (ch) => (ch === '\n' || ch === '\r' ? ch : '')) : v, max);
  svc.config = () => svc.settingsOf('internships', DEFAULTS, readSettings);
  svc.readSettings = (given) => {
    try {
      return readSettings(given);
    } catch (err) {
      if (err.fields) throw svc.invalid(err.fields);
      throw err;
    }
  };
  svc.seed = () => {
    const over = typeof settings.getOverrides === 'function' ? settings.getOverrides() || {} : null;
    if (!over || over.internshipsSetup) return false;
    const next = { ...over, internshipsSetup: { at: svc.nowIso() } };
    if (!over.internships) next.internships = svc.config();
    settings.saveOverrides(next);
    return true;
  };
  svc.versionOf = (body) => (body && Number.isInteger(body.version) ? body.version : -1);
  svc.bodyOf = (body) => (body && typeof body === 'object' && !Array.isArray(body) ? body : {});
  svc.idemOf = (body) => {
    const key = body && typeof body.idemKey === 'string' ? body.idemKey : '';
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(key)) throw svc.invalid({ idemKey: 'invalid' });
    const { password, code, idemKey, ...rest } = body;
    return { key, hash: sha(rest) };
  };
  svc.idemHit = (row, hash, ownerId, ownerOf) => {
    if (!row) return null;
    if (ownerOf(row) !== ownerId || row.idemHash !== hash) throw svc.fail(409, 'idempotency_mismatch');
    return row;
  };
  svc.unitName = (unitId) => {
    const u = access.tree().byId.get(unitId);
    return u ? { en: (u.name && u.name.en) || '', th: (u.name && u.name.th) || '' } : null;
  };

  require('./companies')(svc);
  require('./placements')(svc);
  require('./apply')(svc);
  require('./logs')(svc);
  require('./evaluate')(svc);
  require('./office')(svc);
  require('./notices')(svc);

  const ownCache = new Map();
  const superviseCache = new Map();
  const cached = async (map, user, read) => {
    const hit = map.get(user.id);
    if (hit && hit.until > Date.now()) return hit.value;
    const value = await read();
    if (map.size > 5000) map.clear();
    map.set(user.id, { value, until: Date.now() + CACHE_MS });
    return value;
  };
  svc.forget = (userId) => {
    if (userId) {
      ownCache.delete(userId);
      superviseCache.delete(userId);
    } else {
      ownCache.clear();
      superviseCache.clear();
    }
  };
  svc.session = async (user) => {
    const own = svc.rights.student(user) ? await cached(ownCache, user, async () => (await db.countInternships({ studentId: user.id })) > 0
      || (await db.countPlacementsFor({ unitIds: svc.rights.homeUnits(user), today: svc.today() })) > 0) : false;
    const supervising = svc.rights.maySupervise(user) ? await cached(superviseCache, user, async () => (await db.countInternships({ supervisorId: user.id })) > 0) : false;
    return { student: svc.rights.student(user), own, supervising, office: svc.rights.managesAny(user), logs: svc.config().logs, root: svc.rights.managesRoot(user) };
  };

  return svc;
}

function forCtx(ctx) {
  return require('../approvals').attach(ctx).internships;
}

module.exports = { createInternships, forCtx, supported, DB_METHODS, TYPE };
