'use strict';

const AR = require('../academics/rules');
const { createBase, sha } = require('../exams/common');
const R = require('./rules');
const S = require('./settings');
const { createRights } = require('./rights');
const { createFileArea, hasKey } = require('./files');

const DB_METHODS = ['getActivity', 'getActivityByRef', 'listActivities', 'countActivities', 'saveActivity', 'activitiesFor', 'countActivitiesFor', 'takenCounts', 'signUpActivity', 'cancelSignUp',
  'promoteWaitlist', 'cancelSignUps', 'getSignUp', 'listSignUps', 'countSignUps', 'signUpCounts', 'signUpsOf', 'countSignUpsOf', 'addCheckins', 'removeCheckin', 'checkinCounts', 'checkinsOf',
  'attendanceOf', 'listAttendees', 'countAttendees', 'saveActivityHours', 'getActivityHours', 'getActivityHoursByKey', 'listActivityHours', 'countActivityHours', 'hoursTotals', 'hoursMinutes',
  'revokeActivityHours', 'getActivityClaim', 'listActivityClaims', 'countActivityClaims', 'saveActivityClaim', 'claimFileUse', 'activityCounts', 'listTerms', 'listUsers', 'findUserById'];
const supported = (db) => DB_METHODS.every((m) => typeof db[m] === 'function');
const JOIN_CACHE_MS = 5 * 60 * 1000;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const CONTROL_LONG = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;

function createActivities({ db, settings, access, features = null, engine = () => null, uploads = null, docgen = () => null, log = console }) {
  const svc = createBase({ db, settings, access, features, engine, log, feature: 'activities', tag: 'activities' });
  const baseOn = svc.on;
  const baseText = svc.text;
  const baseLong = svc.longText;
  svc.db = db;
  svc.settings = settings;
  svc.access = access;
  svc.log = log;
  svc.on = () => supported(db) && baseOn();
  svc.clock = () => Date.now();
  svc.nowIso = () => new Date(svc.clock()).toISOString();
  svc.timezone = () => AR.settingsOf(settings).timezone;
  svc.today = () => R.dayOf(svc.clock(), svc.timezone());
  svc.featureOn = (key) => !features || typeof features.on !== 'function' || features.on(key) !== false;
  svc.rights = createRights({ access });
  svc.uploads = uploads;
  svc.files = uploads && uploads.dir ? createFileArea(uploads.dir) : null;
  svc.filesOn = () => Boolean(svc.files) && hasKey();
  svc.docgenEngine = () => docgen();
  svc.text = (v, max) => baseText(typeof v === 'string' ? v.replace(CONTROL, ' ') : v, max);
  svc.longText = (v, max) => baseLong(typeof v === 'string' ? v.replace(CONTROL_LONG, '') : v, max);
  svc.config = () => S.fallback((settings.get() || {}).activities);
  svc.saveConfig = (next) => settings.saveOverrides({ ...settings.getOverrides(), activities: next, activitiesSetup: { handled: true } });
  svc.readSettings = (given) => {
    try {
      return S.readSettings(given);
    } catch (err) {
      if (err.fields) throw svc.invalid(err.fields);
      throw err;
    }
  };
  svc.categoryList = () => svc.config().categories.map((c) => ({ key: c.key, name: c.name, active: c.active }));
  svc.categoryOf = (key) => svc.config().categories.find((c) => c.key === key) || null;
  svc.categoryName = (key, lang = 'en') => {
    const c = svc.categoryOf(key);
    return c ? (lang === 'th' ? c.name.th || c.name.en : c.name.en) : key;
  };
  svc.activityOf = async (id) => (typeof id === 'string' && R.ACTIVITY_ID.test(id) ? db.getActivity(id) : null);
  svc.versionOf = (body) => {
    const v = body && typeof body === 'object' ? body.version : undefined;
    if (!Number.isInteger(v) || v < 1) throw svc.invalid({ version: 'invalid' });
    return v;
  };
  svc.plain = (body, allowed) => {
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const fields = {};
    for (const k of Object.keys(given)) if (!allowed.includes(k)) fields[k] = 'unknown_field';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return given;
  };
  svc.idemOf = (body) => {
    const key = body && typeof body === 'object' ? body.idemKey : undefined;
    if (typeof key !== 'string' || !R.IDEM_KEY.test(key)) throw svc.invalid({ idemKey: 'invalid' });
    const { password, ...rest } = body;
    return { key, hash: sha(rest) };
  };
  svc.termForDate = async (date) => {
    const terms = (await db.listTerms()).filter((t) => t.startsOn <= date && date <= t.endsOn);
    const pick = terms.find((t) => t.kind === 'regular') || terms[0] || null;
    return pick ? pick.id : null;
  };
  svc.pubSession = (s) => ({ id: s.id, date: s.date, start: s.start, end: s.end, minutes: s.minutes, startsAt: R.instantOf(s.date, s.start, svc.timezone()) });
  svc.pubActivity = (a, { staff = false, taken = null } = {}) => ({
    id: a.id, ref: a.ref, name: a.name, description: a.description, category: a.category, unitId: a.unitId, sessions: a.sessions.map(svc.pubSession), campusId: a.campusId, place: a.place, link: a.link,
    capacity: a.capacity, waitlist: a.waitlist, signUp: a.signUp, signUpFrom: a.signUpFrom, signUpTo: a.signUpTo, audience: a.audience, status: a.status, firstStartsAt: a.firstStartsAt,
    lastEndsAt: a.lastEndsAt, version: a.version, ...(taken === null ? {} : { taken }),
    ...(staff ? { unitIds: a.unitIds, staffIds: a.staffIds, confirmedAt: a.confirmedAt, createdAt: a.createdAt, updatedAt: a.updatedAt } : {}),
  });
  svc.pubSignUp = (s) => (s ? { status: s.status, position: s.position, rank: s.rank === undefined ? null : s.rank, signedAt: s.signedAt, version: s.version } : null);
  svc.activityList = async (ids) => {
    const list = [...new Set(ids)];
    const out = new Map();
    for (let i = 0; i < list.length; i += 500) for (const a of await db.listActivities({ ids: list.slice(i, i + 500), limit: 500 })) out.set(a.id, a);
    return out;
  };

  require('./manage')(svc);
  require('./checkin')(svc);
  require('./attendance')(svc);
  require('./claims')(svc);
  require('./transcript')(svc);
  require('./notices')(svc);

  const joinCache = new Map();
  svc.canJoin = async (user) => {
    if (!svc.rights.active(user)) return false;
    const hit = joinCache.get(user.id);
    if (hit && hit.until > svc.clock()) return hit.value;
    const from = svc.nowIso();
    const value = (await db.countActivitiesFor({ unitIds: svc.rights.homeUnits(user), student: svc.rights.isStudent(user), from })) > 0
      || (await db.countSignUpsOf({ userId: user.id, status: ['signed_up', 'waitlisted'], from })) > 0;
    if (joinCache.size > 5000) joinCache.clear();
    joinCache.set(user.id, { value, until: svc.clock() + JOIN_CACHE_MS });
    return value;
  };
  svc.forgetJoin = () => joinCache.clear();

  svc.session = async (user) => {
    const student = svc.rights.active(user) && svc.rights.isStudent(user);
    return {
      join: await svc.canJoin(user),
      hours: student,
      claims: student && svc.config().claims && svc.filesOn(),
      checkin: svc.rights.checksInAny(user),
      office: svc.rights.managesAny(user),
      root: svc.rights.managesRoot(user),
    };
  };

  return svc;
}

function forCtx(ctx) {
  return require('../approvals').attach(ctx).activities;
}

module.exports = { createActivities, forCtx, supported, DB_METHODS, TYPE: require('./claims').TYPE };
