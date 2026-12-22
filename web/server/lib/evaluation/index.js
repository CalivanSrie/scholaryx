'use strict';

const AR = require('../academics/rules');
const { createAcademics } = require('../academics');
const { createBase } = require('../exams/common');
const { createLive } = require('../exams/live');
const { DEFAULTS, readSettings } = require('./settings');
const F = require('./forms');
const R = require('./rules');
const { createRights } = require('./rights');
require('./lock');

const TYPE = 'evaluation.round';
const DB_METHODS = ['getEvaluationForm', 'listEvaluationForms', 'saveEvaluationForm', 'getEvaluationRound', 'listEvaluationRounds', 'countEvaluationRounds', 'saveEvaluationRound',
  'publishEvaluationRound', 'cancelEvaluationRound', 'closeEvaluationRound', 'evaluationTargets', 'evaluationPending', 'recordEvaluation', 'listEvaluationTallies', 'countEvaluationTallies',
  'getEvaluationTally', 'evaluationProgress', 'evaluationTotals', 'getSection', 'listSections', 'listSectionEnrollments', 'listTerms'];
const supported = (db) => DB_METHODS.every((m) => typeof db[m] === 'function');

function createEvaluation({ db, settings, access, features = null, engine = () => null, log = console }) {
  const svc = createBase({ db, settings, access, features, engine, log, feature: 'evaluation', tag: 'evaluation' });
  const baseOn = svc.on;
  const locks = new Map();
  svc.db = db;
  svc.access = access;
  svc.log = log;
  svc.live = createLive({ db, access });
  svc.featureOn = (key) => !features || typeof features.on !== 'function' || features.on(key);
  svc.on = () => supported(db) && baseOn();
  svc.clock = () => Date.now();
  svc.nowIso = () => new Date(svc.clock()).toISOString();
  svc.timezone = () => AR.settingsOf(settings).timezone;
  svc.today = () => R.dayOf(svc.clock(), svc.timezone());
  svc.academics = createAcademics({ db, settings, access });
  svc.rights = createRights({ db, access });
  svc.config = () => svc.settingsOf('evaluation', DEFAULTS, readSettings);
  svc.readSettings = (given) => {
    try {
      return readSettings(given);
    } catch (err) {
      if (err.fields) throw svc.invalid(err.fields);
      throw err;
    }
  };
  svc.seed = () => F.seedForms({ db, settings, log });
  svc.serial = async (key, fn) => {
    const before = locks.get(key) || Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    const chain = before.then(() => mine);
    locks.set(key, chain);
    await before;
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(key) === chain) locks.delete(key);
    }
  };
  svc.roundOf = async (id) => (typeof id === 'string' && R.ROUND_ID.test(id) ? db.getEvaluationRound(id) : null);
  svc.sectionOf = async (id) => {
    const sid = svc.idOf(id);
    return sid ? db.getSection(sid) : null;
  };
  svc.courseName = async (code) => {
    const c = typeof db.getCourse === 'function' ? await db.getCourse(code) : null;
    return c && c.name ? c.name : { en: '', th: '' };
  };
  svc.gradesOn = () => svc.featureOn('grades') && typeof db.getGradeSheet === 'function';
  svc.sheetPublished = async (sectionId) => {
    if (!svc.gradesOn()) return true;
    const sheet = await db.getGradeSheet(sectionId);
    return Boolean(sheet) && sheet.status === 'published';
  };
  svc.sheetPublishedAt = async (sectionId) => {
    if (!svc.gradesOn()) return null;
    const sheet = await db.getGradeSheet(sectionId);
    return sheet && sheet.status === 'published' ? sheet.publishedAt || null : null;
  };
  svc.stateOf = (round, now = svc.clock()) => {
    if (now < Date.parse(round.opensAt)) return 'upcoming';
    if (now < Date.parse(round.closesAt)) return 'open';
    return 'closed';
  };
  svc.page = (query) => svc.pageOf(query);

  svc.listForms = async (user) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(svc.rights.viewsAny(user) ? 403 : 404, svc.rights.viewsAny(user) ? 'forbidden' : 'not_found');
    await svc.seed();
    return { items: await db.listEvaluationForms(), canEdit: svc.rights.managesRoot(user) };
  };
  svc.saveForm = async (user, key, body, { prove }) => {
    if (!svc.rights.managesRoot(user)) throw svc.fail(svc.rights.managesAny(user) ? 403 : 404, svc.rights.managesAny(user) ? 'forbidden' : 'not_found');
    const { password, code, ...given } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const version = given.version;
    if (!Number.isInteger(version) || version < 0) throw svc.invalid({ version: 'invalid' });
    const { fields, form } = F.readForm(given, typeof key === 'string' ? key : '');
    if (Object.keys(fields).length) throw svc.invalid(fields);
    await prove({ password, code });
    try {
      const saved = await db.saveEvaluationForm({ ...form, updatedBy: user.id }, { expectedVersion: version });
      svc.audit({ action: 'evaluation_form_changed', name: `${saved.key} v${saved.version}: ${saved.questions.length}` }, user);
      return { form: saved };
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'form_changed');
      throw err;
    }
  };

  require('./rounds')(svc);
  require('./answers')(svc);
  require('./results')(svc);
  require('./notices')(svc);

  svc.session = async (user) => {
    let own = false;
    let teaching = false;
    if (user && svc.rights.active(user)) {
      const now = svc.clock();
      own = (await db.evaluationTargets({ userId: user.id })).some((t) => !t.done || now < Date.parse(t.closesAt));
      const termId = await svc.academics.currentTermId();
      if ((await db.countEvaluationTallies({ teacherId: user.id })) > 0) teaching = true;
      else if (termId) {
        const mine = await db.listSections({ teacherId: user.id, termId, limit: 200 });
        if (mine.length && (await db.countEvaluationTallies({ sectionIds: mine.map((s) => s.id), closed: false })) > 0) {
          for (const s of mine) {
            if (await svc.rights.teachesNow(user, s)) {
              teaching = true;
              break;
            }
          }
        }
      }
    }
    return { own, teaching, office: svc.rights.managesAny(user) || svc.rights.viewsAny(user) };
  };

  return svc;
}

function forCtx(ctx) {
  return require('../approvals').attach(ctx).evaluation;
}

module.exports = { createEvaluation, forCtx, supported, DB_METHODS, TYPE };
