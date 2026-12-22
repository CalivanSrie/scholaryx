'use strict';

const R = require('./rules');

module.exports = function office(svc) {
  const { db, access } = svc;

  svc.staffFull = async (i) => {
    const [company, student, supervisor, placement] = await Promise.all([
      db.getInternCompany(i.companyId), db.findUserById(i.studentId), i.supervisorId ? db.findUserById(i.supervisorId) : null, i.placementId ? db.getInternPlacement(i.placementId) : null,
    ]);
    return { ...svc.staffView(i, { company, student, supervisor, placement }), evaluations: svc.staffEvaluations(i) };
  };
  const detail = async (i) => {
    const logs = ['approved', 'done', 'cancelled'].includes(i.status) ? await db.listInternLogs({ internshipId: i.id, limit: 60 }) : [];
    const internship = await svc.staffFull(i);
    return { internship, logs: logs.map(svc.pubLog), weeks: R.weeksOf(i.fromDate, i.toDate), evaluations: internship.evaluations };
  };

  const rows = async (list) => {
    const [cs, people, counts] = await Promise.all([
      svc.companiesOf(list.map((i) => i.companyId)), svc.namesOf(list.flatMap((i) => [i.studentId, i.supervisorId])), db.logCounts({ internshipIds: list.map((i) => i.id) }),
    ]);
    const byId = new Map(counts.map((x) => [x.internshipId, x]));
    return list.map((i) => {
      const s = people.get(i.studentId);
      const v = i.supervisorId ? people.get(i.supervisorId) : null;
      const c = cs.get(i.companyId);
      const n = byId.get(i.id) || { submitted: 0, reviewed: 0, hours: 0 };
      return {
        id: i.id, termId: i.termId, kind: i.kind, status: i.status, version: i.version, unitId: i.unitId, student: { userId: i.studentId, studentId: s ? s.studentId || '' : '', name: s ? s.name || '' : '' },
        company: c ? { id: c.id, name: c.name, status: c.status } : null, role: i.role, fromDate: i.fromDate, toDate: i.toDate, supervisor: v ? { id: v.id, name: v.name || '' } : null,
        logs: { submitted: n.submitted, reviewed: n.reviewed, hours: n.hours }, mentorDone: Boolean(i.mentorEval), mentorWaived: Boolean(i.mentorWaived),
        supervisorDone: Boolean(i.supervisorEval), result: i.result, caseId: i.caseId,
      };
    });
  };

  svc.supervising = async (user, query) => {
    if (!svc.rights.maySupervise(user)) throw svc.fail(403, 'forbidden');
    const { limit, offset } = svc.pageOf(query);
    const status = svc.get(query, 'status');
    const termId = svc.termOf(query);
    const filter = {
      supervisorId: user.id, status: ['approved', 'done'].includes(status) ? status : ['approved', 'done'], ...(termId ? { termId } : {}), q: svc.text(svc.get(query, 'q'), 60),
    };
    const [list, total] = await Promise.all([db.listInternships({ ...filter, limit, offset }), db.countInternships(filter)]);
    return { items: await rows(list), total };
  };

  svc.supervisingOne = async (user, id) => {
    const i = await svc.internOf(id);
    if (!i || !svc.rights.supervises(user, i) || !['approved', 'done', 'cancelled'].includes(i.status)) throw svc.fail(404, 'not_found');
    return detail(i);
  };

  const OFFICE_STATUSES = R.STATUSES.filter((s) => s !== 'draft');

  svc.restamp = async (id) => {
    const e = svc.flow();
    if (!e || typeof e.stamp !== 'function' || typeof db.getCase !== 'function') return;
    for (let k = 0; k < 3; k += 1) {
      const i = await db.getInternship(id);
      const c = i && i.status === 'pending' && i.caseId ? await db.getCase(i.caseId) : null;
      if (!c || c.status !== 'pending' || (c.payload || {}).internshipId !== i.id || (c.payload || {}).version === i.version) return;
      try {
        await e.stamp(c, { ...c.payload, version: i.version });
        return;
      } catch (err) {
        if (!err || err.code !== 'case_changed') {
          svc.log.warn(`[internships] could not update the approval case of ${id}: ${err && err.message}`);
          return;
        }
      }
    }
  };

  svc.office = async (user, query) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const { limit, offset } = svc.pageOf(query);
    const unitIds = svc.unitScope(user, ['internships.manage'], svc.get(query, 'unitId'));
    const termId = svc.termOf(query);
    const status = svc.get(query, 'status');
    const result = svc.get(query, 'result');
    const caseId = svc.get(query, 'case');
    const filter = {
      ...(unitIds ? { unitIds } : {}), ...(termId ? { termId } : {}), status: OFFICE_STATUSES.includes(status) ? status : OFFICE_STATUSES, exceptStudentId: user.id,
      ...(['pass', 'fail', 'none'].includes(result) ? { result } : {}), ...(svc.get(query, 'noSupervisor') === 'true' ? { noSupervisor: true } : {}),
      q: svc.text(svc.get(query, 'q'), 60),
    };
    if (caseId) {
      const c = svc.idOf(caseId) && typeof db.getCase === 'function' ? await db.getCase(caseId) : null;
      const internshipId = c && c.type === svc.TYPE ? String((c.payload || {}).internshipId || '') : '';
      Object.assign(filter, { ids: R.INTERN_ID.test(internshipId) ? [internshipId] : [], status: OFFICE_STATUSES });
    }
    const [list, total, counts] = await Promise.all([db.listInternships({ ...filter, limit, offset }), db.countInternships(filter), db.internshipCounts({ ...(unitIds ? { unitIds } : {}), ...(termId ? { termId } : {}) })]);
    return { items: await rows(list), total, counts };
  };

  const managed = async (user, id, body, statuses) => {
    const i = await svc.internOf(id);
    if (!i || !svc.rights.manages(user, i)) throw svc.fail(404, 'not_found');
    if (svc.versionOf(svc.bodyOf(body)) !== i.version || !statuses.includes(i.status)) throw svc.fail(409, 'internship_changed');
    return i;
  };

  svc.officeOne = async (user, id) => {
    const i = await svc.internOf(id);
    if (!i || i.status === 'draft' || !svc.rights.manages(user, i)) throw svc.fail(404, 'not_found');
    return detail(i);
  };

  svc.setSupervisor = async (user, id, body) => {
    const i = await managed(user, id, body, ['pending', 'returned', 'approved']);
    const supervisorId = svc.bodyOf(body).supervisorId;
    const person = typeof supervisorId === 'string' && supervisorId.length <= 80 ? await db.findUserById(supervisorId) : null;
    if (!person || person.id === i.studentId || !svc.rights.maySupervise(person)) throw svc.fail(400, 'not_a_supervisor');
    const saved = await svc.saveIntern({ ...i, supervisorId: person.id, supervisorAt: svc.nowIso() }, i.version);
    if (saved.status === 'pending') await svc.restamp(saved.id);
    svc.audit({ action: 'internship_supervisor_set', name: i.id }, user);
    svc.forget(person.id);
    if (i.supervisorId) svc.forget(i.supervisorId);
    return { internship: await svc.staffFull(saved) };
  };

  svc.waiveMentor = async (user, id, body) => {
    const i = await managed(user, id, body, ['approved']);
    const reason = svc.bodyOf(body).reason;
    if (!R.WAIVE_REASONS.includes(reason)) throw svc.invalid({ reason: 'invalid' });
    if (i.mentorEval || i.mentorWaived) throw svc.fail(409, 'already_evaluated');
    const saved = await svc.saveIntern({ ...i, mentorWaived: { by: user.id, reason, at: svc.nowIso() }, linkHash: null, linkExpiresAt: null }, i.version);
    svc.audit({ action: 'internship_mentor_waived', name: `${i.id} ${reason}` }, user);
    return { internship: await svc.staffFull(saved) };
  };

  svc.cancelInternship = async (user, id, body) => {
    const i = await managed(user, id, body, ['approved']);
    const reason = svc.text(svc.bodyOf(body).reason, 300);
    if (!reason) throw svc.invalid({ reason: 'required' });
    if (svc.today() > R.addDays(i.fromDate, R.CANCEL_DAYS)) throw svc.fail(409, 'too_late');
    const saved = await svc.saveIntern({ ...i, status: 'cancelled', note: reason, linkHash: null, linkExpiresAt: null, decidedAt: svc.nowIso() }, i.version);
    svc.audit({ action: 'internship_cancelled', name: i.id }, user);
    svc.forget(i.studentId);
    return { internship: await svc.staffFull(saved) };
  };

  svc.correctResult = async (user, id, body) => {
    const i = await managed(user, id, body, ['done']);
    const given = svc.bodyOf(body);
    if (!R.RESULTS.includes(given.result)) throw svc.invalid({ result: 'invalid' });
    const reason = svc.text(given.reason, 300);
    if (!reason) throw svc.invalid({ reason: 'required' });
    if (!i.resultAt || svc.clock() > Date.parse(i.resultAt) + R.CORRECT_DAYS * R.DAY) throw svc.fail(409, 'result_closed');
    const saved = await svc.saveIntern({ ...i, result: given.result, resultBy: user.id, note: reason }, i.version);
    svc.audit({ action: 'internship_result_changed', name: `${i.id} ${given.result}` }, user);
    return { internship: await svc.staffFull(saved) };
  };

  svc.supervisors = async (user, query) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const unitId = svc.get(query, 'unitId');
    if (unitId && (!access.tree().byId.has(unitId) || !svc.rights.managesUnit(user, unitId))) throw svc.fail(404, 'not_found');
    const q = svc.text(svc.get(query, 'q'), 60);
    const roleIds = access.roles().filter((r) => (r.permissions || []).includes('internships.supervise')).map((r) => r.id);
    const scope = unitId ? { roleScopeUnitIds: access.tree().ancestors(unitId) } : {};
    const out = new Map();
    for (const roleId of roleIds) {
      for (const u of await db.listUsers({ roleId, q, active: true, limit: 200, ...scope })) {
        if (!out.has(u.id) && svc.rights.maySupervise(u) && (!unitId || access.can(u, 'internships.supervise', { unitId }))) out.set(u.id, { id: u.id, name: u.name || '' });
        if (out.size >= 20) break;
      }
      if (out.size >= 20) break;
    }
    return { items: [...out.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 20) };
  };

  svc.report = async (user, query) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const unitIds = svc.unitScope(user, ['internships.manage'], svc.get(query, 'unitId'));
    const termId = svc.termOf(query);
    const list = await db.internshipCounts({ ...(unitIds ? { unitIds } : {}), ...(termId ? { termId } : {}) });
    return { rows: list.map((r) => ({ ...r, unit: svc.unitName(r.unitId) })) };
  };
};
