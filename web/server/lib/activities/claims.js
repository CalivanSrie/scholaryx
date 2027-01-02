'use strict';

const crypto = require('node:crypto');
const R = require('./rules');
const { createLive } = require('../exams/live');
const { startWithRecord, recordAtStart } = require('../workflow/start-with');
const { holdOwnFiles } = require('../keyed-lock');
const { turnFor } = require('../upload-quota');

const TYPE = 'activities.claim';
const CLAIM_FIELDS = ['category', 'title', 'organiser', 'on', 'minutes', 'fileIds', 'idemKey'];
const int = (v) => (typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,6}$/.test(v.trim()) ? Number(v) : NaN);

module.exports = function claims(svc) {
  const { db, access } = svc;
  const live = createLive({ db, access });

  const student = (user) => svc.rights.active(user) && svc.rights.isStudent(user);
  const offered = (user) => student(user) && svc.config().claims && svc.filesOn();
  const unitOf = (user) => {
    const tree = access.tree();
    return user.orgUnitId && tree.byId.has(user.orgUnitId) ? user.orgUnitId : tree.rootId;
  };
  svc.pubClaim = (c) => ({
    id: c.id, category: c.category, title: c.title, organiser: c.organiser, on: c.on, minutes: c.minutes, time: R.hoursText(c.minutes), fileIds: c.fileIds, status: c.status, caseId: c.caseId,
    version: c.version, createdAt: c.createdAt, decidedAt: c.decidedAt,
  });
  svc.claimOf = async (id) => (typeof id === 'string' && R.CLAIM_ID.test(id) ? db.getActivityClaim(id) : null);

  svc.saveClaimFile = async (user, buffer) => {
    if (!offered(user)) throw svc.fail(404, 'not_found');
    try {
      const ref = await svc.files.save(user.id, buffer, { isUsed: (fileId) => db.claimFileUse({ fileId }), turn: turnFor(svc.uploads, user, buffer) });
      return { file: { id: ref.id, name: `evidence.${ref.ext}`, size: ref.size, type: ref.ext } };
    } catch (err) {
      if (err.code === 'records_key_missing') throw svc.fail(404, 'not_found');
      if (err.code === 'too_many_files') throw svc.fail(409, 'too_many_files');
      throw err;
    }
  };

  const cancelCase = async (caseId, byId) => {
    const e = svc.flow();
    if (!e || !caseId || typeof db.getCase !== 'function') return;
    try {
      const c = await db.getCase(caseId);
      if (c && c.status === 'pending') await e.cancel(caseId, byId, { authorised: true });
    } catch (err) {
      svc.log.warn(`[activities] could not cancel the approval case ${caseId}: ${err.message}`);
    }
  };

  async function readClaim(given, user) {
    const fields = {};
    const category = typeof given.category === 'string' ? given.category : '';
    const cat = svc.categoryOf(category);
    if (!cat || !cat.active) fields.category = 'invalid';
    const title = svc.text(given.title, R.LIMITS.claimTitle);
    if (!title) fields.title = 'required';
    const organiser = svc.text(given.organiser, R.LIMITS.claimTitle);
    if (!organiser) fields.organiser = 'required';
    const on = typeof given.on === 'string' ? given.on : '';
    const today = svc.today();
    if (!R.validDate(on) || on > today || R.daysBetween(on, today) > R.LIMITS.claimWindowDays) fields.on = 'invalid';
    const minutes = int(given.minutes);
    if (!Number.isInteger(minutes) || minutes < R.LIMITS.claimMinutes[0] || minutes > svc.config().claimMaxMinutes) fields.minutes = 'invalid';
    const rawFiles = Array.isArray(given.fileIds) ? [...new Set(given.fileIds)] : null;
    let fileIds = [];
    if (!rawFiles || rawFiles.length < 1 || rawFiles.length > R.LIMITS.claimFiles || rawFiles.some((f) => typeof f !== 'string' || !R.FILE_ID.test(f) || !svc.files.find(user.id, f))) fields.fileIds = 'invalid';
    else {
      fileIds = rawFiles;
      for (const f of fileIds) {
        if (await db.claimFileUse({ fileId: f })) {
          fields.fileIds = 'invalid';
          break;
        }
      }
    }
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return { category, title, organiser, on, minutes, fileIds };
  }

  svc.createClaim = async (user, body) => {
    if (!offered(user)) throw svc.fail(404, 'not_found');
    const given = svc.plain(body, CLAIM_FIELDS);
    const idem = svc.idemOf(given);
    const before = (await db.listActivityClaims({ idemKey: idem.key, limit: 1 }))[0];
    if (before) {
      if (before.idemHash !== idem.hash || before.userId !== user.id) throw svc.fail(409, 'idempotency_mismatch');
      return { claim: svc.pubClaim(before), caseId: before.caseId, existing: true };
    }
    const fields = await readClaim(given, user);
    const e = svc.requireEngine();
    const caseId = `wf_${crypto.randomBytes(12).toString('base64url')}`;
    const row = { id: `acl_${crypto.randomUUID()}`, userId: user.id, unitId: unitOf(user), ...fields, status: 'pending', caseId, idemKey: idem.key, idemHash: idem.hash, decidedAt: null, createdAt: svc.nowIso() };
    let saved;
    try {
      saved = await startWithRecord({
        db, step: ['saveActivityClaim', row, { expectedVersion: 0 }], record: { ...row, version: 1 }, log: svc.log,
        start: (save) => e.start({
          id: caseId, type: TYPE, subjectUserId: user.id, createdBy: user.id, unitId: row.unitId,
          title: { en: 'Activity hours claim', th: 'คำขอชั่วโมงกิจกรรมจากภายนอก' },
          payload: { claimId: row.id, version: 1, category: row.category, on: row.on, minutes: row.minutes }, save: save && save.create,
        }),
        undo: (made) => db.saveActivityClaim({ ...made, status: 'withdrawn', caseId: null, idemKey: null, idemHash: null }, { expectedVersion: made.version }).catch(() => {}),
      });
    } catch (err) {
      if (svc.conflict(err) && err.field === 'file_used') throw svc.invalid({ fileIds: 'invalid' });
      if (svc.conflict(err) && err.field === 'idem') {
        const won = (await db.listActivityClaims({ idemKey: idem.key, limit: 1 }))[0];
        if (won && won.idemHash === idem.hash && won.userId === user.id) return { claim: svc.pubClaim(won), caseId: won.caseId, existing: true };
        throw svc.fail(409, 'idempotency_mismatch');
      }
      throw err;
    }
    return { claim: svc.pubClaim(saved), caseId, existing: false };
  };

  svc.withdrawClaim = async (user, id, body) => {
    const c = await svc.claimOf(id);
    if (!c || c.userId !== user.id || !svc.rights.active(user)) throw svc.fail(404, 'not_found');
    if (svc.versionOf(body) !== c.version || c.status !== 'pending') throw svc.fail(409, 'claim_changed');
    const e = svc.flow();
    if (e && c.caseId) {
      try {
        await e.cancel(c.caseId, user.id, { authorised: true });
      } catch (err) {
        if (err && (err.code === 'case_closed' || err.status === 409)) throw svc.fail(409, 'claim_changed');
        throw err;
      }
    }
    const cur = await db.getActivityClaim(c.id);
    if (cur && cur.status === 'pending') {
      try {
        await db.saveActivityClaim({ ...cur, status: 'withdrawn', decidedAt: svc.nowIso() }, { expectedVersion: cur.version });
      } catch (err) {
        if (!svc.conflict(err)) throw err;
      }
    }
    const saved = await db.getActivityClaim(c.id);
    if (!saved || saved.status !== 'withdrawn') throw svc.fail(409, 'claim_changed');
    return { claim: svc.pubClaim(saved) };
  };

  svc.myClaims = async (user, query) => {
    if (!svc.rights.active(user)) return { items: [], total: 0 };
    const { limit, offset } = svc.pageOf(query);
    const filter = { userId: user.id };
    const [list, total] = await Promise.all([db.listActivityClaims({ ...filter, limit, offset }), db.countActivityClaims(filter)]);
    return { items: list.map(svc.pubClaim), total };
  };

  const officeFilter = (user, query) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const filter = { excludeUserId: user.id };
    const unitIds = svc.unitScope(user, ['activities.manage'], svc.get(query, 'unitId'));
    if (unitIds) filter.unitIds = unitIds;
    const status = svc.get(query, 'status');
    if (R.CLAIM_STATUSES.includes(status)) filter.status = status;
    const caseId = svc.get(query, 'case');
    if (caseId) filter.caseId = svc.idOf(caseId) || 'none';
    return filter;
  };

  svc.officeClaims = async (user, query) => {
    const filter = officeFilter(user, query);
    const { limit, offset } = svc.pageOf(query);
    const [list, total] = await Promise.all([db.listActivityClaims({ ...filter, limit, offset }), db.countActivityClaims(filter)]);
    const names = await svc.namesOf(list.map((c) => c.userId));
    return { items: list.map((c) => ({ ...svc.pubClaim(c), student: svc.person(names.get(c.userId)) })), total };
  };

  const officeOne = async (user, id) => {
    const c = await svc.claimOf(id);
    if (!c || c.userId === user.id || !svc.rights.managesUnit(user, c.unitId)) {
      if (!svc.rights.managesAny(user) && c) throw svc.fail(403, 'forbidden');
      throw svc.fail(404, 'not_found');
    }
    return c;
  };

  svc.officeClaim = async (user, id) => {
    const c = await officeOne(user, id);
    const s = await db.findUserById(c.userId);
    return { claim: { ...svc.pubClaim(c), student: svc.person(s) } };
  };

  svc.officeClaimFile = async (user, id, fileId) => {
    const c = await officeOne(user, id);
    if (typeof fileId !== 'string' || !c.fileIds.includes(fileId) || !svc.files) throw svc.fail(404, 'not_found');
    const file = await svc.files.read(c.userId, fileId);
    if (!file) throw svc.fail(404, 'not_found');
    return file;
  };

  const caseClaim = async (c) => {
    const first = c ? recordAtStart(db, c.id) : null;
    if (first) return first;
    const p = (c && c.payload) || {};
    const claim = await svc.claimOf(p.claimId);
    return claim && claim.caseId === c.id ? claim : null;
  };

  svc.guard = async (c, { action, user }) => {
    const claim = await caseClaim(c);
    if (action === 'cancel') {
      if (!claim || claim.status !== 'pending') return;
      if (!user || claim.userId !== user.id || !svc.rights.active(user)) throw svc.fail(404, 'not_found');
      return;
    }
    if (!claim || claim.status !== 'pending' || claim.version !== (c.payload || {}).version) throw svc.fail(409, 'claim_changed');
  };

  svc.eligible = async (c, user, step) => {
    if (!svc.rights.active(user) || user.id === c.subjectUserId || user.id === c.createdBy) return false;
    const claim = await caseClaim(c);
    if (!claim || claim.userId === user.id) return false;
    const rules = Object.fromEntries((c.steps || []).map((s) => [s.stepId, { still: async () => true }]));
    return live.eligible(c, user, step, rules);
  };
  svc.hiddenFrom = (c, user) => live.hiddenFrom(c, user);

  svc.onDecided = async (c) => {
    for (let i = 0; i < 3; i += 1) {
      const claim = await caseClaim(c);
      if (!claim) return;
      const now = svc.nowIso();
      try {
        if (c.status === 'approved') {
          if (claim.status !== 'pending' && claim.status !== 'approved') return;
          if (claim.status === 'pending') await db.saveActivityClaim({ ...claim, status: 'approved', decidedAt: now }, { expectedVersion: claim.version });
          await db.saveActivityHours([{
            userId: claim.userId, activityId: null, claimId: claim.id, category: claim.category, termId: await svc.termFor(claim.on), on: claim.on, minutes: claim.minutes, idemKey: `clm|${claim.id}`,
            by: 'system', at: now, reason: '',
          }]);
        } else if (claim.status === 'pending') {
          const status = c.status === 'rejected' || c.status === 'returned' ? 'rejected' : c.status === 'cancelled' ? 'withdrawn' : null;
          if (status) await db.saveActivityClaim({ ...claim, status, decidedAt: now }, { expectedVersion: claim.version });
        }
        return;
      } catch (err) {
        if (!svc.conflict(err)) throw err;
      }
    }
    throw svc.fail(409, 'claim_changed');
  };

  holdOwnFiles(svc, ['createClaim']);
};

module.exports.TYPE = TYPE;
