'use strict';

const DAY = 864e5;
const LIST = 200;
const hooks = [];

function onPublished(fn) {
  if (typeof fn === 'function' && !hooks.includes(fn)) hooks.push(fn);
}

function failure(code) {
  const err = new Error(code);
  err.code = code;
  return err;
}

module.exports = function results(svc) {
  const adb = () => svc.adb();

  async function rankingFor(c) {
    const p = (c && c.payload) || {};
    const round = await svc.roundOf(p.roundId);
    const ranking = round ? await adb().getRanking(round.id) : null;
    return { p, round, ranking: ranking && ranking.caseId === c.id ? ranking : null };
  }

  svc.applicationCase = {
    eligible: async (c, user, step) => {
      const p = (c && c.payload) || {};
      const app = await svc.appOf(p.applicationId);
      const round = app ? await svc.roundOf(app.roundId) : null;
      if (!round || !svc.member(user, round) || !svc.RANKED.includes(app.status)) return false;
      return svc.approver.eligible(c, user, step);
    },
    guard: async (c, { action, user }) => {
      if (action === 'cancel') return;
      const p = (c && c.payload) || {};
      const app = await svc.appOf(p.applicationId);
      if (!app || !svc.RANKED.includes(app.status)) throw svc.fail(409, 'application_changed');
      if (action === 'approve' && !(await adb().getScore(app.id, user.id))) throw svc.fail(409, 'score_missing');
    },
  };

  svc.resultsCase = {
    eligible: async (c, user, step) => {
      const { round, ranking } = await rankingFor(c);
      if (!round || !ranking || ranking.status !== 'pending') return false;
      if (!svc.decides(user, round)) return false;
      if (user.id === round.createdBy || (round.committeeIds || []).includes(user.id)) return false;
      if ((await adb().scoreCounts({ roundId: round.id, reviewerIds: [user.id] })).scores > 0) return false;
      return svc.approver.eligible(c, user, step);
    },
    guard: async (c, { action }) => {
      if (action === 'cancel') return;
      const { p, round, ranking } = await rankingFor(c);
      if (!round || !ranking || ranking.status !== 'pending') throw svc.fail(409, 'ranking_changed');
      if (action !== 'approve') return;
      let plan;
      try {
        plan = await svc.plan(round, { reviewers: Array.isArray(p.reviewers) ? p.reviewers : [] });
      } catch (err) {
        if (err.code === 'reviews_missing') throw svc.fail(409, 'ranking_changed');
        throw err;
      }
      if (plan.digest !== p.digest) throw svc.fail(409, 'ranking_changed');
    },
    cancellable: (c, user) => Boolean(user) && user.id === c.createdBy && c.status === 'pending',
    onDecided: async (c) => {
      const { p, round, ranking } = await rankingFor(c);
      if (!round || !ranking) return;
      if (c.status === 'approved') {
        if (ranking.status === 'pending') {
          const plan = await svc.plan(round, { reviewers: Array.isArray(p.reviewers) ? p.reviewers : [] });
          if (plan.digest !== p.digest) throw failure('ranking_changed');
          await adb().writeResults(round.id, plan.rows, { caseId: c.id });
          await adb().saveRanking({ roundId: round.id, status: 'approved' }, { expectedVersion: ranking.version });
          svc.note('admissions.results_approved', { roundId: round.id, detail: { caseId: c.id, ...plan.counts } });
        }
        await svc.publishDue({ roundIds: [round.id] });
        return;
      }
      if (ranking.status === 'pending' && ['rejected', 'cancelled', 'returned'].includes(c.status)) {
        await adb().saveRanking({ roundId: round.id, status: c.status === 'cancelled' ? 'cancelled' : 'rejected' }, { expectedVersion: ranking.version });
        svc.note('admissions.results_rejected', { roundId: round.id, detail: { caseId: c.id, status: c.status } });
      }
    },
  };

  svc.confirmDeadline = (round, at = svc.clock()) => {
    const days = svc.config().confirmDays;
    const own = round.confirmBy && Date.parse(round.confirmBy) > at ? Date.parse(round.confirmBy) : at + days * DAY;
    return new Date(own).toISOString();
  };
  svc.offerDeadline = (round, at = svc.clock()) => {
    const fresh = at + svc.config().confirmDays * DAY;
    const own = round.confirmBy ? Date.parse(round.confirmBy) : 0;
    return new Date(Math.max(fresh, own)).toISOString();
  };

  svc.publish = async (round, ranking) => {
    const at = svc.clock();
    const n = await adb().publishResults(round.id, { at: new Date(at).toISOString(), confirmBy: svc.confirmDeadline(round, at) });
    await adb().saveRanking({ roundId: round.id, status: 'published' }, { expectedVersion: ranking.version });
    for (let i = 0; i < 4; i += 1) {
      const cur = await adb().getRound(round.id);
      if (!cur || ['announced', 'done'].includes(cur.status)) break;
      try {
        await adb().saveRound({ id: cur.id, status: 'announced' }, { expectedVersion: cur.version });
        break;
      } catch (err) {
        if (!svc.conflict(err)) throw err;
      }
    }
    svc.note('admissions.results_published', { roundId: round.id, detail: { count: n } });
    svc.audit({ action: 'admissions_results_published', name: `${round.code} ${n}` });
    for (const fn of hooks) {
      try {
        await fn(svc.ctx, { roundId: round.id, code: round.code });
      } catch (err) {
        svc.log.warn(`[admissions] a results hook failed: ${err.message}`);
      }
    }
    return n;
  };

  svc.publishDue = async ({ roundIds = null } = {}) => {
    const out = { published: 0, rounds: 0 };
    const at = svc.clock();
    const filter = roundIds ? { ids: roundIds } : { status: ['closed', 'reviewing'] };
    const total = await adb().countRounds(filter);
    for (let offset = 0; offset < total; offset += LIST) {
      for (const round of await adb().listRounds({ ...filter, limit: LIST, offset })) {
        if (round.announceAt && Date.parse(round.announceAt) > at) continue;
        await svc.serial(`round|${round.id}`, async () => {
          const ranking = await adb().getRanking(round.id);
          if (!ranking || ranking.status !== 'approved') return;
          out.published += await svc.publish(round, ranking);
          out.rounds += 1;
        });
      }
    }
    return out;
  };
};

module.exports.onPublished = onPublished;
module.exports.failure = failure;
