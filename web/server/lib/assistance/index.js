'use strict';

const crypto = require('node:crypto');
const AR = require('../academics/rules');
const store = require('../records/store');
const { createBase, sha, addDays, daysBetween } = require('../exams/common');
const { createLive } = require('../exams/live');
const { createFileArea } = require('./files');
const { adjustmentsFor } = require('./adjust');
const { createKeyedLock } = require('../keyed-lock');
const { turnFor } = require('../upload-quota');

const TYPE = 'assist.request';
const NEEDS = ['extra_time', 'separate_room', 'large_print', 'screen_reader', 'note_taker', 'accessible_room', 'other'];
const KEYS = new Set(['needs', 'extraMinutes', 'description', 'otherDetail', 'termId', 'validFrom', 'validTo', 'consentShare', 'evidenceIds', 'password', 'code']);
const REQUEST_ID = /^asr_[0-9a-f-]{36}$/;
const COUNTED = new Set(['enrolled', 'audit']);
const DB_METHODS = ['getAssistRequest', 'listAssistRequests', 'countAssistRequests', 'saveAssistRequest', 'addAssistView', 'listAssistViews'];
const supported = (db) => DB_METHODS.every((m) => typeof db[m] === 'function');

function createAssistService({ db, settings, access, features = null, engine = () => null, mail = null, uploads = null, log = console }) {
  const svc = createBase({ db, settings, access, features, engine, mail, log, feature: 'assistance', tag: 'assistance' });
  const live = createLive({ db, access });
  const oneAtATime = createKeyedLock();
  const files = uploads && uploads.dir ? createFileArea(uploads.dir, 'assist-evidence') : null;
  const baseOn = svc.on;
  svc.on = () => supported(db) && baseOn();

  const digestOf = (r) => sha({ id: r.id, userId: r.userId, needs: r.needs, extraMinutes: r.extraMinutes, termId: r.termId, validFrom: r.validFrom, validTo: r.validTo, consentShare: r.consentShare, evidenceIds: r.evidenceIds, sealed: r.sealed });
  const opened = (r) => {
    try {
      return store.unseal(r.sealed);
    } catch {
      return {};
    }
  };
  const short = (r) => ({ id: r.id, termId: r.termId, status: r.status, validFrom: r.validFrom, validTo: r.validTo, caseId: r.caseId, createdAt: r.createdAt, decidedAt: r.decidedAt });
  const full = (r) => {
    const inner = opened(r);
    return { ...short(r), needs: r.needs, extraMinutes: r.extraMinutes, consentShare: r.consentShare, evidenceIds: r.evidenceIds, description: inner.description || '', otherDetail: inner.otherDetail || '' };
  };
  const manages = (user, student) => svc.can(user, 'assist.manage', student);
  const requestOr404 = async (id) => {
    const r = typeof id === 'string' && REQUEST_ID.test(id) ? await db.getAssistRequest(id) : null;
    if (!r) throw svc.fail(404, 'not_found');
    return r;
  };
  const logView = (r, viewer, what) => db.addAssistView({ requestId: r.id, studentId: r.userId, viewerId: viewer.id, what });

  async function seeing(user, id) {
    const r = await requestOr404(id);
    if (r.userId === user.id) return { r, own: true };
    const student = await db.findUserById(r.userId);
    if (!student || !manages(user, student)) throw svc.fail(404, 'not_found');
    return { r, own: false, student };
  }

  svc.saveEvidence = async (user, buffer) => {
    if (!svc.isStudent(user) || !files) throw svc.fail(404, 'not_found');
    store.requireKey();
    try {
      const ref = await files.save(user.id, buffer, { turn: turnFor(uploads, user, buffer) });
      return { evidence: { id: ref.id, size: ref.size, type: ref.ext } };
    } catch (err) {
      if (err.code === 'records_key_missing') throw svc.fail(503, 'records_key_missing');
      if (err.code === 'too_many_files') throw svc.fail(409, 'too_many_files');
      throw err;
    }
  };

  svc.me = async (user) => {
    if (!svc.isStudent(user)) throw svc.fail(403, 'forbidden');
    const list = await db.listAssistRequests({ userId: user.id, limit: 100 });
    return { requests: list.map(full), needs: NEEDS };
  };

  svc.myViews = async (user) => {
    if (!svc.isStudent(user)) throw svc.fail(403, 'forbidden');
    const list = await db.listAssistViews({ studentId: user.id, limit: 200 });
    const users = await svc.namesOf(list.map((v) => v.viewerId));
    return { items: list.map((v) => ({ viewer: { name: (users.get(v.viewerId) || {}).name || '' }, at: v.at, what: v.what, requestId: v.requestId })) };
  };

  svc.create = async (user, body, { prove }) => {
    if (!svc.isStudent(user)) throw svc.fail(403, 'forbidden');
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw svc.invalid({ body: 'invalid' });
    const fields = {};
    for (const k of Object.keys(body)) if (!KEYS.has(k)) fields[k] = 'unknown_setting';
    const needs = Array.isArray(body.needs) ? [...new Set(body.needs)] : [];
    if (!needs.length || needs.length > NEEDS.length || needs.some((n) => !NEEDS.includes(n))) fields.needs = 'invalid';
    let extraMinutes = 0;
    if (needs.includes('extra_time')) {
      if (!Number.isInteger(body.extraMinutes) || body.extraMinutes < 5 || body.extraMinutes > 240 || body.extraMinutes % 5) fields.extraMinutes = 'invalid';
      else extraMinutes = body.extraMinutes;
    } else if (body.extraMinutes !== undefined && body.extraMinutes !== 0 && body.extraMinutes !== null) fields.extraMinutes = 'invalid';
    const description = svc.longText(body.description || '', 2000);
    if (body.description !== undefined && typeof body.description !== 'string') fields.description = 'invalid';
    const otherDetail = svc.text(body.otherDetail || '', 300);
    if (needs.includes('other') && !otherDetail) fields.otherDetail = 'required';
    let termId = null;
    if (body.termId !== undefined && body.termId !== null && body.termId !== '') {
      if (typeof body.termId !== 'string' || !AR.TERM_ID.test(body.termId) || !(await svc.termById(body.termId))) fields.termId = 'invalid';
      else termId = body.termId;
    }
    const today = svc.today();
    const validFrom = body.validFrom === undefined ? today : body.validFrom;
    const validTo = body.validTo;
    if (!AR.validDate(validFrom)) fields.validFrom = 'invalid';
    if (!AR.validDate(validTo)) fields.validTo = 'invalid';
    else if (AR.validDate(validFrom) && (validTo < validFrom || validTo < today || daysBetween(validFrom, validTo) > 731)) fields.validTo = 'invalid';
    if (typeof body.consentShare !== 'boolean') fields.consentShare = 'invalid';
    const evidenceIds = Array.isArray(body.evidenceIds) ? [...new Set(body.evidenceIds)] : body.evidenceIds === undefined ? [] : null;
    if (!evidenceIds || evidenceIds.length > 5 || evidenceIds.some((id) => typeof id !== 'string' || !files || !files.find(user.id, id))) fields.evidenceIds = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return oneAtATime(user.id, async () => {
      if (await db.countAssistRequests({ userId: user.id, status: 'pending' })) throw svc.fail(409, 'request_pending');
      store.requireKey();
      const e = svc.requireEngine();
      await prove();
      const req = {
        id: `asr_${crypto.randomUUID()}`, userId: user.id, termId, needs, extraMinutes, sealed: store.seal({ description, otherDetail }), evidenceIds, consentShare: body.consentShare,
        validFrom, validTo, status: 'pending', caseId: `wf_${crypto.randomBytes(12).toString('base64url')}`, decidedAt: null, endedSealed: null,
      };
      const saved = await db.saveAssistRequest(req, { expectedVersion: 0 });
      try {
        await e.start({
          id: req.caseId, type: TYPE, subjectUserId: user.id, createdBy: user.id, unitId: user.orgUnitId || null,
          title: { en: 'Special assistance request', th: 'คำขอความช่วยเหลือพิเศษ' }, payload: { requestId: saved.id, count: needs.length, digest: digestOf(saved) },
        });
      } catch (err) {
        await db.saveAssistRequest({ ...saved, status: 'withdrawn', caseId: null }, { expectedVersion: saved.version }).catch(() => {});
        throw err;
      }
      return { request: full(saved), caseId: req.caseId };
    });
  };

  svc.withdraw = async (user, id) => {
    const r = await requestOr404(id);
    if (r.userId !== user.id) throw svc.fail(404, 'not_found');
    if (r.status !== 'pending' || !r.caseId) throw svc.fail(409, 'case_closed');
    const e = svc.requireEngine();
    const c = await db.getCase(r.caseId);
    if (!c || c.status !== 'pending') throw svc.fail(409, 'case_closed');
    await e.cancel(c.id, user.id, { authorised: true });
    const now = await db.getAssistRequest(r.id);
    if (now.status === 'pending') await db.saveAssistRequest({ ...now, status: 'withdrawn', decidedAt: svc.nowIso() }, { expectedVersion: now.version });
    return { request: full(await db.getAssistRequest(r.id)) };
  };

  svc.office = async (user, query) => {
    if (!svc.can(user, 'assist.manage')) throw svc.fail(403, 'forbidden');
    const unitIds = svc.unitScope(user, ['assist.manage'], svc.get(query, 'unitId'));
    const status = svc.get(query, 'status');
    if (status && !['pending', 'approved', 'rejected', 'returned', 'withdrawn', 'ended'].includes(status)) throw svc.invalid({ status: 'invalid' });
    const { limit, offset } = svc.pageOf(query);
    const filter = { ...(unitIds ? { unitIds } : {}), ...(status ? { status } : {}) };
    const list = await db.listAssistRequests({ ...filter, limit, offset });
    const users = await svc.namesOf(list.map((r) => r.userId));
    return { items: list.filter((r) => r.userId !== user.id).map((r) => ({ ...short(r), student: svc.person(users.get(r.userId)) })), total: await db.countAssistRequests(filter) };
  };

  svc.view = async (user, id) => {
    const { r, own, student } = await seeing(user, id);
    if (!own) await logView(r, user, 'request');
    return { request: full(r), student: own ? null : svc.person(student) };
  };

  svc.evidence = async (user, id, fileId) => {
    const { r, own } = await seeing(user, id);
    if (!r.evidenceIds.includes(fileId) || !files) throw svc.fail(404, 'not_found');
    const file = await files.read(r.userId, fileId);
    if (!file) throw svc.fail(404, 'not_found');
    if (!own) await logView(r, user, 'evidence');
    return file;
  };

  svc.sectionView = async (user, sectionId) => {
    const section = svc.idOf(sectionId) ? await db.getSection(sectionId) : null;
    if (!section || !(section.teacherIds || []).includes(user.id) || svc.held(user)) throw svc.fail(404, 'not_found');
    const enrolled = (await db.listSectionEnrollments({ sectionId: section.id })).filter((e) => COUNTED.has(e.status)).map((e) => e.userId);
    const adjust = user.active === false ? new Map() : await adjustmentsFor({ db, settings, access, features }, null, enrolled);
    const users = await svc.namesOf([...adjust.keys()]);
    return { sectionId: section.id, courseCode: section.courseCode, section: section.section, items: [...adjust].map(([id, a]) => ({ student: svc.person(users.get(id)), extraMinutes: a.extraMinutes, separateRoom: a.separateRoom, needs: a.needs })) };
  };

  async function teaching(user) {
    if (!access.is.teacher(user) || svc.held(user)) return [];
    const termId = await require('../academics').currentTermId(db, settings);
    return db.listSections({ teacherId: user.id, ...(termId ? { termId } : {}), limit: 50 });
  }

  svc.mySections = async (user) => {
    const out = [];
    for (const s of await teaching(user)) {
      const view = await svc.sectionView(user, s.id).catch(() => null);
      if (view && view.items.length) out.push(view);
    }
    return { sections: out };
  };

  svc.end = async (user, id, body, { prove }) => {
    const r = await requestOr404(id);
    const student = await db.findUserById(r.userId);
    if (!student || !manages(user, student) || r.userId === user.id) throw svc.fail(404, 'not_found');
    const reason = svc.longText(body && body.reason, 500);
    if (!reason) throw svc.invalid({ reason: 'required' });
    if (r.status !== 'approved') throw svc.fail(409, 'not_approved');
    store.requireKey();
    await prove();
    const saved = await db.saveAssistRequest({ ...r, status: 'ended', endedSealed: store.seal({ reason, by: user.id }), decidedAt: svc.nowIso() }, { expectedVersion: r.version }).catch((err) => {
      if (svc.conflict(err)) throw svc.fail(409, 'request_changed');
      throw err;
    });
    svc.audit({ action: 'assist_request_ended', name: r.id }, user);
    return { request: short(saved) };
  };

  svc.expireDue = async () => {
    if (!svc.on()) return { skipped: 'off' };
    const today = svc.today();
    let ended = 0;
    let skipped = 0;
    for (let pass = 0; pass < 200; pass += 1) {
      const list = await db.listAssistRequests({ status: 'approved', validToBefore: today, limit: 500, offset: skipped });
      if (!list.length) break;
      for (const r of list) {
        try {
          await db.saveAssistRequest({ ...r, status: 'ended', decidedAt: svc.nowIso() }, { expectedVersion: r.version });
        } catch (err) {
          skipped += 1;
          if (!svc.conflict(err)) log.warn(`[assistance] could not end the expired request ${r.id}: ${err.message}`);
          continue;
        }
        svc.audit({ action: 'assist_request_ended', name: `${r.id}: expired` });
        ended += 1;
      }
      if (list.length < 500) break;
    }
    return { ended };
  };

  async function requestOfCase(c) {
    const p = c.payload || {};
    const r = typeof p.requestId === 'string' && REQUEST_ID.test(p.requestId) ? await db.getAssistRequest(p.requestId) : null;
    return r && r.caseId === c.id ? r : null;
  }

  svc.guard = async (c, { action }) => {
    const r = await requestOfCase(c);
    if (action === 'cancel') return;
    if (!r || r.status !== 'pending' || digestOf(r) !== (c.payload || {}).digest) throw svc.fail(409, 'assist_request_changed');
    if (action === 'approve' && r.consentShare !== true) throw svc.fail(409, 'consent_required');
  };

  svc.eligible = (c, user, step) => live.eligible(c, user, step, {});
  svc.hiddenFrom = (c, user) => live.hiddenFrom(c, user);

  svc.onDecided = async (c) => {
    const r = await requestOfCase(c);
    if (!r || r.status !== 'pending') return;
    const status = c.status === 'approved' ? 'approved' : c.status === 'rejected' ? 'rejected' : c.status === 'returned' ? 'returned' : c.status === 'cancelled' ? 'withdrawn' : null;
    if (!status) return;
    await db.saveAssistRequest({ ...r, status, decidedAt: svc.nowIso() }, { expectedVersion: r.version });
    if (status === 'withdrawn') return;
    svc.audit({ action: 'assist_request_decided', name: `${r.id}: ${status}` });
    const student = await db.findUserById(r.userId);
    svc.send(student, { th: 'ผลคำขอความช่วยเหลือพิเศษ', en: 'Your special assistance request was decided' }, {
      heading: { th: 'คำขอความช่วยเหลือพิเศษได้รับการพิจารณาแล้ว', en: 'Your special assistance request was decided' },
      body: { th: ['ดูผลการพิจารณาได้ในระบบ'], en: ['See the decision in the system.'] },
      rows: [{ th: 'สถานะ', en: 'Status', value: status }],
      path: '/assistance', button: { th: 'เปิดหน้าความช่วยเหลือพิเศษ', en: 'Open special assistance' },
    });
  };

  async function teachesAssisted(user) {
    if (user.active === false) return false;
    const ids = new Set();
    for (const s of await teaching(user)) for (const e of await db.listSectionEnrollments({ sectionId: s.id })) if (COUNTED.has(e.status)) ids.add(e.userId);
    return ids.size > 0 && (await adjustmentsFor({ db, settings, access, features }, null, [...ids])).size > 0;
  }

  svc.session = async (user) => {
    const out = { own: svc.isStudent(user), office: svc.can(user, 'assist.manage'), teacher: false };
    if (!out.own) out.teacher = await teachesAssisted(user);
    return out;
  };

  svc.addDays = addDays;
  return svc;
}

module.exports = { createAssistService, TYPE, NEEDS, supported };
