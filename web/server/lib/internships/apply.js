'use strict';

const crypto = require('node:crypto');
const languages = require('../languages');
const R = require('./rules');
const { createLive } = require('../exams/live');
const { startWithRecord, recordAtStart } = require('../workflow/start-with');

const MAX_DRAFTS = 5;
const EDITABLE = ['draft', 'returned'];
const WITHDRAWABLE = ['draft', 'pending', 'returned'];

module.exports = function apply(svc) {
  const { db, access } = svc;
  const live = createLive({ db, access });

  svc.internOf = async (id) => (typeof id === 'string' && R.INTERN_ID.test(id) ? db.getInternship(id) : null);
  const told = (err, changed) => {
    if (!svc.conflict(err)) return err;
    return svc.fail(409, err.field === 'already_placed' ? 'already_placed' : err.field === 'idem' ? 'idempotency_mismatch' : changed);
  };
  svc.saveIntern = async (row, expectedVersion, changed = 'internship_changed') => {
    try {
      return await db.saveInternship(row, { expectedVersion });
    } catch (err) {
      throw told(err, changed);
    }
  };

  const shares = (e) => (e ? { scores: e.scores || {}, total: e.total, max: e.max, at: e.at } : null);
  svc.ownView = (i, { company = null, supervisor = null } = {}) => ({
    id: i.id, termId: i.termId, kind: i.kind, placementId: i.placementId, company: svc.companyRef(company), fromDate: i.fromDate, toDate: i.toDate, role: i.role, status: i.status,
    caseId: i.caseId, supervisor: supervisor ? { name: supervisor.name || '' } : null, mentor: i.mentor || {}, criteria: i.criteria || [], result: i.result, resultAt: i.resultAt,
    note: ['returned', 'rejected', 'cancelled'].includes(i.status) ? i.note || '' : '', submittedAt: i.submittedAt, decidedAt: i.decidedAt, version: i.version, createdAt: i.createdAt,
    updatedAt: i.updatedAt,
  });
  svc.ownEvaluations = (i) => (i.result ? { mentor: shares(i.mentorEval), mentorWaived: Boolean(i.mentorWaived), supervisor: shares(i.supervisorEval) } : null);
  svc.staffView = (i, { company = null, student = null, supervisor = null, placement = null } = {}) => ({
    ...svc.ownView(i, { company, supervisor }), company: svc.pubCompany(company), placement: placement ? { id: placement.id, title: placement.title, seats: placement.seats, taken: placement.taken || 0 } : null,
    unitId: i.unitId, unit: svc.unitName(i.unitId), student: student ? { userId: student.id, studentId: student.studentId || '', name: student.name || '' } : { userId: i.studentId, studentId: '', name: '' },
    supervisorId: i.supervisorId, supervisor: supervisor ? { id: supervisor.id, name: supervisor.name || '' } : null, note: i.note || '',
    resultBy: i.resultBy, link: { active: Boolean(i.linkHash) && Date.parse(i.linkExpiresAt) > svc.clock(), expiresAt: i.linkHash ? i.linkExpiresAt : null, at: i.linkAt },
    evaluateFrom: R.evaluateFrom(i, svc.config()),
    evaluationOpen: svc.today() >= R.evaluateFrom(i, svc.config()),
  });
  svc.staffEvaluations = (i) => ({
    mentor: i.mentorEval ? { ...shares(i.mentorEval), name: i.mentorEval.name || '', comment: i.mentorEval.comment || '' } : null,
    mentorWaived: i.mentorWaived ? { reason: i.mentorWaived.reason, at: i.mentorWaived.at } : null, supervisor: shares(i.supervisorEval), suggestion: R.suggestion(i, svc.config().passPercent),
    passPercent: svc.config().passPercent,
  });

  const caseIntern = async (c) => {
    const i = (c && recordAtStart(db, c.id)) || await svc.internOf(((c && c.payload) || {}).internshipId);
    return i && i.caseId === c.id ? i : null;
  };

  async function readApplication(user, given, cur) {
    const fields = {};
    const out = { placementId: null, companyId: null, proposed: null };
    if (given.placementId !== undefined && given.placementId !== null && given.placementId !== '') {
      const p = await svc.placementOf(given.placementId);
      if (!p || p.status === 'draft') throw svc.invalid({ placementId: 'invalid' });
      const again = Boolean(cur) && cur.status === 'returned' && cur.placementId === p.id;
      if (!again && !svc.applyOpen(p)) throw svc.fail(409, 'apply_closed');
      if (!svc.eligibleFor(user, p)) throw svc.fail(409, 'not_eligible');
      if ((p.taken || 0) >= p.seats) throw svc.fail(409, 'seats_full');
      const c = await db.getInternCompany(p.companyId);
      if (!c || c.status !== 'active') throw svc.fail(409, 'apply_closed');
      Object.assign(out, { placementId: p.id, companyId: c.id, termId: p.termId, kind: p.kind, fromDate: p.fromDate, toDate: p.toDate });
      out.role = svc.text(given.role, 160) || svc.text(languages.pick(p.title, languages.forUser(user, svc.settings), svc.settings), 160);
      out.mentor = svc.readContact(given.mentor, fields, 'mentor', { title: true });
    } else {
      const comp = given.company && typeof given.company === 'object' && !Array.isArray(given.company) ? given.company : null;
      if (!comp) fields.company = 'required';
      else if (comp.id !== undefined) {
        const c = await svc.companyOf(comp.id);
        const mineProposed = c && c.status === 'proposed' && c.proposedBy === user.id && cur && cur.companyId === c.id;
        if (!c || (c.status !== 'active' && !mineProposed)) fields['company.id'] = 'invalid';
        else out.companyId = c.id;
      } else out.proposed = svc.readCompany(comp, fields, 'company');
      out.termId = given.termId;
      if (typeof out.termId !== 'string' || !(await svc.termById(out.termId))) fields.termId = 'invalid';
      out.kind = given.kind;
      if (!R.KINDS.includes(out.kind)) fields.kind = 'invalid';
      out.fromDate = given.fromDate;
      out.toDate = given.toDate;
      if (!R.validDate(out.fromDate)) fields.fromDate = 'invalid';
      if (!R.validDate(out.toDate)) fields.toDate = 'invalid';
      if (!fields.fromDate && !fields.toDate) {
        if (out.toDate < out.fromDate) fields.toDate = 'before_start';
        else if (R.tooLong(out.fromDate, out.toDate)) fields.toDate = 'too_long';
      }
      out.role = svc.text(given.role, 160);
      if (!out.role) fields.role = 'required';
      out.mentor = svc.readContact(given.mentor, fields, 'mentor', { nameRequired: true, title: true });
    }
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return out;
  }

  async function companyFor(user, x, cur) {
    if (!x.proposed) return x.companyId;
    const old = cur && cur.companyId ? await db.getInternCompany(cur.companyId) : null;
    if (old && old.status === 'proposed' && old.proposedBy === user.id) {
      const saved = await svc.saveCompany({ ...old, ...x.proposed, updatedBy: user.id }, old.version);
      return saved.id;
    }
    const saved = await svc.saveCompany({ ...x.proposed, status: 'proposed', proposedBy: user.id, createdBy: user.id, updatedBy: user.id }, 0);
    return saved.id;
  }

  async function viewOwn(i) {
    const [company, supervisor] = await Promise.all([db.getInternCompany(i.companyId), i.supervisorId ? db.findUserById(i.supervisorId) : null]);
    return svc.ownView(i, { company, supervisor });
  }
  svc.viewOwn = viewOwn;

  const holding = async (user, termId, exceptId = null) => (await db.listInternships({ studentId: user.id, termId, status: R.HOLDING, limit: 2 })).some((x) => x.id !== exceptId);

  svc.createApplication = async (user, body) => {
    if (!svc.rights.student(user)) throw svc.fail(404, 'not_found');
    const given = svc.bodyOf(body);
    const idem = svc.idemOf(given);
    const [hit] = await db.listInternships({ idemKey: idem.key, limit: 1 });
    if (svc.idemHit(hit, idem.hash, user.id, (i) => i.studentId)) return { internship: await viewOwn(hit) };
    const x = await readApplication(user, given, null);
    if (await holding(user, x.termId)) throw svc.fail(409, 'already_placed');
    if ((await db.countInternships({ studentId: user.id, status: 'draft' })) >= MAX_DRAFTS) throw svc.fail(409, 'too_many');
    const companyId = await companyFor(user, x, null);
    let saved;
    try {
      saved = await svc.saveIntern({
        id: `int_${crypto.randomUUID()}`, studentId: user.id, unitId: user.orgUnitId && access.tree().byId.has(user.orgUnitId) ? user.orgUnitId : access.tree().rootId,
        placementId: x.placementId, companyId, termId: x.termId, kind: x.kind, fromDate: x.fromDate, toDate: x.toDate, role: x.role, status: 'draft', mentor: x.mentor, criteria: [],
        idemKey: idem.key, idemHash: idem.hash,
      }, 0);
    } catch (err) {
      if (x.proposed) await svc.retireProposed({ companyId });
      if (err && err.code === 'idempotency_mismatch') {
        const [first] = await db.listInternships({ idemKey: idem.key, limit: 1 });
        if (svc.idemHit(first, idem.hash, user.id, (i) => i.studentId)) return { internship: await viewOwn(first) };
      }
      throw err;
    }
    svc.forget(user.id);
    return { internship: await viewOwn(saved) };
  };

  const ownOr404 = async (user, id) => {
    const i = await svc.internOf(id);
    if (!i || !svc.rights.own(user, i)) throw svc.fail(404, 'not_found');
    return i;
  };
  svc.ownOr404 = ownOr404;

  svc.updateApplication = async (user, id, body) => {
    const i = await ownOr404(user, id);
    const given = svc.bodyOf(body);
    if (svc.versionOf(given) !== i.version || !EDITABLE.includes(i.status)) throw svc.fail(409, 'internship_changed');
    const x = await readApplication(user, given, i);
    if (await holding(user, x.termId, i.id)) throw svc.fail(409, 'already_placed');
    const companyId = await companyFor(user, x, i);
    const saved = await svc.saveIntern({ ...i, placementId: x.placementId, companyId, termId: x.termId, kind: x.kind, fromDate: x.fromDate, toDate: x.toDate, role: x.role, mentor: x.mentor }, i.version);
    if (i.companyId !== companyId) await svc.retireProposed(i);
    return { internship: await viewOwn(saved) };
  };

  async function advisorOf(user) {
    if (!svc.config().advisorStep) return [];
    const fresh = await db.findUserById(user.id);
    if (!fresh || !fresh.advisorId || fresh.advisorRecords !== fresh.advisorId) return [];
    const advisor = await db.findUserById(fresh.advisorId);
    return advisor && svc.rights.advises(advisor, fresh) ? [advisor.id] : [];
  }

  svc.submitApplication = async (user, id, body) => {
    const i = await ownOr404(user, id);
    const given = svc.bodyOf(body);
    if (svc.versionOf(given) !== i.version || !EDITABLE.includes(i.status)) throw svc.fail(409, 'internship_changed');
    if (i.placementId) {
      const p = await svc.placementOf(i.placementId);
      const again = i.status === 'returned' && Boolean(i.caseId) && Boolean(p) && p.status !== 'draft';
      if (!p || (!again && !svc.applyOpen(p))) throw svc.fail(409, 'apply_closed');
      if (!svc.eligibleFor(user, p)) throw svc.fail(409, 'not_eligible');
      if ((p.taken || 0) >= p.seats) throw svc.fail(409, 'seats_full');
    }
    const company = await db.getInternCompany(i.companyId);
    if (!company) throw svc.fail(409, 'internship_changed');
    if (company.status === 'inactive') throw svc.fail(409, 'company_inactive');
    const e = svc.requireEngine();
    const context = { advisor: await advisorOf(user) };
    const returned = i.status === 'returned' && i.caseId;
    const caseId = returned ? i.caseId : `wf_${crypto.randomBytes(12).toString('base64url')}`;
    const next = { ...i, status: 'pending', caseId, submittedAt: svc.nowIso(), note: '' };
    const payload = { internshipId: i.id, version: i.version + 1, termId: i.termId, kind: i.kind, fromDate: i.fromDate };
    const saved = await startWithRecord({
      db, step: ['saveInternship', next, { expectedVersion: i.version }], record: { ...next, version: i.version + 1 }, log: svc.log,
      start: (save) => (returned ? e.revise(caseId, { payload, context }, user.id, { save: save && save.update }) : e.start({
        id: caseId, type: svc.TYPE, subjectUserId: user.id, createdBy: user.id, unitId: i.unitId,
        title: { en: `Internship application ${i.termId}`, th: `คำขอฝึกงาน ${i.termId}` }, payload, context, save: save && save.create,
      })),
      undo: (made) => db.saveInternship({ ...made, status: i.status, caseId: i.caseId, submittedAt: i.submittedAt }, { expectedVersion: made.version }).catch(() => {}),
    }).catch((err) => { throw told(err, 'internship_changed'); });
    svc.forget(user.id);
    return { internship: await viewOwn(await db.getInternship(saved.id)), caseId };
  };

  const cancelCase = async (caseId, byId) => {
    const e = svc.flow();
    if (!e || !caseId || typeof db.getCase !== 'function') return;
    try {
      const c = await db.getCase(caseId);
      if (c && ['pending', 'returned'].includes(c.status)) await e.cancel(caseId, byId, { authorised: true });
    } catch (err) {
      svc.log.warn(`[internships] could not cancel the approval case ${caseId}: ${err.message}`);
    }
  };
  svc.cancelCase = cancelCase;

  svc.withdrawApplication = async (user, id, body) => {
    const i = await ownOr404(user, id);
    if (svc.versionOf(svc.bodyOf(body)) !== i.version || !WITHDRAWABLE.includes(i.status)) throw svc.fail(409, 'internship_changed');
    const e = i.status !== 'draft' && i.caseId ? svc.flow() : null;
    if (e) {
      try {
        await e.cancel(i.caseId, user.id, { authorised: true });
      } catch (err) {
        if (err && err.status === 409) throw svc.fail(409, 'internship_changed');
        if (!err || err.status !== 404) throw err;
      }
    }
    let saved = i.status === 'draft' ? await svc.saveIntern({ ...i, status: 'withdrawn' }, i.version) : await db.getInternship(i.id);
    if (saved && WITHDRAWABLE.includes(saved.status)) {
      try {
        saved = await db.saveInternship({ ...saved, status: 'withdrawn' }, { expectedVersion: saved.version });
      } catch (err) {
        if (!svc.conflict(err)) throw err;
        saved = await db.getInternship(i.id);
      }
    }
    if (!saved || saved.status !== 'withdrawn') throw svc.fail(409, 'internship_changed');
    await svc.retireProposed(saved);
    svc.forget(user.id);
    return { internship: await viewOwn(saved) };
  };

  svc.retireProposed = async (i) => {
    const c = await db.getInternCompany(i.companyId);
    if (!c || c.status !== 'proposed') return;
    const users = await db.countInternships({ companyId: c.id, status: ['draft', ...R.HOLDING, 'done'] });
    if (users > 0) return;
    await db.saveInternCompany({ ...c, status: 'inactive', registrationNo: '' }, { expectedVersion: c.version }).catch(() => {});
  };

  svc.me = async (user, query) => {
    if (!svc.rights.student(user)) throw svc.fail(404, 'not_found');
    const { limit, offset } = svc.pageOf(query);
    const [list, total] = await Promise.all([db.listInternships({ studentId: user.id, limit, offset }), db.countInternships({ studentId: user.id })]);
    const cs = await svc.companiesOf(list.map((i) => i.companyId));
    const sv = await svc.namesOf(list.map((i) => i.supervisorId));
    const since = R.addDays(svc.today(), -400);
    const terms = (await db.listTerms()).filter((t) => !t.endsOn || t.endsOn >= since).map((t) => ({ id: t.id, name: t.name, startsOn: t.startsOn || null, endsOn: t.endsOn || null }));
    const heldTerms = [...new Set((await db.listInternships({ studentId: user.id, status: R.HOLDING, limit: 50 })).map((i) => i.termId))];
    return { items: list.map((i) => svc.ownView(i, { company: cs.get(i.companyId), supervisor: sv.get(i.supervisorId) || null })), total, terms, heldTerms, logs: svc.config().logs };
  };

  svc.mine = async (user, id) => {
    const i = await ownOr404(user, id);
    const [company, supervisor] = await Promise.all([db.getInternCompany(i.companyId), i.supervisorId ? db.findUserById(i.supervisorId) : null]);
    const logs = svc.config().logs && ['approved', 'done'].includes(i.status) ? await db.listInternLogs({ internshipId: i.id, limit: 60 }) : [];
    return {
      internship: svc.ownView(i, { company, supervisor }), supervisor: supervisor ? { name: supervisor.name || '' } : null,
      company: company && company.status === 'proposed' ? svc.pubCompany(company) : svc.companyRef(company), logs: logs.map(svc.pubLog), weeks: R.weeksOf(i.fromDate, i.toDate),
      evaluations: svc.ownEvaluations(i),
    };
  };

  svc.guard = async (c, { action, user }) => {
    const i = await caseIntern(c);
    if (action === 'cancel') {
      if (!i || !['pending', 'returned'].includes(i.status)) return;
      if (!user || i.studentId !== user.id || !svc.rights.active(user)) throw svc.fail(404, 'not_found');
      return;
    }
    if (!i || i.status !== 'pending' || i.version !== ((c.payload || {}).version)) throw svc.fail(409, 'internship_changed');
    const company = await db.getInternCompany(i.companyId);
    if (!company) throw svc.fail(409, 'internship_changed');
    if (action === 'approve' && company.status === 'inactive') throw svc.fail(409, 'company_inactive');
    if (action === 'approve' && company.status === 'proposed' && company.registrationNo) {
      const [taken] = await db.listInternCompanies({ country: company.country, registrationNo: company.registrationNo, status: ['active', 'inactive'], limit: 1 });
      if (taken) throw svc.fail(409, 'registration_taken');
    }
    if (i.placementId) {
      const p = await svc.placementOf(i.placementId);
      if (!p) throw svc.fail(409, 'internship_changed');
      if (action === 'approve' && (p.taken || 0) >= p.seats) throw svc.fail(409, 'seats_full');
    }
  };

  svc.eligible = async (c, user, step) => {
    if (!svc.rights.active(user) || user.id === c.subjectUserId || user.id === c.createdBy) return false;
    const i = await caseIntern(c);
    if (!i || i.studentId === user.id) return false;
    const advisesNow = async () => svc.rights.advises(user, await db.findUserById(i.studentId));
    const advisorStep = (s) => s.stepId === 'advisor' || (s.approvers || []).some((a) => a && (a.kind === 'advisor' || a.kind === 'context'));
    const rules = Object.fromEntries((c.steps || []).map((s) => [s.stepId, advisorStep(s)
      ? { still: advisesNow, exclude: async () => !(await advisesNow()) }
      : { exclude: async () => !svc.rights.manages(user, i) }]));
    return live.eligible(c, user, step, rules);
  };
  svc.hiddenFrom = (c, user) => live.hiddenFrom(c, user);

  svc.onDecided = async (c) => {
    for (let k = 0; k < 3; k += 1) {
      const i = await caseIntern(c);
      if (!i) return;
      const now = svc.nowIso();
      try {
        if (c.status === 'approved') {
          if (i.status !== 'pending') return;
          try {
            await db.approveInternship({ id: i.id, expectedVersion: i.version, at: now, criteria: svc.config().criteria });
          } catch (err) {
            const note = svc.conflict(err) && { seats_full: 'seats_full', registration: 'registration_taken', company_inactive: 'company_inactive' }[err.field];
            if (!note) throw err;
            const saved = await db.saveInternship({ ...i, status: 'rejected', decidedAt: now, note }, { expectedVersion: i.version });
            await svc.retireProposed(saved);
          }
        } else if (c.status === 'rejected') {
          if (i.status !== 'pending') return;
          const saved = await db.saveInternship({ ...i, status: 'rejected', decidedAt: now, note: svc.text(svc.lastNote(c, 'reject'), 300) }, { expectedVersion: i.version });
          await svc.retireProposed(saved);
        } else if (c.status === 'returned') {
          if (i.status !== 'pending') return;
          await db.saveInternship({ ...i, status: 'returned', decidedAt: now, note: svc.text(svc.lastNote(c, 'return'), 300) }, { expectedVersion: i.version });
        } else if (c.status === 'cancelled') {
          if (!['pending', 'returned'].includes(i.status)) return;
          const saved = await db.saveInternship({ ...i, status: 'withdrawn' }, { expectedVersion: i.version });
          await svc.retireProposed(saved);
        }
        svc.forget(i.studentId);
        return;
      } catch (err) {
        if (!svc.conflict(err)) throw err;
      }
    }
    throw svc.fail(409, 'internship_changed');
  };
};
