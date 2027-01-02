'use strict';

const crypto = require('node:crypto');
const R = require('./rules');
const feeCredits = require('../fee-credits');
const { createLive } = require('../exams/live');
const { recordAtStart } = require('../workflow/start-with');
const { addDays } = require('../exams/common');

const PAY_PAGE = 200;
const PAY_RUN = 2000;

module.exports = function awards(svc) {
  const { db, access } = svc;
  const live = createLive({ db, access });

  async function caseRefs(c) {
    const p = (c && c.payload) || {};
    const a = (c && recordAtStart(db, c.id)) || await svc.appOf(p.applicationId);
    if (!a || a.caseId !== c.id) return { a: null, call: null };
    return { a, call: await db.getScholarshipCall(a.callId) };
  }
  const awardOfApp = async (applicationId) => (await db.listScholarshipAwards({ applicationId, status: 'active', limit: 1 }))[0] || null;
  const finishes = (c, step, user, onBehalfOf) => {
    if (!step) return false;
    const covered = new Set([...(step.decisions || []).filter((d) => d.action === 'approve').map((d) => d.onBehalfOf || d.by), onBehalfOf || (user && user.id)]);
    const escalated = step.escalated || [];
    let done = true;
    if (!escalated.some((id) => covered.has(id)) && step.mode === 'all') {
      const need = (step.assignees || []).filter((id) => !escalated.includes(id));
      done = need.length > 0 && need.every((id) => covered.has(id));
    }
    const passed = (s) => ['done', 'skipped'].includes(s.status)
      || (s.status === 'waiting' && Boolean(s.onlyIf) && !(c.context && Array.isArray(c.context[s.onlyIf]) && c.context[s.onlyIf].length));
    return done && (c.steps || []).every((s) => s.stepId === step.stepId || passed(s));
  };
  const creditable = (x) => x.kind === 'tuition' && Boolean(x.termId) && svc.featureOn('fees') && x.currency === svc.currency();
  const creditDue = (w) => w.status === 'active' && w.payout === 'outside' && Boolean(w.creditKey);
  const committeeScores = (a, call) => a.reviews.filter((r) => call.committeeIds.includes(r.by)).length;

  svc.guard = async (c, { action, step, user, onBehalfOf = null }) => {
    const { a, call } = await caseRefs(c);
    if (action === 'cancel') {
      if (!svc.rights.active(user) && !(call && call.status === 'cancelled')) throw svc.fail(404, 'not_found');
      return;
    }
    if (!call || call.status === 'cancelled') throw svc.fail(409, 'call_cancelled');
    const stepId = step ? step.stepId : '';
    const last = action === 'approve' && finishes(c, step, user, onBehalfOf);
    if (a && a.status === 'awarded' && ['approve', 'reject', 'return'].includes(action) && await awardOfApp(a.id)) return;
    if (!a || a.status !== 'submitted' || a.version !== (c.payload || {}).version) throw svc.fail(409, 'application_changed');
    if (stepId === 'committee' && action === 'approve' && committeeScores(a, call) < call.minReviews) throw svc.fail(409, 'reviews_missing');
    if (last) {
      const id = `saw_${crypto.randomUUID()}`;
      let made;
      try {
        made = await db.createScholarshipAward({
          award: {
            id, callId: call.id, applicationId: a.id, studentId: a.studentId, amountSatang: call.amountSatang, currency: call.currency, termId: call.termId, kind: call.kind,
            payout: 'outside', creditKey: creditable(call) ? `sch|${id}` : null, creditStatus: null, by: user && R.USER_ID.test(String(user.id)) ? user.id : 'system', at: svc.nowIso(),
          },
          max: call.awards,
        });
      } catch (err) {
        if (svc.conflict(err) && ['awards_full', 'call_cancelled'].includes(err.field)) throw svc.fail(409, err.field);
        if (svc.conflict(err)) throw svc.fail(409, 'application_changed');
        throw err;
      }
      if (!made.existing) svc.audit({ action: 'scholarship_awarded', name: `${made.id} ${call.code}` });
    }
  };

  svc.eligible = async (c, user, step) => {
    if (!svc.rights.active(user) || user.id === c.subjectUserId || user.id === c.createdBy) return false;
    const { a, call } = await caseRefs(c);
    if (!a || !call || a.studentId === user.id) return false;
    const rules = {
      advisor: { still: async () => {
        const student = await db.findUserById(a.studentId);
        const advisor = await svc.advisorOf(student);
        return Boolean(advisor) && advisor.id === user.id;
      } },
      committee: { still: async () => svc.rights.reviews(user, call, a) },
      finance: { exclude: async () => !svc.rights.awards(user, call, a) },
    };
    return live.eligible(c, user, step, rules);
  };

  svc.hiddenFrom = (c, user) => live.hiddenFrom(c, user);

  svc.ownerMask = async (c) => {
    const { call } = await caseRefs(c);
    return { status: ['approved', 'rejected'].includes(c.status) && !svc.announced(call) ? 'pending' : c.status };
  };

  svc.caseHref = (c, user) => {
    const p = (c && c.payload) || {};
    if (!user) return '';
    if (user.id === c.subjectUserId) return typeof p.applicationId === 'string' ? `/scholarships?id=${encodeURIComponent(p.applicationId)}` : '';
    const call = { unitId: c.unitId, committeeIds: (c.context && Array.isArray(c.context.committee)) ? c.context.committee : [] };
    return svc.rights.office(user, call) ? `/scholarships-office?case=${encodeURIComponent(c.id)}` : '';
  };

  const creditKeyOf = (award) => award.creditKey || (award.kind === 'tuition' && award.termId ? `sch|${award.id}` : null);

  const settleCredit = async (award, by, reason) => {
    const key = creditKeyOf(award);
    if (award.status === 'active' || !key || award.creditStatus === 'withdrawn' || !svc.featureOn('fees')) return award;
    let r;
    try {
      r = await feeCredits.withdrawCredit(svc.creditCtx(), { idemKey: key, by: R.USER_ID.test(String(by)) ? by : 'system', reason: reason || 'error' });
    } catch (err) {
      svc.log.warn(`[scholarships] could not withdraw the fee credit of ${award.id}: ${err.code || err.message}`);
      return award;
    }
    const patch = r ? { creditKey: key, creditStatus: 'withdrawn' } : award.payout === 'fee_credit' ? null : { creditKey: null };
    if (!patch) return award;
    let cur = award;
    for (let i = 0; i < 4; i += 1) {
      try {
        return await db.saveScholarshipAward({ id: cur.id, ...patch }, { expectedVersion: cur.version });
      } catch (err) {
        if (!svc.conflict(err)) throw err;
        cur = await db.getScholarshipAward(award.id);
        if (!cur || cur.creditStatus === 'withdrawn' || (!r && cur.payout === 'fee_credit')) return cur || award;
      }
    }
    return cur;
  };

  const keepKey = async (id, key, status) => {
    for (let i = 0; i < 4; i += 1) {
      const now = await db.getScholarshipAward(id);
      if (!now) return null;
      if (now.creditKey === key && now.payout === 'fee_credit') return now;
      try {
        return await db.saveScholarshipAward({ id, payout: 'fee_credit', creditKey: key, ...(now.creditStatus === 'withdrawn' ? {} : { creditStatus: status }) }, { expectedVersion: now.version });
      } catch (err) {
        if (!svc.conflict(err)) throw err;
      }
    }
    return db.getScholarshipAward(id);
  };

  const payOut = async (award, by) => {
    if (award.status !== 'active' || award.payout === 'fee_credit' || !creditable(award)) return award;
    const key = `sch|${award.id}`;
    const r = await feeCredits.grantCredit(svc.creditCtx(), {
      idemKey: key, studentId: award.studentId, termId: award.termId, amountSatang: award.amountSatang, source: 'scholarship', sourceRef: award.id, by,
    });
    if (!r) return award;
    try {
      return await db.saveScholarshipAward({ id: award.id, payout: 'fee_credit', creditKey: key, creditStatus: r.status }, { expectedVersion: award.version });
    } catch (err) {
      if (!svc.conflict(err)) throw err;
      const now = await db.getScholarshipAward(award.id);
      if (!now) return award;
      if (now.status === 'active') return now.payout === 'fee_credit' ? now : payOut(now, by);
      const kept = await keepKey(now.id, key, r.status);
      return kept ? settleCredit({ ...kept, creditStatus: r.status }, by, kept.reason) : now;
    }
  };

  const markDue = async (award) => {
    let cur = award;
    for (let i = 0; i < 4; i += 1) {
      if (!cur || cur.status !== 'active' || cur.payout !== 'outside' || cur.creditKey || !creditable(cur)) return cur;
      try {
        return await db.saveScholarshipAward({ id: cur.id, creditKey: `sch|${cur.id}` }, { expectedVersion: cur.version });
      } catch (err) {
        if (!svc.conflict(err)) throw err;
        cur = await db.getScholarshipAward(award.id);
      }
    }
    throw svc.fail(409, 'award_changed');
  };

  svc.payAnnounced = async ({ callId = null, budget = PAY_RUN } = {}) => {
    if (!svc.featureOn('fees')) return { paid: 0 };
    let paid = 0;
    let skipped = 0;
    for (let seen = 0; seen < budget;) {
      const list = await db.listScholarshipAwards({ ...(callId ? { callId } : {}), status: 'active', payout: 'outside', creditOpen: true, limit: PAY_PAGE, offset: skipped });
      const calls = await svc.callsOf(list.map((w) => w.callId));
      for (const w of list) {
        let done = null;
        if (svc.announced(calls.get(w.callId))) {
          try {
            const now = await db.getScholarshipAward(w.id);
            done = now ? await payOut(now, now.by || 'system') : null;
          } catch (err) {
            svc.log.warn(`[scholarships] could not deduct the award ${w.id} from the fees yet: ${err.code || err.message}`);
          }
        }
        if (done && done.payout === 'fee_credit') paid += 1;
        else if (!done || creditDue(done)) skipped += 1;
      }
      seen += list.length;
      if (list.length < PAY_PAGE) break;
    }
    return { paid };
  };

  const creditStuck = (award) => award.payout === 'fee_credit' && Boolean(award.creditKey) && award.creditStatus !== 'withdrawn' && !svc.featureOn('fees');

  const endAward = async (award, status, reason, by) => {
    if (creditStuck(award)) throw svc.fail(409, 'check_unavailable');
    const key = creditKeyOf(award);
    const saved = await db.saveScholarshipAward({ id: award.id, status, reason, endedBy: by, endedAt: svc.nowIso(), ...(key && !award.creditKey ? { creditKey: key } : {}) }, { expectedVersion: award.version });
    return settleCredit(saved, by, reason);
  };

  svc.settleCredits = async () => {
    if (!svc.featureOn('fees')) return { settled: 0 };
    let settled = 0;
    for (let pass = 0; pass < 10; pass += 1) {
      const list = await db.listScholarshipAwards({ status: ['withdrawn', 'declined'], creditOpen: true, limit: 200 });
      let moved = 0;
      for (const w of list) {
        const done = await settleCredit(w, 'system', w.reason);
        if (done.creditStatus === 'withdrawn' || !done.creditKey) moved += 1;
      }
      settled += moved;
      if (list.length < 200 || !moved) break;
    }
    return { settled };
  };

  const setApp = async (id, make) => {
    for (let i = 0; i < 4; i += 1) {
      const now = await db.getScholarshipApplication(id);
      const next = now ? make(now) : null;
      if (!next) return now;
      try {
        return await db.saveScholarshipApplication({ ...next, reviews: undefined }, { expectedVersion: now.version });
      } catch (err) {
        if (!svc.conflict(err)) throw err;
      }
    }
    throw svc.fail(409, 'application_changed');
  };

  const lastBy = (c, stepId) => {
    const h = [...(c.history || [])].reverse().find((x) => x && x.stepId === stepId && x.action === 'approve');
    return h && R.USER_ID.test(String(h.by || '')) ? h.by : 'system';
  };

  svc.onDecided = async (c) => {
    const { a, call } = await caseRefs(c);
    if (!a || !call) return;
    const when = svc.nowIso();
    if (c.status === 'approved') {
      let award = await awardOfApp(a.id);
      if (!award && a.status === 'submitted' && call.status !== 'cancelled') {
        const id = `saw_${crypto.randomUUID()}`;
        award = await db.createScholarshipAward({
          award: {
            id, callId: call.id, applicationId: a.id, studentId: a.studentId, amountSatang: call.amountSatang, currency: call.currency, termId: call.termId,
            kind: call.kind, payout: 'outside', creditKey: creditable(call) ? `sch|${id}` : null, creditStatus: null, by: lastBy(c, 'finance'), at: when,
          },
          max: call.awards,
        });
        if (!award.existing) svc.audit({ action: 'scholarship_awarded', name: `${award.id} ${call.code}` });
      }
      const due = award ? await markDue(award) : null;
      if (due && creditDue(due) && svc.announced(await db.getScholarshipCall(call.id))) await payOut(due, lastBy(c, 'finance'));
      return;
    }
    const next = c.status === 'rejected' ? 'not_awarded' : c.status === 'returned' ? 'returned' : c.status === 'cancelled' ? 'withdrawn' : null;
    if (!next) return;
    if (a.status === 'awarded') {
      const award = await awardOfApp(a.id);
      if (award) {
        await endAward(award, 'withdrawn', 'error', 'system');
        svc.audit({ action: 'scholarship_award_withdrawn', name: `${award.id} ${call.code}: error` });
      }
    } else if (!['submitted', 'returned', 'draft'].includes(a.status)) return;
    await setApp(a.id, (now) => (['submitted', 'awarded', 'returned', 'draft'].includes(now.status) && (now.status !== next || now.awardId)
      ? { ...now, status: next, awardId: null, decidedAt: when } : null));
  };

  svc.shownPayout = (w) => (creditDue(w) ? { payout: 'fee_credit', creditStatus: 'due' } : { payout: w.payout, creditStatus: w.creditStatus });

  const pubAward = (w, call, names) => ({
    id: w.id, callId: w.callId, call: call ? { code: call.code, name: call.name } : null, applicationId: w.applicationId,
    student: names ? { userId: w.studentId, studentId: (names.get(w.studentId) || {}).studentId || '', name: (names.get(w.studentId) || {}).name || '' } : undefined,
    amountSatang: w.amountSatang, currency: w.currency, termId: w.termId, kind: w.kind, ...svc.shownPayout(w), status: w.status, reason: w.reason,
    at: w.at, endedAt: w.endedAt, version: w.version,
  });

  svc.officeAwards = async (user, query) => {
    if (!svc.rights.awardsAny(user)) throw svc.fail(403, 'forbidden');
    const { limit, offset } = svc.pageOf(query);
    const filter = { excludeStudentId: user.id };
    const callId = svc.get(query, 'callId');
    if (callId) {
      const call = await svc.callOf(callId);
      if (!call || !svc.rights.awards(user, call)) throw svc.fail(404, 'not_found');
      filter.callId = call.id;
    } else {
      const unitIds = svc.scopeOf(user, ['scholarships.award']);
      if (unitIds) filter.unitIds = unitIds;
    }
    const status = svc.get(query, 'status');
    if (status && !R.AWARD_STATUSES.includes(status)) throw svc.invalid({ status: 'invalid' });
    if (status) filter.status = status;
    const [list, total] = await Promise.all([db.listScholarshipAwards({ ...filter, limit, offset }), db.countScholarshipAwards(filter)]);
    const calls = await svc.callsOf(list.map((w) => w.callId));
    const names = await svc.namesOf(list.map((w) => w.studentId));
    return { items: list.filter((w) => w.studentId !== user.id).map((w) => pubAward(w, calls.get(w.callId), names)), total };
  };

  svc.withdrawAward = async (user, id, body, { prove }) => {
    const given = svc.bodyOf(body, ['version', 'reason', 'password', 'code']);
    const w = await svc.awardOf(id);
    const call = w ? await db.getScholarshipCall(w.callId) : null;
    if (!w || !call || !svc.rights.awards(user, call) || w.studentId === user.id) throw svc.fail(404, 'not_found');
    if (!R.END_REASONS.includes(given.reason)) throw svc.invalid({ reason: 'invalid' });
    if (svc.versionOf(given) !== w.version || w.status !== 'active') throw svc.fail(409, 'award_changed');
    if (creditStuck(w)) throw svc.fail(409, 'check_unavailable');
    await prove();
    let saved;
    try {
      saved = await endAward(w, 'withdrawn', given.reason, user.id);
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'award_changed');
      throw err;
    }
    svc.audit({ action: 'scholarship_award_withdrawn', name: `${w.id} ${call.code}: ${given.reason}` }, user);
    return { award: pubAward(saved, call, null) };
  };

  svc.decline = async (user, id, body) => {
    const given = svc.bodyOf(body, ['version']);
    const w = await svc.awardOf(id);
    if (!w || w.studentId !== user.id || !svc.rights.active(user)) throw svc.fail(404, 'not_found');
    const call = await db.getScholarshipCall(w.callId);
    if (!call || !svc.announced(call)) throw svc.fail(404, 'not_found');
    if (svc.versionOf(given) !== w.version || w.status !== 'active') throw svc.fail(409, 'award_changed');
    if (!call.announcedOn || svc.today() > addDays(call.announcedOn, svc.config().declineDays)) throw svc.fail(409, 'decline_closed');
    let saved;
    try {
      saved = await endAward(w, 'declined', 'declined', user.id);
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'award_changed');
      throw err;
    }
    svc.audit({ action: 'scholarship_award_declined', name: `${w.id} ${call.code}` }, user);
    return { award: pubAward(saved, call, null) };
  };
};
