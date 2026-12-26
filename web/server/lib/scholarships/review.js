'use strict';

const crypto = require('node:crypto');
const R = require('./rules');

const LOCKING = ['submitted', 'returned', 'awarded', 'not_awarded'];
const SEEN_BY_COMMITTEE = ['submitted', 'returned', 'awarded', 'not_awarded'];
const OFFICE_STATUSES = ['submitted', 'returned', 'awarded', 'not_awarded', 'withdrawn'];
const SYNC_INLINE = 50;
const SYNC_PAGE = 200;
const SYNC_RUN = 2000;
const SYNC_TRIES = 3;

module.exports = function review(svc) {
  const { db, access } = svc;

  const committeeError = async (call) => {
    if (!call.committeeIds.length || call.minReviews > call.committeeIds.length) return 'committee_not_allowed';
    const people = await svc.namesOf(call.committeeIds);
    for (const id of call.committeeIds) {
      const u = people.get(id);
      if (!u || !svc.rights.mayReview(u, call.unitId) || !svc.rights.active(u)) return 'committee_not_allowed';
    }
    return null;
  };

  svc.officeCall = (call, extra = {}) => ({
    ...svc.pubCall(call), eligibility: { ...call.eligibility }, documents: call.documents, committeeIds: call.committeeIds, minReviews: call.minReviews, advisorStep: call.advisorStep,
    unitId: call.unitId, unit: svc.unitName(call.unitId), version: call.version, createdAt: call.createdAt, updatedAt: call.updatedAt, ...extra,
  });

  const mustManage = (user, call) => {
    if (!call || !svc.rights.manages(user, call)) throw svc.fail(404, 'not_found');
  };

  const committeeCalls = async (user, query) => {
    const status = svc.get(query, 'status');
    if (status && !['open', 'closed'].includes(status)) throw svc.invalid({ status: 'invalid' });
    const { limit, offset } = svc.pageOf(query);
    const list = (await db.listScholarshipCalls({ committeeId: user.id, status: status || ['open', 'closed'], limit: 500 })).filter((c) => svc.rights.reviews(user, c));
    return { items: list.slice(offset, offset + limit).map((c) => svc.pubCall(c)), total: list.length, committee: true };
  };

  svc.officeCalls = async (user, query) => {
    if (svc.get(query, 'committee') === '1') {
      if (!svc.rights.reviewsAny(user)) throw svc.fail(403, 'forbidden');
      return committeeCalls(user, query);
    }
    if (!svc.rights.managesAny(user) && svc.rights.reviewsAny(user)) return committeeCalls(user, query);
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const unitId = svc.get(query, 'unitId');
    if (unitId && !svc.idOf(unitId)) throw svc.fail(404, 'not_found');
    const unitIds = svc.unitScope(user, ['scholarships.manage'], unitId);
    const status = svc.get(query, 'status');
    if (status && !R.CALL_STATUSES.includes(status)) throw svc.invalid({ status: 'invalid' });
    const { limit, offset } = svc.pageOf(query);
    const filter = { ...(unitIds ? { unitIds } : {}), ...(status ? { status } : {}), ...(svc.get(query, 'q') ? { q: svc.text(svc.get(query, 'q'), 60) } : {}) };
    const [list, total] = await Promise.all([db.listScholarshipCalls({ ...filter, limit, offset }), db.countScholarshipCalls(filter)]);
    const scope = svc.scopeOf(user, ['scholarships.manage']);
    const tree = access.tree();
    const units = tree.list.filter((u) => u.active !== false && (scope === null || scope.includes(u.id))).slice(0, 500).map((u) => ({ id: u.id, name: u.name, kind: u.kind }));
    const terms = typeof db.listTerms === 'function' ? (await db.listTerms()).slice(-20).map((x) => ({ id: x.id, name: x.name })) : [];
    const names = await svc.namesOf(list.flatMap((c) => c.committeeIds));
    const committeeOf = (c) => Object.fromEntries(c.committeeIds.map((id) => [id, (names.get(id) || {}).name || '']));
    return { items: list.map((c) => svc.officeCall(c, { committee: committeeOf(c) })), total, units, terms, gpax: svc.gradesOn(), files: Boolean(svc.files && svc.hasKey()), currency: svc.currency(), minReviews: svc.config().minReviews };
  };

  const fieldsOr400 = (fields) => {
    if (Object.keys(fields).length) throw svc.invalid(fields);
  };

  svc.createCall = async (user, body) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const given = svc.bodyOf(body, [...R.CALL_KEYS, 'idemKey']);
    const idem = svc.idemOf(given);
    const [seen] = await db.listScholarshipCalls({ idemKey: idem.key, limit: 1 });
    const replay = (seen) => {
      if (seen.createdBy !== user.id || seen.idemHash !== idem.hash) throw svc.fail(409, 'idempotency_mismatch');
      if (!svc.rights.managesUnit(user, seen.unitId)) throw svc.fail(404, 'not_found');
      return { call: svc.officeCall(seen) };
    };
    if (seen) return replay(seen);
    const { fields, call } = R.readCall({ minReviews: svc.config().minReviews, ...given }, { tree: access.tree(), currency: svc.currency() });
    fieldsOr400(fields);
    if (!svc.rights.managesUnit(user, call.unitId)) throw svc.fail(404, 'not_found');
    if (call.eligibility.minGpax !== null && !svc.gradesOn()) throw svc.invalid({ 'eligibility.minGpax': 'not_offered' });
    if (call.committeeIds.length && (await committeeError(call))) throw svc.fail(400, 'committee_not_allowed');
    const now = svc.nowIso();
    try {
      const saved = await db.saveScholarshipCall({
        ...call, id: `sc_${crypto.randomUUID()}`, status: 'draft', announcedOn: null, announcedAt: null, closedAt: null, idemKey: idem.key, idemHash: idem.hash,
        createdBy: user.id, createdAt: now, updatedBy: user.id,
      }, { expectedVersion: 0 });
      svc.audit({ action: 'scholarship_call_saved', name: `${saved.id} ${saved.code}` }, user);
      return { call: svc.officeCall(saved) };
    } catch (err) {
      if (svc.conflict(err) && err.field === 'idem') {
        const [again] = await db.listScholarshipCalls({ idemKey: idem.key, limit: 1 });
        if (again) return replay(again);
        throw svc.fail(409, 'idempotency_mismatch');
      }
      if (svc.conflict(err) && err.field === 'code') {
        const [again] = await db.listScholarshipCalls({ idemKey: idem.key, limit: 1 });
        if (again) return replay(again);
        throw svc.fail(409, 'code_taken');
      }
      throw err;
    }
  };

  const used = async (call) => (await db.countScholarshipApplications({ callId: call.id, status: LOCKING })) > 0
    || (await db.countScholarshipAwards({ callId: call.id })) > 0;

  svc.updateCall = async (user, id, body) => {
    const given = svc.bodyOf(body, [...R.CALL_KEYS.filter((k) => k !== 'unitId'), 'version']);
    const cur = await svc.callOf(id);
    mustManage(user, cur);
    if (svc.versionOf(given) !== cur.version || ['announced', 'cancelled'].includes(cur.status)) throw svc.fail(409, 'call_changed');
    const { version, ...rest } = given;
    const { fields, call } = R.readCall(rest, { current: cur, tree: access.tree(), currency: cur.currency });
    fieldsOr400(fields);
    if (rest.eligibility !== undefined && call.eligibility.minGpax !== null && cur.eligibility.minGpax !== call.eligibility.minGpax && !svc.gradesOn()) {
      throw svc.invalid({ 'eligibility.minGpax': 'not_offered' });
    }
    if (cur.status !== 'draft' && (await used(cur))) {
      if (R.lockedChanged(cur, call) || call.closesOn < cur.closesOn) throw svc.fail(409, 'call_locked');
    }
    const membersChanged = JSON.stringify(call.committeeIds) !== JSON.stringify(cur.committeeIds);
    const committeeChanged = membersChanged || call.minReviews !== cur.minReviews;
    if (committeeChanged && (cur.status !== 'draft' || call.committeeIds.length) && (await committeeError(call))) throw svc.fail(400, 'committee_not_allowed');
    try {
      const saved = await db.saveScholarshipCall({ ...cur, ...call, updatedBy: user.id }, { expectedVersion: cur.version });
      svc.audit({ action: 'scholarship_call_saved', name: `${saved.id} ${saved.code}` }, user);
      svc.forgetCalls();
      if (membersChanged && saved.status !== 'draft') {
        syncQueue.set(saved.id, { offset: 0, tries: 0 });
        await syncStep(saved.id, SYNC_INLINE);
      }
      return { call: svc.officeCall(saved) };
    } catch (err) {
      if (svc.conflict(err) && err.field === 'code') throw svc.fail(409, 'code_taken');
      if (svc.conflict(err)) throw svc.fail(409, 'call_changed');
      throw err;
    }
  };

  const syncQueue = new Map();
  let swept = false;

  const syncStep = async (callId, budget) => {
    const e = svc.flow();
    const entry = syncQueue.get(callId);
    if (!entry) return 0;
    if (!e || typeof e.refresh !== 'function') {
      syncQueue.delete(callId);
      return 0;
    }
    let used = 0;
    while (used < budget) {
      const call = await db.getScholarshipCall(callId);
      if (!call || !['open', 'closed'].includes(call.status)) {
        syncQueue.delete(callId);
        return used;
      }
      const limit = Math.min(SYNC_PAGE, budget - used);
      const list = await db.listScholarshipApplications({ callId, limit, offset: entry.offset });
      let failed = false;
      for (const a of list) {
        if (!a.caseId || a.status !== 'submitted') continue;
        try {
          await e.refresh(a.caseId, { context: { committee: [...call.committeeIds] }, finish: ['committee'] });
        } catch (err) {
          failed = true;
          svc.log.warn(`[scholarships] could not move the case of ${a.id} to the new committee: ${err.code || err.message}`);
        }
      }
      used += Math.max(1, list.length);
      if (failed && entry.tries + 1 < SYNC_TRIES) {
        entry.tries += 1;
        return used;
      }
      entry.tries = 0;
      entry.offset += list.length;
      if (list.length < limit) {
        if (syncQueue.get(callId) === entry) syncQueue.delete(callId);
        return used;
      }
    }
    return used;
  };

  svc.syncCommittee = async (callOrId) => {
    const id = typeof callOrId === 'string' ? callOrId : callOrId && callOrId.id;
    if (!id) return 0;
    syncQueue.set(id, { offset: 0, tries: 0 });
    let total = 0;
    while (syncQueue.has(id)) {
      const n = await syncStep(id, SYNC_RUN);
      total += n;
      if (!n) break;
    }
    return total;
  };

  svc.syncCommittees = async () => {
    if (!swept) {
      swept = true;
      for (let offset = 0; offset < 100000; offset += 500) {
        const list = await db.listScholarshipCalls({ status: ['open', 'closed'], limit: 500, offset });
        for (const c of list) if (!syncQueue.has(c.id)) syncQueue.set(c.id, { offset: 0, tries: 0 });
        if (list.length < 500) break;
      }
    }
    let budget = SYNC_RUN;
    for (const id of [...syncQueue.keys()]) {
      if (budget <= 0) break;
      budget -= await syncStep(id, budget);
    }
    return { pending: syncQueue.size };
  };

  const closeCaseOf = async (e, c, studentId, by) => {
    if (by) {
      try {
        await e.cancel(c.id, by, { authorised: true });
        return;
      } catch (err) {
        if (err.code !== 'not_found') throw err;
      }
    }
    await e.cancel(c.id, studentId, { authorised: true, inactiveSubject: true });
  };

  const withdrawOf = async (callIds, passes, by = null) => {
    const e = svc.flow();
    let n = 0;
    for (let pass = 0; pass < passes; pass += 1) {
      const list = await db.listScholarshipApplications({ callIds, status: ['draft', 'submitted', 'returned'], limit: 200 });
      let moved = 0;
      for (const a of list) {
        const c = a.caseId && e && typeof db.getCase === 'function' ? await db.getCase(a.caseId) : null;
        try {
          if (c && ['pending', 'returned'].includes(c.status)) await closeCaseOf(e, c, a.studentId, by);
          const now = await db.getScholarshipApplication(a.id);
          if (now && ['draft', 'submitted', 'returned'].includes(now.status)) await db.saveScholarshipApplication({ ...now, reviews: undefined, status: 'withdrawn', decidedAt: svc.nowIso() }, { expectedVersion: now.version });
          moved += 1;
        } catch (err) {
          if (!svc.conflict(err)) svc.log.warn(`[scholarships] could not close the application ${a.id}: ${err.code || err.message}`);
        }
      }
      n += moved;
      if (list.length < 200 || !moved) break;
    }
    return n;
  };

  const setStatus = async (user, cur, status, patch = {}) => {
    try {
      const saved = await db.saveScholarshipCall({ ...cur, ...patch, status, updatedBy: user ? user.id : 'system' }, { expectedVersion: cur.version });
      svc.audit({ action: 'scholarship_call_status', name: `${saved.id} ${saved.code}: ${status}` }, user);
      svc.forgetCalls();
      return saved;
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, err.field === 'has_awards' ? 'has_awards' : 'call_changed');
      throw err;
    }
  };
  svc.setCallStatus = setStatus;

  const mayEnd = async (cur, action) => {
    if (action === 'announce') {
      if (!['open', 'closed'].includes(cur.status)) throw svc.fail(409, 'call_changed');
      if (await db.countScholarshipApplications({ callId: cur.id, status: ['submitted', 'returned'] })) throw svc.fail(409, 'still_pending');
      return;
    }
    if (['announced', 'cancelled'].includes(cur.status)) throw svc.fail(409, 'call_changed');
    if (await db.countScholarshipAwards({ callId: cur.id, status: 'active' })) throw svc.fail(409, 'has_awards');
  };

  const endCounts = async (user, cur, action) => {
    const mine = { callId: cur.id, excludeStudentId: user.id };
    const [applications, awards] = await Promise.all([
      db.countScholarshipApplications({ ...mine, status: action === 'announce' ? ['awarded', 'not_awarded'] : ['draft', 'submitted', 'returned'] }),
      db.countScholarshipAwards({ ...mine, status: 'active' }),
    ]);
    return { applications, awards };
  };

  svc.confirmedAction = async (user, id, action, body) => {
    if (!['announce', 'cancel'].includes(action)) return svc.callAction(user, id, action, body);
    const { confirm, ...given } = svc.bodyOf(body, ['version', 'confirm']);
    if (confirm !== undefined && !(R.isPlain(confirm) && Number.isInteger(confirm.applications) && Number.isInteger(confirm.awards))) throw svc.invalid({ confirm: 'invalid' });
    const cur = await svc.callOf(id);
    mustManage(user, cur);
    if (svc.versionOf(given) !== cur.version) throw svc.fail(409, 'call_changed');
    await mayEnd(cur, action);
    const counts = await endCounts(user, cur, action);
    if (!confirm || confirm.applications !== counts.applications || confirm.awards !== counts.awards) {
      throw svc.fail(409, 'confirm_needed', { ...counts, openUntil: cur.status === 'open' && cur.closesOn >= svc.today() ? cur.closesOn : null });
    }
    return svc.callAction(user, id, action, given);
  };

  svc.callAction = async (user, id, action, body) => {
    const given = svc.bodyOf(body, ['version']);
    const cur = await svc.callOf(id);
    mustManage(user, cur);
    if (svc.versionOf(given) !== cur.version) throw svc.fail(409, 'call_changed');
    if (action === 'publish') {
      if (cur.status !== 'draft') throw svc.fail(409, 'call_changed');
      if (cur.closesOn < svc.today()) throw svc.invalid({ closesOn: 'invalid' });
      if (await committeeError(cur)) throw svc.fail(400, 'committee_not_allowed');
      if (!svc.callOpenForFiles(cur)) throw svc.fail(409, 'check_unavailable');
      if (cur.eligibility.minGpax !== null && !svc.gradesOn()) throw svc.fail(409, 'check_unavailable');
      return { call: svc.officeCall(await setStatus(user, cur, 'open')) };
    }
    if (action === 'announce') {
      await mayEnd(cur, action);
      const saved = await setStatus(user, cur, 'announced', { announcedOn: svc.today(), announcedAt: svc.nowIso(), closedAt: cur.closedAt || svc.nowIso() });
      try {
        await svc.payAnnounced({ callId: saved.id });
      } catch (err) {
        svc.log.warn(`[scholarships] the awards of ${saved.code} are deducted by the hourly job: ${err.code || err.message}`);
      }
      return { call: svc.officeCall(saved) };
    }
    if (action === 'cancel') {
      await mayEnd(cur, action);
      const saved = await setStatus(user, cur, 'cancelled', { closedAt: svc.nowIso() });
      await withdrawOf([saved.id], 1, user.id);
      return { call: svc.officeCall(saved) };
    }
    throw svc.fail(404, 'not_found');
  };

  const officeView = async (user, call) => {
    if (!call) return null;
    const manager = svc.rights.manages(user, call);
    const awarder = svc.rights.awards(user, call);
    const member = svc.rights.reviews(user, call) && ['open', 'closed', 'announced'].includes(call.status);
    return manager || awarder || member ? { manager, awarder, member, full: manager || awarder } : null;
  };

  const meanOf = (reviews) => (reviews.length ? Math.round((reviews.reduce((s, r) => s + r.score, 0) * 100) / reviews.length) / 100 : null);

  svc.callApplications = async (user, id, query) => {
    const call = await svc.callOf(id);
    const view = await officeView(user, call);
    if (!view) throw svc.fail(404, 'not_found');
    const allowed = view.full ? OFFICE_STATUSES : SEEN_BY_COMMITTEE;
    const status = svc.get(query, 'status');
    if (status && !allowed.includes(status)) throw svc.invalid({ status: 'invalid' });
    const { limit, offset } = svc.pageOf(query);
    const q = svc.text(svc.get(query, 'q'), 60);
    const filter = { callId: call.id, status: status || allowed, excludeStudentId: user.id, ...(q ? { q } : {}) };
    const [list, total] = await Promise.all([db.listScholarshipApplications({ ...filter, limit, offset }), db.countScholarshipApplications(filter)]);
    const users = await svc.namesOf(list.map((a) => a.studentId));
    return {
      items: list.filter((a) => a.studentId !== user.id).map((a) => {
        const u = users.get(a.studentId);
        const mine = a.reviews.find((r) => r.by === user.id);
        return {
          id: a.id, student: { userId: a.studentId, studentId: u ? u.studentId || '' : '', name: u ? u.name || '' : '', unit: svc.unitName(a.unitId) }, status: svc.endedByCall(a, call) ? 'cancelled' : a.status,
          submittedAt: a.submittedAt, caseId: a.caseId, reviews: a.reviews.length, ...(view.full ? { meanScore: meanOf(a.reviews) } : {}), ...(view.member ? { myScore: mine ? mine.score : null } : {}),
        };
      }),
      total,
      call: svc.officeCall(call),
      can: { manage: view.manager, award: view.awarder, review: view.member },
    };
  };

  const appInView = async (user, id) => {
    const a = await svc.appOf(id);
    const call = a ? await db.getScholarshipCall(a.callId) : null;
    const view = a && a.studentId !== user.id ? await officeView(user, call) : null;
    if (!view || a.status === 'draft' || (!view.full && !SEEN_BY_COMMITTEE.includes(a.status))) throw svc.fail(404, 'not_found');
    return { a, call, view };
  };

  svc.officeApplication = async (user, id) => {
    const { a, call, view } = await appInView(user, id);
    const student = await db.findUserById(a.studentId);
    const reviewers = view.full ? await svc.namesOf(a.reviews.map((r) => r.by)) : new Map();
    const reviews = a.reviews.filter((r) => view.full || r.by === user.id).map((r) => ({
      by: { id: r.by, name: view.full ? ((reviewers.get(r.by) || {}).name || '') : '' }, score: r.score, note: svc.unsealed(r.note, 'note'), at: r.at, mine: r.by === user.id,
    }));
    let gpax;
    if (view.member && call.eligibility.showGpax && a.shareGpax && student) {
      gpax = await svc.gpaxOf(student);
      if (gpax !== null && typeof db.addGradeView === 'function') await db.addGradeView({ studentId: student.id, viewerId: user.id, what: 'scholarship' });
    }
    const docName = new Map(call.documents.map((d) => [d.key, d.name]));
    return {
      application: {
        id: a.id, callId: a.callId, status: svc.endedByCall(a, call) ? 'cancelled' : a.status, submittedAt: a.submittedAt, decidedAt: a.decidedAt, caseId: a.caseId, version: a.version, shareGpax: a.shareGpax,
        statement: svc.unsealed(a.sealed, 'statement'), documents: a.documents.map((d) => ({ key: d.key, fileId: d.fileId, name: docName.get(d.key) || null })),
        student: student ? { userId: student.id, studentId: student.studentId || '', name: student.name || '', unit: svc.unitName(a.unitId) } : null,
      },
      call: { id: call.id, code: call.code, name: call.name, minReviews: call.minReviews, status: call.status },
      reviews,
      ...(gpax !== undefined ? { gpax } : {}),
      can: { review: view.member && await svc.committeeActive(a), manage: view.manager, award: view.awarder },
    };
  };

  svc.officeFile = async (user, id, fileId) => {
    const { a } = await appInView(user, id);
    const doc = a.documents.find((d) => d.fileId === fileId);
    if (!doc || !svc.files) throw svc.fail(404, 'not_found');
    const file = await svc.files.read(a.studentId, fileId, doc.key);
    if (!file) throw svc.fail(404, 'not_found');
    return file;
  };

  svc.committeeActive = async (a) => {
    if (a.status !== 'submitted' || !a.caseId || typeof db.getCase !== 'function') return false;
    const c = await db.getCase(a.caseId);
    return Boolean(c) && c.status === 'pending' && (c.steps || []).some((s) => s.stepId === 'committee' && s.status === 'active');
  };

  svc.review = async (user, id, body) => {
    const given = svc.bodyOf(body, ['version', 'score', 'note']);
    const a = await svc.appOf(id);
    const call = a ? await db.getScholarshipCall(a.callId) : null;
    if (!a || !call || !svc.rights.reviews(user, call, a) || a.status === 'draft') throw svc.fail(404, 'not_found');
    const version = svc.versionOf(given);
    const fields = {};
    if (!Number.isInteger(given.score) || given.score < 0 || given.score > 100) fields.score = 'invalid';
    if (given.note !== undefined && (typeof given.note !== 'string' || Array.from(given.note).length > R.NOTE_MAX)) fields.note = 'invalid';
    if (Object.keys(fields).length) throw svc.invalid(fields);
    if (version !== a.version) throw svc.fail(409, 'application_changed');
    if (!(await svc.committeeActive(a))) throw svc.fail(409, 'review_closed');
    const note = svc.longText(given.note || '', R.NOTE_MAX);
    const row = { by: user.id, score: given.score, note: note ? svc.seal({ note }) : '', at: svc.nowIso() };
    try {
      const saved = await db.saveScholarshipReview({ id: a.id, expectedVersion: a.version, review: row, members: [...call.committeeIds] });
      return { application: { id: saved.id, version: saved.version, reviews: saved.reviews.length, myScore: given.score } };
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'application_changed');
      throw err;
    }
  };

  svc.reviewers = async (user, query) => {
    const unitId = svc.get(query, 'unitId');
    if (!unitId || !access.tree().byId.has(unitId) || !svc.rights.managesUnit(user, unitId)) throw svc.fail(404, 'not_found');
    const q = svc.text(svc.get(query, 'q'), 60);
    const roleIds = access.roles().filter((r) => (r.permissions || []).includes('scholarships.review')).map((r) => r.id);
    const out = new Map();
    for (const roleId of roleIds) {
      for (const u of await db.listUsers({ roleId, roleScopeUnitIds: svc.rights.chainOf(unitId), q, active: true, limit: 200 })) {
        if (!out.has(u.id) && svc.rights.active(u) && svc.rights.mayReview(u, unitId)) out.set(u.id, { id: u.id, name: u.name || '' });
        if (out.size >= 20) break;
      }
      if (out.size >= 20) break;
    }
    return { items: [...out.values()].sort((x, y) => x.name.localeCompare(y.name)).slice(0, 20) };
  };

  svc.report = async (user, query) => {
    if (!svc.rights.managesAny(user)) throw svc.fail(403, 'forbidden');
    const unitId = svc.get(query, 'unitId');
    if (unitId && !svc.idOf(unitId)) throw svc.fail(404, 'not_found');
    const unitIds = svc.unitScope(user, ['scholarships.manage'], unitId);
    const { limit, offset } = svc.pageOf(query);
    const scope = unitIds ? { unitIds } : {};
    const [list, total] = await Promise.all([db.listScholarshipCalls({ ...scope, limit, offset }), db.countScholarshipCalls(scope)]);
    const calls = new Map(list.map((c) => [c.id, c]));
    const rows = list.length ? await db.scholarshipCounts({ ...scope, callIds: list.map((c) => c.id), excludeStudentId: user.id }) : [];
    const per = new Map();
    for (const r of rows) {
      if (r.status === 'draft') continue;
      const call = calls.get(r.callId) || {};
      const row = per.get(r.callId) || { callId: r.callId, code: call.code || '', name: call.name || null, currency: call.currency || svc.currency(), count: 0, statuses: {}, awards: r.awards, awardedSatang: r.awardedSatang };
      row.count += r.count;
      row.statuses[r.status] = r.count;
      per.set(r.callId, row);
    }
    return { rows: list.filter((c) => per.has(c.id)).map((c) => per.get(c.id)), total, limit, offset };
  };

  svc.closeDue = async () => {
    const today = svc.today();
    let closed = 0;
    for (let pass = 0; pass < 20; pass += 1) {
      const list = await db.listScholarshipCalls({ status: 'open', closesBefore: today, limit: 200 });
      if (!list.length) break;
      for (const c of list) {
        try {
          await db.saveScholarshipCall({ ...c, status: 'closed', closedAt: svc.nowIso(), updatedBy: 'system' }, { expectedVersion: c.version });
          svc.audit({ action: 'scholarship_call_status', name: `${c.id} ${c.code}: closed` });
          closed += 1;
        } catch (err) {
          if (!svc.conflict(err)) throw err;
        }
      }
      if (list.length < 200) break;
    }
    let cancelled = 0;
    for (let offset = 0; offset < 100000; offset += 500) {
      const gone = await db.listScholarshipCalls({ status: 'cancelled', limit: 500, offset });
      if (gone.length) cancelled += await withdrawOf(gone.map((c) => c.id), 20);
      if (gone.length < 500) break;
    }
    if (closed) svc.forgetCalls();
    const { settled } = await svc.settleCredits();
    const { paid } = await svc.payAnnounced();
    await svc.syncCommittees();
    return { closed, cancelled, settled, paid };
  };

  svc.cleanup = async () => {
    if (!svc.files) return { removed: 0 };
    const cutoff = svc.clock() - 24 * 3600e3;
    let removed = 0;
    for (const owner of await svc.files.owners()) {
      const old = (await svc.files.list(owner)).filter((f) => Date.parse(f.at) < cutoff);
      if (!old.length) continue;
      const keep = await svc.usedFiles(owner);
      for (const f of old) if (!keep.has(f.id) && await svc.files.remove(owner, f.id, () => svc.usedFiles(owner))) removed += 1;
    }
    return { removed };
  };
};
