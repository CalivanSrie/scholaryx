'use strict';

const AR = require('../academics/rules');
const ER = require('../evaluation/rules');
const money = require('../money');
const vault = require('../vault');
const { createBase, sha } = require('../exams/common');
const { DEFAULTS, readSettings } = require('./settings');
const R = require('./rules');
const { createRights } = require('./rights');
const { createFileArea } = require('./files');

const DB_METHODS = ['getScholarshipCall', 'listScholarshipCalls', 'countScholarshipCalls', 'saveScholarshipCall', 'callsForStudent', 'countCallsForStudent', 'getScholarshipApplication',
  'listScholarshipApplications', 'countScholarshipApplications', 'saveScholarshipApplication', 'submitScholarshipApplication', 'saveScholarshipReview', 'createScholarshipAward',
  'getScholarshipAward', 'listScholarshipAwards', 'countScholarshipAwards', 'saveScholarshipAward', 'scholarshipCounts', 'listUsers', 'findUserById'];
const supported = (db) => DB_METHODS.every((m) => typeof db[m] === 'function');
const CACHE_MS = 5 * 60 * 1000;
const TYPE = 'scholarships.application';

function createScholarships({ db, settings, access, features = null, engine = () => null, uploads = null, log = console }) {
  const svc = createBase({ db, settings, access, features, engine, log, feature: 'scholarships', tag: 'scholarships' });
  const baseOn = svc.on;
  svc.db = db;
  svc.access = access;
  svc.settings = settings;
  svc.features = features;
  svc.log = log;
  svc.TYPE = TYPE;
  svc.on = () => supported(db) && baseOn();
  svc.featureOn = (key) => !features || typeof features.on !== 'function' || features.on(key);
  svc.clock = () => Date.now();
  svc.nowIso = () => new Date(svc.clock()).toISOString();
  svc.timezone = () => AR.settingsOf(settings).timezone;
  svc.today = () => ER.dayOf(svc.clock(), svc.timezone());
  svc.midnight = (date) => ER.midnightIn(date, svc.timezone());
  svc.rights = createRights({ access });
  svc.text = R.text;
  svc.longText = R.longText;
  svc.uploads = uploads;
  svc.files = uploads && uploads.dir ? createFileArea(uploads.dir) : null;
  svc.hasKey = () => vault.hasKey('records');
  svc.config = () => svc.settingsOf('scholarships', DEFAULTS, readSettings);
  svc.readSettings = (given) => {
    try {
      return readSettings(given);
    } catch (err) {
      if (err.fields) throw svc.invalid(err.fields);
      throw err;
    }
  };
  svc.statementOn = () => svc.config().statement && svc.hasKey();
  svc.gradesCtx = () => ({ db, settings, features, access, log });
  svc.gradesOn = () => svc.featureOn('grades') && require('../grades/summary').gradesOn(svc.gradesCtx());
  svc.creditCtx = () => ({ db, settings, access, features, log });
  svc.currency = () => {
    const fees = (settings && typeof settings.get === 'function' ? settings.get() || {} : {}).fees;
    return svc.featureOn('fees') && fees && money.isCurrency(fees.currency) ? fees.currency : 'THB';
  };
  svc.versionOf = (body) => {
    const v = body && typeof body === 'object' ? body.version : undefined;
    if (!Number.isInteger(v) || v < 1) throw svc.invalid({ version: 'invalid' });
    return v;
  };
  svc.bodyOf = (body, allowed) => {
    const given = R.isPlain(body) ? body : {};
    const fields = {};
    for (const k of Object.keys(given)) if (!allowed.includes(k)) fields[k] = 'unknown_setting';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return given;
  };
  svc.idemOf = (body) => {
    const key = body && typeof body.idemKey === 'string' ? body.idemKey : '';
    if (!R.IDEM.test(key)) throw svc.invalid({ idemKey: 'invalid' });
    const rest = { ...body };
    delete rest.password;
    return { key, hash: sha(rest) };
  };
  svc.callOf = async (id) => (typeof id === 'string' && R.CALL_ID.test(id) ? db.getScholarshipCall(id) : null);
  svc.appOf = async (id) => (typeof id === 'string' && R.APPLICATION_ID.test(id) ? db.getScholarshipApplication(id) : null);
  svc.awardOf = async (id) => (typeof id === 'string' && R.AWARD_ID.test(id) ? db.getScholarshipAward(id) : null);
  svc.callsOf = async (ids) => {
    const list = [...new Set(ids.filter(Boolean))];
    const out = new Map();
    for (let i = 0; i < list.length; i += 500) for (const c of await db.listScholarshipCalls({ ids: list.slice(i, i + 500), limit: 500 })) out.set(c.id, c);
    return out;
  };
  svc.unitName = (unitId) => {
    const u = access.tree().byId.get(unitId);
    return u ? u.name : null;
  };
  svc.admitYearOf = async (student) => {
    if (!student || typeof db.getStudentRecord !== 'function') return null;
    const rec = await db.getStudentRecord(student.id).catch(() => null);
    const y = rec && rec.open ? Number(rec.open['admission.year']) : NaN;
    return Number.isInteger(y) ? y : null;
  };
  svc.advisorOf = async (student) => {
    if (!student || !student.advisorId || student.advisorId !== student.advisorRecords) return null;
    const advisor = await db.findUserById(student.advisorId);
    return advisor && advisor.id !== student.id && svc.rights.active(advisor) ? advisor : null;
  };
  svc.gpaxOf = async (student) => {
    if (!svc.gradesOn()) return null;
    const r = await require('../grades/summary').resultsFor(svc.gradesCtx(), student, student);
    return r && typeof r.gpax === 'number' ? r.gpax : null;
  };
  svc.unsealed = (sealed, key) => {
    if (!sealed) return '';
    try {
      const v = require('../records/store').unseal(sealed);
      return typeof v[key] === 'string' ? v[key] : '';
    } catch {
      return '';
    }
  };
  svc.seal = (value) => require('../records/store').seal(value);
  svc.conflictCode = (err, map) => {
    if (svc.conflict(err)) return svc.fail(409, map[err.field] || map.version || 'conflict');
    return err;
  };
  svc.announced = (call) => Boolean(call) && call.status === 'announced';

  require('./apply')(svc);
  require('./review')(svc);
  require('./awards')(svc);
  require('./notices')(svc);

  const applyCache = new Map();
  svc.mayApplyAny = async (user) => {
    if (!svc.rights.active(user) || !svc.rights.isStudent(user)) return false;
    const hit = applyCache.get(user.id);
    if (hit && hit.until > Date.now()) return hit.value;
    const value = (await db.countCallsForStudent(await svc.studentFilter(user))) > 0;
    if (applyCache.size > 5000) applyCache.clear();
    applyCache.set(user.id, { value, until: Date.now() + CACHE_MS });
    return value;
  };
  svc.forgetCalls = () => applyCache.clear();

  svc.session = async (user) => {
    const active = svc.rights.active(user);
    const reviewing = active && svc.rights.reviewsAny(user) ? (await db.countScholarshipCalls({ committeeId: user.id, status: ['open', 'closed'] })) > 0 : false;
    return {
      apply: await svc.mayApplyAny(user),
      own: active && svc.rights.isStudent(user) ? (await db.countScholarshipApplications({ studentId: user.id })) > 0 : false,
      office: svc.rights.managesAny(user),
      reviewing,
      award: svc.rights.awardsAny(user),
      statement: svc.statementOn(),
      root: svc.rights.managesRoot(user),
    };
  };

  return svc;
}

function forCtx(ctx) {
  return require('../approvals').attach(ctx).scholarships;
}

module.exports = { createScholarships, forCtx, supported, DB_METHODS, TYPE };
