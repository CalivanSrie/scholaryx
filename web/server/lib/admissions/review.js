'use strict';

const crypto = require('node:crypto');
const admissions = require('./index');
const { createBase } = require('../exams/common');
const { createApprover } = require('../graduation/approver');
const { IDS, FILE_ID } = require('../../db/admissions/rows');

const APPROVE = 'approve';
const FEATURE = 'admissions';
const TYPES = Object.freeze({ application: 'admissions.application', results: 'admissions.results' });
const METHODS = ['saveScore', 'getScore', 'listScores', 'scoreCounts', 'scoreTotals', 'getRanking', 'saveRanking', 'writeResults', 'getResult', 'listResults',
  'countResults', 'publishResults', 'confirmSeat', 'declineSeat', 'offerSeats', 'lapseSeats'];
const STAFF_STATUSES = ['sent', 'withdrawn', 'reviewing', 'passed', 'waitlist', 'failed', 'confirmed', 'declined', 'enrolled'];
const RANKED = ['sent', 'reviewing'];
const SCORING_ROUNDS = ['open', 'closed', 'reviewing'];
const NOTE_MAX = 2000;
const IMPORT = 'import';
const SETTINGS = Object.freeze({ maxChoices: 1, codeMinutes: 10, confirmDays: 7, retentionDays: 365, publicListing: true });

require('../access-log').defineKind({ what: 'admissions.application', feature: FEATURE, name: { en: 'Admission application', th: 'ใบสมัครเข้าศึกษา' } });

const caseIdOf = (applicationId) => `wf_aa${String(applicationId).slice(3).replace(/-/g, '')}`;

function createReview(ctx, { log = console } = {}) {
  const { db, settings, access, features } = ctx;
  const svc = createBase({ db, settings, access, features, engine: () => ctx.workflow || null, log, feature: FEATURE, tag: 'admissions' });
  const adm = admissions.forCtx(ctx);
  const approver = createApprover({ db, access });
  Object.assign(svc, { ctx, db, adm, approver, log, TYPES, IMPORT, RANKED });
  svc.adb = () => adm.db();
  svc.on = () => {
    const adb = adm.db();
    return adm.on() && Boolean(adb) && METHODS.every((m) => typeof adb[m] === 'function');
  };
  svc.clock = () => Date.now();
  svc.now = () => new Date(svc.clock()).toISOString();
  svc.config = () => {
    const saved = settings && typeof settings.get === 'function' ? (settings.get() || {}).admissions : null;
    const days = saved && Number.isInteger(saved.confirmDays) && saved.confirmDays >= 1 && saved.confirmDays <= 30 ? saved.confirmDays : SETTINGS.confirmDays;
    return { ...SETTINGS, confirmDays: days };
  };

  const locks = new Map();
  svc.serial = async (key, fn) => {
    const before = locks.get(key) || Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    const chain = before.then(() => mine);
    locks.set(key, chain);
    await before.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(key) === chain) locks.delete(key);
    }
  };

  svc.unitOf = (round) => {
    const tree = access.tree();
    return round && round.unitId && tree.byId.has(round.unitId) ? round.unitId : tree.rootId;
  };
  svc.can = (user, right, round) => approver.can(user, right, { unitId: svc.unitOf(round) });
  svc.manages = (user, round) => svc.can(user, 'admissions.manage', round);
  svc.views = (user, round) => svc.can(user, 'admissions.view', round);
  svc.decides = (user, round) => svc.can(user, 'admissions.decide', round);
  svc.member = (user, round) => Boolean(user && round) && (round.committeeIds || []).includes(user.id) && svc.can(user, 'admissions.review', round);
  svc.sees = (user, round) => svc.manages(user, round) || svc.views(user, round) || svc.decides(user, round) || svc.member(user, round);
  svc.refuse = (user, round) => svc.fail(svc.sees(user, round) ? 403 : 404, svc.sees(user, round) ? 'forbidden' : 'not_found');

  svc.liveCommittee = async (round) => {
    const out = [];
    for (const id of new Set(round.committeeIds || [])) {
      const u = await db.findUserById(id);
      if (u && svc.member(u, round)) out.push(id);
    }
    return out.sort();
  };
  svc.hasImports = async (round) => (await svc.adb().scoreCounts({ roundId: round.id, reviewerIds: [IMPORT] })).scores > 0;
  svc.reviewersOf = async (round) => {
    const live = await svc.liveCommittee(round);
    return { live, all: (await svc.hasImports(round)) ? [...live, IMPORT] : live };
  };

  svc.roundOf = async (id) => (typeof id === 'string' && IDS.round.test(id) ? svc.adb().getRound(id) : null);
  svc.appOf = async (id) => (typeof id === 'string' && IDS.application.test(id) ? svc.adb().getApplication(id) : null);
  svc.roundFor = async (user, id, test) => {
    const round = await svc.roundOf(id);
    if (!round) throw svc.fail(404, 'not_found');
    if (!test(user, round)) throw svc.refuse(user, round);
    return round;
  };
  svc.appFor = async (user, id, test) => {
    const app = await svc.appOf(id);
    const round = app && app.status !== 'draft' ? await svc.adb().getRound(app.roundId) : null;
    if (!round) throw svc.fail(404, 'not_found');
    if (!test(user, round)) throw svc.refuse(user, round);
    return { app, round };
  };
  svc.bodyOf = (body, keys) => {
    const given = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
    if (!given) throw svc.invalid({ body: 'invalid' });
    const fields = {};
    for (const k of Object.keys(given)) if (!keys.includes(k)) fields[k] = 'unknown_field';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return given;
  };
  svc.note = (action, { roundId = null, applicationId = null, by = null, detail = {} } = {}) => svc.adb().addAdmissionsAudit({ action, roundId, applicationId, by, detail })
    .catch((err) => log.warn(`[admissions] could not write the audit line: ${err.message}`));

  svc.details = (applicant) => {
    if (!applicant || !applicant.sealed) return null;
    try {
      const d = adm.openJson(applicant.sealed);
      return d && typeof d === 'object' && !Array.isArray(d) ? d : null;
    } catch {
      return null;
    }
  };
  svc.nameOf = (details) => {
    if (!details) return null;
    const n = details.name;
    const one = (v) => (typeof v === 'string' ? v.slice(0, 200) : '');
    if (n && typeof n === 'object') return { en: one(n.en), th: one(n.th) };
    if (typeof n === 'string') return { en: one(n), th: one(n) };
    if (details['name.en'] || details['name.th']) return { en: one(details['name.en']), th: one(details['name.th']) };
    return null;
  };

  svc.ensureCase = async (app, round = null) => {
    if (!app || app.caseId || !RANKED.includes(app.status)) return app ? app.caseId : null;
    const e = svc.flow();
    if (!e || typeof db.getCase !== 'function') return null;
    const r = round || await svc.adb().getRound(app.roundId);
    const creator = r && r.createdBy ? await db.findUserById(r.createdBy) : null;
    if (!creator || creator.active === false) return null;
    const id = caseIdOf(app.id);
    let c = await db.getCase(id);
    if (!c) {
      try {
        c = await e.start({
          id, type: TYPES.application, subjectUserId: creator.id, createdBy: creator.id, unitId: svc.unitOf(r), silent: true,
          title: { en: `Admission application ${app.number || ''}`.trim(), th: `ใบสมัคร ${app.number || ''}`.trim() },
          payload: { applicationId: app.id, roundId: r.id, number: app.number || '' }, context: { committee: [...(r.committeeIds || [])] },
        });
      } catch (err) {
        if (!svc.conflict(err)) throw err;
        c = await db.getCase(id);
      }
    }
    if (!c) return null;
    let cur = app;
    for (let i = 0; i < 4 && cur && cur.caseId !== c.id; i += 1) {
      try {
        cur = await svc.adb().saveApplication({ id: cur.id, caseId: c.id }, { expectedVersion: cur.version });
      } catch (err) {
        if (!svc.conflict(err)) throw err;
        cur = await svc.adb().getApplication(app.id);
      }
    }
    return c.id;
  };

  svc.closeCase = async (app) => {
    const e = svc.flow();
    const c = e && app && app.caseId ? await db.getCase(app.caseId) : null;
    if (!c || !['pending', 'returned'].includes(c.status)) return false;
    try {
      await e.cancel(c.id, c.createdBy, { authorised: true });
      return true;
    } catch (err) {
      log.warn(`[admissions] could not close the review case: ${err.code || err.message}`);
      return false;
    }
  };

  svc.markReviewed = async (app, round, user) => {
    const e = svc.flow();
    if (!e || typeof db.getCase !== 'function') return;
    const caseId = app.caseId || await svc.ensureCase(app, round);
    let c = caseId ? await db.getCase(caseId) : null;
    if (!c || c.status !== 'pending') return;
    try {
      const ids = [...(round.committeeIds || [])].sort();
      const had = [...((c.context || {}).committee || [])].sort();
      if (ids.join() !== had.join()) c = (await e.refresh(c.id, { context: { committee: ids }, finish: ['committee'] })) || c;
      if (!c || c.status !== 'pending') return;
      const step = (c.steps || []).find((s) => s.stepId === 'committee' && s.status === 'active');
      if (!step || !step.assignees.includes(user.id) || step.decisions.some((d) => d.by === user.id)) return;
      await e.decide(c.id, user, { action: APPROVE, version: c.version });
    } catch (err) {
      log.warn(`[admissions] the review case was not updated: ${err.code || err.message}`);
    }
  };

  svc.session = (user) => {
    const any = (right) => svc.approver.usable(user) && access.can(user, right);
    return { office: any('admissions.manage'), view: any('admissions.view'), committee: any('admissions.review'), decide: any('admissions.decide') };
  };

  require('./review-staff')(svc);
  require('./results')(svc);
  require('./confirm')(svc);
  return svc;
}

const made = new WeakMap();
function forCtx(ctx) {
  if (!made.has(ctx.db)) made.set(ctx.db, createReview(ctx));
  return made.get(ctx.db);
}
const byDb = (db) => (db ? made.get(db) || null : null);

async function openApplicationCase(ctx, applicationId) {
  const svc = forCtx(ctx);
  if (!svc.on()) return null;
  return svc.ensureCase(await svc.appOf(applicationId));
}

async function closeApplicationCase(ctx, applicationId) {
  const svc = forCtx(ctx);
  if (!svc.on()) return false;
  return svc.closeCase(await svc.appOf(applicationId));
}

module.exports = { createReview, forCtx, byDb, openApplicationCase, closeApplicationCase, caseIdOf, TYPES, METHODS, FEATURE, STAFF_STATUSES, RANKED, NOTE_MAX, IMPORT, FILE_ID };
