'use strict';

const vault = require('../vault');
const AR = require('../academics/rules');
const { createAcademics } = require('../academics');
const { createBase } = require('../exams/common');
const { DEFAULTS, readSettings } = require('./settings');
const R = require('./rules');
const { createRights } = require('./rights');

const DB_METHODS = ['listAdvisees', 'countAdvisees', 'listAdvisingStudents', 'countAdvisingStudents', 'advisingCounts', 'advisorLoads', 'studentsForRisk', 'saveAdvisorFlags',
  'getAdvisorAppointment', 'listAdvisorAppointments', 'countAdvisorAppointments', 'saveAdvisorAppointment', 'addAdvisorAppointments', 'bookAdvisorAppointment',
  'getAdvisorNote', 'listAdvisorNotes', 'countAdvisorNotes', 'saveAdvisorNote', 'lastAdvisorNotes', 'findUserById', 'listUsers'];
const ADVISING_TTL = 5 * 60e3;
const TIMES_DAYS = 30;
const supported = (db) => DB_METHODS.every((m) => typeof db[m] === 'function');

function createAdvisors({ db, settings, access, features = null, log = console }) {
  const svc = createBase({ db, settings, access, features, log, feature: 'advisors', tag: 'advisors' });
  const baseOn = svc.on;
  svc.db = db;
  svc.access = access;
  svc.settings = settings;
  svc.features = features;
  svc.log = log;
  svc.featureOn = (key) => !features || typeof features.on !== 'function' || features.on(key);
  svc.on = () => supported(db) && baseOn();
  svc.clock = () => Date.now();
  svc.nowIso = () => new Date(svc.clock()).toISOString();
  svc.timezone = () => AR.settingsOf(settings).timezone;
  svc.today = () => R.dayOf(svc.clock(), svc.timezone());
  svc.dayOf = (iso) => R.dayOf(Date.parse(iso), svc.timezone());
  svc.academics = createAcademics({ db, settings, access });
  svc.rights = createRights({ access });
  svc.config = () => svc.settingsOf('advisors', DEFAULTS, readSettings);
  svc.readSettings = (given) => {
    try {
      return readSettings(given);
    } catch (err) {
      if (err.fields) throw svc.invalid(err.fields);
      throw err;
    }
  };
  svc.notesOn = () => vault.hasKey('records');
  svc.gradesCtx = () => ({ db, settings, features, access, log });
  svc.gradesOn = () => svc.featureOn('grades') && require('../grades/summary').gradesOn(svc.gradesCtx());
  svc.attendance = () => {
    if (!svc.featureOn('attendance')) return null;
    const att = require('../attendance');
    if (!att.supported(db)) return null;
    const x = att.forCtx({ db, settings, access, features });
    return x && typeof x.levelsFor === 'function' && x.on() ? x : null;
  };
  svc.liveFlags = () => {
    const cfg = svc.config();
    return { lowGpax: cfg.lowGpax > 0 && svc.gradesOn(), absenceLevel: cfg.absenceLevel !== 'off' && svc.attendance() ? cfg.absenceLevel : 'off' };
  };
  svc.flagsLive = (live = svc.liveFlags()) => live.lowGpax || live.absenceLevel !== 'off';
  svc.flagsOf = (flag, live = svc.liveFlags()) => {
    const out = {};
    if (!flag) return out;
    if (flag.lowGpax && live.lowGpax) out.lowGpax = true;
    if (flag.absence && R.reaches(flag.absence, live.absenceLevel)) out.absence = flag.absence;
    return out;
  };
  svc.flagShown = (flag) => Object.keys(svc.flagsOf(flag)).length > 0;
  svc.unitName = (id) => {
    const u = id ? access.tree().byId.get(id) : null;
    return u ? { id: u.id, name: u.name || {} } : null;
  };
  svc.userOf = async (id) => (typeof id === 'string' && R.USER_ID.test(id) ? db.findUserById(id) : null);
  svc.adviseeOr404 = async (user, userId) => {
    const student = await svc.userOf(userId);
    if (!student || !svc.rights.advises(user, student)) throw svc.fail(404, 'not_found');
    return student;
  };
  svc.requireStudent = (user) => {
    if (!svc.rights.active(user) || !svc.rights.isStudent(user)) throw svc.fail(404, 'not_found');
  };
  svc.requireAdvisor = (user) => {
    if (!svc.rights.mayAdvise(user)) throw svc.fail(403, 'forbidden');
  };
  svc.versionOf = (body) => (body && Number.isInteger(body.version) && body.version > 0 ? body.version : null);
  svc.isConflict = (err, field) => Boolean(err) && err.code === 'SCX_CONFLICT' && (!field || err.field === field);

  const cached = (read) => {
    const memo = new Map();
    return async (user) => {
      if (!svc.rights.mayAdvise(user)) return false;
      const known = memo.get(user.id);
      if (known && svc.clock() - known.at < ADVISING_TTL) return known.value;
      const value = await read(user);
      memo.set(user.id, { at: svc.clock(), value });
      if (memo.size > 5000) memo.delete(memo.keys().next().value);
      return value;
    };
  };
  svc.advisingNow = cached(async (user) => (await db.listAdvisees({ advisorId: user.id, limit: 1 })).length > 0);
  svc.timesNow = cached(async (user) => (await db.listAdvisorAppointments({ advisorId: user.id, status: ['open', 'booked'], from: new Date(svc.clock() - TIMES_DAYS * R.DAY).toISOString(), limit: 1 })).length > 0);

  require('./notes')(svc);
  require('./appointments')(svc);
  require('./office')(svc);
  require('./risk')(svc);
  require('./notices')(svc);

  svc.session = async (user) => {
    let own = false;
    if (svc.rights.active(user) && svc.rights.isStudent(user) && user.advisorId) {
      const advisor = await db.findUserById(user.advisorId);
      own = Boolean(advisor) && advisor.active !== false;
    }
    const advising = await svc.advisingNow(user);
    return { own, advising, times: advising || await svc.timesNow(user), notes: svc.notesOn(), office: svc.rights.managesAny(user), root: svc.rights.managesRoot(user) };
  };

  return svc;
}

const made = new WeakMap();
function forCtx(ctx) {
  if (!made.has(ctx.db)) made.set(ctx.db, createAdvisors({ db: ctx.db, settings: ctx.settings, access: ctx.access, features: ctx.features, log: ctx.log || console }));
  return made.get(ctx.db);
}

module.exports = { createAdvisors, forCtx, supported, DB_METHODS };
