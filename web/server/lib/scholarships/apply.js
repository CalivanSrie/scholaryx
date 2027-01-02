'use strict';

const crypto = require('node:crypto');
const R = require('./rules');
const { startWithRecord } = require('../workflow/start-with');
const { holdOwnFiles } = require('../keyed-lock');
const { turnFor } = require('../upload-quota');

const OWN_STATUSES = ['draft', 'submitted', 'returned', 'in_review', 'awarded', 'not_awarded', 'withdrawn', 'cancelled'];
const APPLY_KEYS = ['callId', 'statement', 'documents', 'shareGpax', 'idemKey'];
const EDIT_KEYS = ['version', 'statement', 'documents', 'shareGpax'];

module.exports = function apply(svc) {
  const { db } = svc;

  svc.studentFilter = async (user) => ({ unitIds: svc.rights.chainOf(user.orgUnitId), admitYear: await svc.admitYearOf(user), today: svc.today() });

  const requiredDocs = (call) => call.documents.filter((d) => d.required);
  svc.callOpenForFiles = (call) => !requiredDocs(call).length || Boolean(svc.files && svc.hasKey());

  svc.whyNot = async (user, call, cache = {}) => {
    const today = svc.today();
    if (call.status !== 'open' || call.closesOn < today) return 'call_closed';
    if (call.opensOn > today) return 'not_open_yet';
    const chain = svc.rights.chainOf(user.orgUnitId);
    if (call.eligibility.unitIds.length && !call.eligibility.unitIds.some((id) => chain.includes(id))) return 'not_eligible';
    if (call.eligibility.admitYears.length) {
      if (cache.admitYear === undefined) cache.admitYear = await svc.admitYearOf(user);
      if (!call.eligibility.admitYears.includes(cache.admitYear)) return 'not_eligible';
    }
    if (!svc.callOpenForFiles(call)) return 'check_unavailable';
    if (call.eligibility.minGpax !== null) {
      if (!svc.gradesOn()) return 'check_unavailable';
      if (cache.gpax === undefined) cache.gpax = await svc.gpaxOf(user);
      if (cache.gpax === null || cache.gpax < call.eligibility.minGpax) return 'gpax';
    }
    return null;
  };

  const studentOnly = (user) => {
    if (!svc.rights.active(user)) throw svc.fail(404, 'not_found');
    if (!svc.rights.isStudent(user)) throw svc.fail(403, 'forbidden');
  };

  svc.pubDocs = (call) => call.documents.map((d) => ({ key: d.key, name: d.name, required: d.required }));
  svc.pubCall = (call, extra = {}) => ({
    id: call.id, code: call.code, name: call.name, description: call.description, sponsor: call.sponsor, kind: call.kind, amountSatang: call.amountSatang, currency: call.currency,
    awards: call.awards, opensOn: call.opensOn, closesOn: call.closesOn, termId: call.termId, status: call.status, announcedOn: call.announcedOn, documents: svc.pubDocs(call),
    eligibility: {
      units: call.eligibility.unitIds.map((id) => ({ id, name: svc.unitName(id) })), admitYears: call.eligibility.admitYears, minGpax: call.eligibility.minGpax, showGpax: call.eligibility.showGpax,
    },
    ...extra,
  });

  svc.calls = async (user, query) => {
    studentOnly(user);
    const { limit, offset } = svc.pageOf(query);
    const q = svc.text(svc.get(query, 'q'), 60);
    const filter = { ...(await svc.studentFilter(user)), ...(q ? { q } : {}) };
    const [list, total] = await Promise.all([db.callsForStudent({ ...filter, limit, offset }), db.countCallsForStudent(filter)]);
    const mine = list.length ? await db.listScholarshipApplications({ studentId: user.id, callIds: list.map((c) => c.id), status: ['draft', 'submitted', 'returned', 'awarded', 'not_awarded'], limit: 500 }) : [];
    const byCall = new Map(mine.map((a) => [a.callId, a]));
    const cache = { admitYear: filter.admitYear };
    const items = [];
    for (const c of list) {
      const reason = await svc.whyNot(user, c, cache);
      const a = byCall.get(c.id);
      items.push({
        id: c.id, code: c.code, name: c.name, sponsor: c.sponsor, kind: c.kind, amountSatang: c.amountSatang, currency: c.currency, awards: c.awards, opensOn: c.opensOn, closesOn: c.closesOn,
        documents: svc.pubDocs(c), eligible: reason === null, reason, mine: a ? { id: a.id, status: svc.shownStatus(a, c) } : null,
      });
    }
    return { items, total };
  };

  svc.mayRead = async (user, call) => {
    if (svc.rights.office(user, call)) return true;
    if (!svc.rights.active(user) || !svc.rights.isStudent(user)) return false;
    if (await db.countScholarshipApplications({ studentId: user.id, callId: call.id })) return true;
    if (call.status !== 'open') return false;
    const chain = svc.rights.chainOf(user.orgUnitId);
    if (call.eligibility.unitIds.length && !call.eligibility.unitIds.some((id) => chain.includes(id))) return false;
    return !call.eligibility.admitYears.length || call.eligibility.admitYears.includes(await svc.admitYearOf(user));
  };

  svc.call = async (user, id) => {
    const call = await svc.callOf(id);
    if (!call || (call.status === 'draft' && !svc.rights.office(user, call)) || !(await svc.mayRead(user, call))) throw svc.fail(404, 'not_found');
    const reason = svc.rights.isStudent(user) ? await svc.whyNot(user, call) : null;
    return { call: svc.pubCall(call, { eligible: svc.rights.isStudent(user) && reason === null, reason, statement: svc.statementOn() }) };
  };

  svc.endedByCall = (a, call) => {
    if (!call || call.status !== 'cancelled') return false;
    if (['draft', 'submitted', 'returned'].includes(a.status)) return true;
    return a.status === 'withdrawn' && Boolean(a.decidedAt) && Date.parse(a.decidedAt) >= Date.parse(call.closedAt || call.updatedAt);
  };
  svc.shownStatus = (a, call) => {
    if (svc.endedByCall(a, call)) return 'cancelled';
    return ['awarded', 'not_awarded'].includes(a.status) && !svc.announced(call) ? 'in_review' : a.status;
  };

  svc.usedFiles = async (studentId) => {
    const own = await db.listScholarshipApplications({ studentId, limit: 500 });
    return new Set(own.flatMap((a) => a.documents.map((d) => d.fileId)));
  };

  svc.upload = async (user, buffer) => {
    if (!svc.rights.active(user) || !svc.rights.isStudent(user) || !svc.files || !svc.hasKey()) throw svc.fail(404, 'not_found');
    try {
      return { file: await svc.files.save(user.id, buffer, () => svc.usedFiles(user.id), { turn: turnFor(svc.uploads, user, buffer) }) };
    } catch (err) {
      if (err.code === 'records_key_missing') throw svc.fail(404, 'not_found');
      if (err.code === 'too_many_files') throw svc.fail(409, 'too_many_files');
      throw err;
    }
  };

  async function readDraft(user, call, given, current) {
    const fields = {};
    let sealed = current ? current.sealed : '';
    if (given.statement !== undefined) {
      if (typeof given.statement !== 'string' || Array.from(given.statement).length > R.STATEMENT_MAX) fields.statement = 'invalid';
      else if (svc.statementOn()) sealed = svc.seal({ statement: svc.longText(given.statement, R.STATEMENT_MAX) });
      else if (given.statement.trim()) fields.statement = 'not_offered';
    }
    let documents = current ? current.documents : [];
    if (given.documents !== undefined) {
      const keys = new Set(call.documents.map((d) => d.key));
      if (!Array.isArray(given.documents) || given.documents.length > keys.size) fields.documents = 'invalid';
      else {
        const seen = new Set();
        documents = [];
        for (const d of given.documents) {
          const key = R.isPlain(d) && typeof d.key === 'string' ? d.key : '';
          const fileId = R.isPlain(d) && typeof d.fileId === 'string' ? d.fileId : '';
          if (!keys.has(key) || seen.has(key) || !R.FILE_ID.test(fileId) || !svc.files || !(await svc.files.meta(user.id, fileId))) {
            fields.documents = 'invalid';
            break;
          }
          seen.add(key);
          documents.push({ key, fileId });
        }
      }
    }
    let shareGpax = current ? current.shareGpax : false;
    if (given.shareGpax !== undefined) {
      if (typeof given.shareGpax !== 'boolean') fields.shareGpax = 'invalid';
      else shareGpax = given.shareGpax;
    }
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return { sealed, documents, shareGpax };
  }

  svc.ownApp = (a, call) => ({
    id: a.id, callId: a.callId, status: svc.shownStatus(a, call), statement: svc.unsealed(a.sealed, 'statement'), documents: a.documents, shareGpax: a.shareGpax,
    version: a.version, caseId: a.caseId, createdAt: a.createdAt, submittedAt: a.submittedAt,
  });

  svc.createApplication = async (user, body) => {
    studentOnly(user);
    const given = svc.bodyOf(body, APPLY_KEYS);
    const idem = svc.idemOf(given);
    const [seen] = await db.listScholarshipApplications({ idemKey: idem.key, limit: 1 });
    if (seen) {
      if (seen.studentId !== user.id || seen.idemHash !== idem.hash) throw svc.fail(409, 'idempotency_mismatch');
      return { application: svc.ownApp(seen, await db.getScholarshipCall(seen.callId)) };
    }
    const call = await svc.callOf(given.callId);
    if (!call || !(await svc.mayRead(user, call))) throw svc.fail(404, 'not_found');
    const reason = await svc.whyNot(user, call);
    if (reason === 'call_closed' || reason === 'not_open_yet') throw svc.fail(409, 'call_closed');
    if (reason === 'check_unavailable') throw svc.fail(409, 'check_unavailable');
    if (reason) throw svc.fail(409, 'not_eligible');
    const draft = await readDraft(user, call, given, null);
    const row = {
      id: `sa_${crypto.randomUUID()}`, callId: call.id, studentId: user.id, unitId: user.orgUnitId || null, ...draft, status: 'draft', caseId: null, reviews: [], awardId: null,
      idemKey: idem.key, idemHash: idem.hash, createdAt: svc.nowIso(), submittedAt: null, decidedAt: null,
    };
    try {
      return { application: svc.ownApp(await db.saveScholarshipApplication(row, { expectedVersion: 0, today: svc.today() }), call) };
    } catch (err) {
      if (svc.conflict(err) && err.field === 'call_closed') throw svc.fail(409, 'call_closed');
      if (svc.conflict(err) && err.field === 'idem') {
        const [again] = await db.listScholarshipApplications({ idemKey: idem.key, limit: 1 });
        if (again && again.studentId === user.id && again.idemHash === idem.hash) return { application: svc.ownApp(again, call) };
        throw svc.fail(409, 'idempotency_mismatch');
      }
      if (svc.conflict(err) && err.field === 'applied') throw svc.fail(409, 'applied');
      throw err;
    }
  };

  async function ownOr404(user, id) {
    if (!svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const a = await svc.appOf(id);
    if (!a || a.studentId !== user.id) throw svc.fail(404, 'not_found');
    const call = await db.getScholarshipCall(a.callId);
    if (!call) throw svc.fail(404, 'not_found');
    return { a, call };
  }

  svc.updateApplication = async (user, id, body) => {
    const given = svc.bodyOf(body, EDIT_KEYS);
    const { a, call } = await ownOr404(user, id);
    const version = svc.versionOf(given);
    if (version !== a.version || !['draft', 'returned'].includes(a.status)) throw svc.fail(409, 'application_changed');
    const draft = await readDraft(user, call, given, a);
    try {
      return { application: svc.ownApp(await db.saveScholarshipApplication({ ...a, ...draft, reviews: undefined }, { expectedVersion: a.version }), call) };
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'application_changed');
      throw err;
    }
  };

  const closeCase = async (caseId, byId) => {
    const e = svc.flow();
    const c = caseId && e && typeof db.getCase === 'function' ? await db.getCase(caseId) : null;
    if (c && ['pending', 'returned'].includes(c.status)) await e.cancel(c.id, byId, { authorised: true });
    return Boolean(c);
  };

  svc.submit = async (user, id, body) => {
    const given = svc.bodyOf(body, ['version']);
    const { a, call } = await ownOr404(user, id);
    if (svc.versionOf(given) !== a.version || !['draft', 'returned'].includes(a.status)) throw svc.fail(409, 'application_changed');
    const reason = await svc.whyNot(user, call);
    if (reason === 'call_closed' || reason === 'not_open_yet') throw svc.fail(409, 'call_closed');
    if (reason === 'check_unavailable') throw svc.fail(409, 'check_unavailable');
    if (reason) throw svc.fail(409, 'not_eligible');
    const have = new Set(a.documents.map((d) => d.key));
    if (call.documents.some((d) => d.required && !have.has(d.key))) throw svc.fail(409, 'documents_missing');
    for (const d of a.documents) if (!svc.files || !(await svc.files.meta(user.id, d.fileId))) throw svc.fail(409, 'documents_missing');
    if (call.eligibility.showGpax && !a.shareGpax) throw svc.fail(400, 'consent_needed');
    const e = svc.requireEngine();
    const advisor = call.advisorStep ? await svc.advisorOf(user) : null;
    const reopen = a.status === 'returned' && a.caseId;
    const caseId = reopen ? a.caseId : `wf_${crypto.randomBytes(12).toString('base64url')}`;
    const sent = { id: a.id, expectedVersion: a.version, maxOpen: svc.config().maxOpen, at: svc.nowIso(), unitId: user.orgUnitId || null, caseId, today: svc.today() };
    const next = { ...a, status: 'submitted', submittedAt: sent.at, decidedAt: null, unitId: sent.unitId, caseId, version: a.version + 1 };
    const payload = { applicationId: a.id, callId: call.id, version: next.version, submittedOn: svc.today() };
    const context = { advisor: advisor ? [advisor.id] : [], committee: [...call.committeeIds] };
    let saved;
    try {
      saved = await startWithRecord({
        db, step: ['submitScholarshipApplication', sent], record: next, log: svc.log,
        start: (save) => (reopen ? e.revise(caseId, { payload, context, unitId: call.unitId }, user.id, { save: save && save.update }) : e.start({
          id: caseId, type: svc.TYPE, subjectUserId: user.id, createdBy: user.id, unitId: call.unitId,
          title: { en: `Scholarship application: ${(call.name && call.name.en) || call.code}`, th: `ใบสมัคร ${(call.name && call.name.th) || `ทุน ${call.code}`}` }, payload, context, save: save && save.create,
        })),
        undo: (made) => db.saveScholarshipApplication({ ...made, reviews: undefined, status: a.status, caseId: a.caseId, submittedAt: a.submittedAt }, { expectedVersion: made.version }).catch(() => {}),
      });
    } catch (err) {
      if (svc.conflict(err) && err.field === 'call_closed') throw svc.fail(409, 'call_closed');
      if (svc.conflict(err) && err.field === 'too_many') throw svc.fail(409, 'too_many');
      if (svc.conflict(err)) throw svc.fail(409, 'application_changed');
      throw err;
    }
    const now = await db.getScholarshipApplication(saved.id);
    if (now && now.status === 'withdrawn') {
      await closeCase(caseId, user.id);
      saved = now;
    }
    svc.forgetCalls();
    return { application: svc.ownApp(saved, call) };
  };

  svc.withdraw = async (user, id, body) => {
    const given = svc.bodyOf(body, ['version']);
    const { a, call } = await ownOr404(user, id);
    if (svc.versionOf(given) !== a.version || !['draft', 'submitted', 'returned'].includes(a.status)) throw svc.fail(409, 'application_changed');
    const closed = await closeCase(a.caseId, user.id);
    for (let i = 0; i < 3; i += 1) {
      const now = await db.getScholarshipApplication(a.id);
      if (now.status === 'withdrawn') return { application: svc.ownApp(now, call) };
      if (!['draft', 'submitted', 'returned'].includes(now.status) || (!a.caseId && now.version !== a.version)) throw svc.fail(409, 'application_changed');
      try {
        const saved = await db.saveScholarshipApplication({ ...now, reviews: undefined, status: 'withdrawn', decidedAt: svc.nowIso() }, { expectedVersion: now.version });
        if (!closed) await closeCase(a.caseId, user.id);
        return { application: svc.ownApp(saved, call) };
      } catch (err) {
        if (!svc.conflict(err)) throw err;
      }
    }
    throw svc.fail(409, 'application_changed');
  };

  svc.mine = async (user, query) => {
    studentOnly(user);
    const { limit, offset } = svc.pageOf(query);
    const [list, total] = await Promise.all([db.listScholarshipApplications({ studentId: user.id, limit, offset }), db.countScholarshipApplications({ studentId: user.id })]);
    const calls = await svc.callsOf(list.map((a) => a.callId));
    const awards = new Map();
    const shownIds = list.filter((a) => a.awardId && svc.announced(calls.get(a.callId))).map((a) => a.awardId);
    if (shownIds.length) for (const w of await db.listScholarshipAwards({ ids: shownIds, limit: 500 })) awards.set(w.id, w);
    const cfg = svc.config();
    return {
      items: list.map((a) => {
        const call = calls.get(a.callId) || null;
        const w = a.awardId ? awards.get(a.awardId) : null;
        return {
          ...svc.ownApp(a, call),
          call: call ? { id: call.id, code: call.code, name: call.name, documents: svc.pubDocs(call), showGpax: call.eligibility.showGpax, closesOn: call.closesOn, announcedOn: call.announcedOn } : null,
          award: w ? {
            id: w.id, amountSatang: w.amountSatang, currency: w.currency, termId: w.termId, ...svc.shownPayout(w), status: w.status, version: w.version,
            declineUntil: w.status === 'active' && call.announcedOn ? require('../exams/common').addDays(call.announcedOn, cfg.declineDays) : null,
          } : null,
        };
      }),
      total,
      statuses: OWN_STATUSES,
    };
  };

  svc.myFile = async (user, fileId) => {
    if (!svc.rights.active(user) || !svc.rights.isStudent(user) || !svc.files || !R.FILE_ID.test(String(fileId))) throw svc.fail(404, 'not_found');
    const file = await svc.files.read(user.id, fileId);
    if (!file) throw svc.fail(404, 'not_found');
    return file;
  };

  holdOwnFiles(svc, ['createApplication', 'updateApplication']);
};
