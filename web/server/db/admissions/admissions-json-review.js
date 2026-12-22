'use strict';

const R = require('./rows');
const V = require('./review-rows');

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const nullsLast = (a, b) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : cmp(a, b));
const copy = (x) => (x === undefined || x === null ? null : JSON.parse(JSON.stringify(x)));

module.exports = function reviewMethods({ data, persist, ConflictError }) {
  if (!Array.isArray(data.rankings)) data.rankings = [];
  const app = (id) => data.applications.find((a) => a.id === String(id)) || null;
  const programme = (id) => data.programmes.find((p) => p.id === String(id)) || null;
  const resultOf = (applicationId) => data.results.find((r) => r.applicationId === String(applicationId)) || null;
  const statusOf = (id) => {
    const a = app(id);
    return a ? a.status : null;
  };
  const touch = (a, status, at) => {
    a.status = status;
    a.version += 1;
    a.updatedAt = at;
  };
  const appsOf = ({ roundId, status }) => {
    const statuses = R.listOf(status);
    return data.applications.filter((a) => a.roundId === String(roundId) && (!statuses || statuses.includes(a.status)));
  };
  const resultMatches = ({ roundId, programmeId, outcome, applicationIds, published } = {}) => {
    const outcomes = R.listOf(outcome);
    const ids = R.listOf(applicationIds);
    return (r) => (!roundId || r.roundId === String(roundId)) && (!programmeId || r.programmeId === String(programmeId))
      && (!outcomes || outcomes.includes(r.outcome)) && (!ids || ids.includes(r.applicationId))
      && (published === undefined || published === null || (published ? r.publishedAt !== null : r.publishedAt === null));
  };
  const resultOrder = (a, b) => nullsLast(a.programmeId, b.programmeId) || nullsLast(a.rank, b.rank) || cmp(a.applicationId, b.applicationId);
  const holders = (programmeId, statuses) => data.results.filter((r) => r.programmeId === String(programmeId) && statuses.includes(statusOf(r.applicationId))).length;

  return {
    async saveScore(s) {
      const row = V.score(s);
      if (!app(row.applicationId)) throw new ConflictError('application');
      const cur = data.scores.find((x) => x.applicationId === row.applicationId && x.reviewerId === row.reviewerId);
      if (cur) Object.assign(cur, row);
      else data.scores.push(row);
      await persist();
      return copy(row);
    },
    async getScore(applicationId, reviewerId) {
      return copy(data.scores.find((x) => x.applicationId === String(applicationId) && x.reviewerId === String(reviewerId)) || null);
    },
    async listScores({ applicationId, applicationIds, reviewerId, limit, offset } = {}) {
      const ids = R.listOf(applicationIds === undefined ? applicationId : applicationIds);
      const reviewers = R.listOf(reviewerId);
      const list = data.scores.filter((x) => (!ids || ids.includes(x.applicationId)) && (!reviewers || reviewers.includes(x.reviewerId)))
        .sort((a, b) => cmp(a.applicationId, b.applicationId) || cmp(a.reviewerId, b.reviewerId));
      const p = R.pageOf(limit, offset);
      return list.slice(p.offset, p.offset + p.limit).map(copy);
    },
    async scoreCounts({ roundId, reviewerIds, status } = {}) {
      const apps = appsOf({ roundId, status });
      const ids = new Set(apps.map((a) => a.id));
      const reviewers = new Set((reviewerIds || []).map(String));
      const scores = data.scores.filter((x) => ids.has(x.applicationId) && reviewers.has(x.reviewerId)).length;
      return { applications: apps.length, scores };
    },
    async scoreTotals({ roundId, reviewerIds, status, limit, offset } = {}) {
      const reviewers = new Set((reviewerIds || []).map(String));
      const apps = appsOf({ roundId, status }).sort((a, b) => nullsLast(a.number, b.number) || cmp(a.createdAt, b.createdAt) || cmp(a.id, b.id));
      const p = R.pageOf(limit, offset);
      const page = apps.slice(p.offset, p.offset + p.limit);
      const want = new Set(page.map((a) => a.id));
      const sums = new Map();
      for (const x of data.scores) {
        if (!want.has(x.applicationId) || !reviewers.has(x.reviewerId)) continue;
        const cur = sums.get(x.applicationId) || { n: 0, sum: 0 };
        cur.n += 1;
        cur.sum += x.total;
        sums.set(x.applicationId, cur);
      }
      return page.map((a) => ({
        applicationId: a.id, number: a.number, sentAt: a.sentAt, programmeIds: [...a.programmeIds], status: a.status, applicantId: a.applicantId,
        n: (sums.get(a.id) || { n: 0 }).n, sum: (sums.get(a.id) || { sum: 0 }).sum,
      }));
    },

    async getRanking(roundId) {
      return copy(data.rankings.find((r) => r.roundId === String(roundId)) || null);
    },
    async saveRanking(r, { expectedVersion = 0 } = {}) {
      const cur = data.rankings.find((x) => x.roundId === String(r.roundId)) || null;
      if ((cur ? cur.version : 0) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
      if (!data.rounds.some((x) => x.id === String(r.roundId))) throw new ConflictError('round');
      const row = { ...V.ranking(r, cur), version: (cur ? cur.version : 0) + 1, updatedAt: new Date().toISOString() };
      if (cur) data.rankings[data.rankings.indexOf(cur)] = row;
      else data.rankings.push(row);
      await persist();
      return copy(row);
    },

    async writeResults(roundId, rows, { caseId = null } = {}) {
      const list = (Array.isArray(rows) ? rows : []).map((r) => V.result(roundId, { ...r, caseId }));
      if (!data.rounds.some((x) => x.id === String(roundId))) throw new ConflictError('round');
      const mine = data.results.filter((r) => r.roundId === String(roundId));
      if (mine.some((r) => r.publishedAt !== null)) throw new ConflictError('published');
      if (caseId && mine.length && mine.every((r) => r.caseId === caseId)) return { written: mine.length, again: true };
      if (new Set(list.map((r) => r.applicationId)).size !== list.length) throw new ConflictError('application');
      for (const r of list) {
        const a = app(r.applicationId);
        if (!a || a.roundId !== String(roundId)) throw new ConflictError('application');
      }
      data.results = [...data.results.filter((r) => r.roundId !== String(roundId)), ...list];
      await persist();
      return { written: list.length, again: false };
    },
    async getResult(applicationId) {
      return copy(resultOf(applicationId));
    },
    async listResults({ limit, offset, ...filter } = {}) {
      const p = R.pageOf(limit, offset);
      return data.results.filter(resultMatches(filter)).sort(resultOrder).slice(p.offset, p.offset + p.limit).map(copy);
    },
    async countResults(filter = {}) {
      return data.results.filter(resultMatches(filter)).length;
    },
    async publishResults(roundId, { at, confirmBy = null } = {}) {
      const when = R.iso(at) || new Date().toISOString();
      const deadline = R.iso(confirmBy);
      let n = 0;
      for (const r of data.results) {
        if (r.roundId !== String(roundId) || r.publishedAt !== null) continue;
        r.publishedAt = when;
        if (r.outcome === 'passed') r.confirmBy = deadline;
        const a = app(r.applicationId);
        if (a && ['sent', 'reviewing'].includes(a.status)) touch(a, r.outcome, when);
        n += 1;
      }
      if (n) await persist();
      return n;
    },
    async confirmSeat(applicationId, { at } = {}) {
      const when = R.iso(at) || new Date().toISOString();
      const a = app(applicationId);
      const r = resultOf(applicationId);
      if (!a || !r || r.publishedAt === null) throw new ConflictError('status');
      if (a.status === 'confirmed') return copy(a);
      if (a.status !== 'passed' || r.outcome !== 'passed') throw new ConflictError('status');
      if (r.confirmBy && r.confirmBy < when) throw new ConflictError('deadline');
      const p = programme(r.programmeId);
      if (!p || holders(r.programmeId, ['confirmed', 'enrolled']) >= p.seats) throw new ConflictError('seats');
      touch(a, 'confirmed', when);
      await persist();
      return copy(a);
    },
    async declineSeat(applicationId, { at, lapse = false } = {}) {
      const when = R.iso(at) || new Date().toISOString();
      const a = app(applicationId);
      const r = resultOf(applicationId);
      if (!a || !r || r.publishedAt === null) throw new ConflictError('status');
      if (a.status === 'declined') return copy(a);
      if (lapse ? a.status !== 'passed' : !['passed', 'confirmed'].includes(a.status)) throw new ConflictError('status');
      if (lapse ? !(r.confirmBy && r.confirmBy < when) : Boolean(r.confirmBy && r.confirmBy < when)) throw new ConflictError('deadline');
      touch(a, 'declined', when);
      await persist();
      return copy(a);
    },
    async offerSeats({ programmeId, at, confirmBy } = {}) {
      const when = R.iso(at) || new Date().toISOString();
      const p = programme(programmeId);
      if (!p) throw new ConflictError('programme');
      const offered = [];
      const free = p.seats - holders(p.id, V.SEAT_HOLDERS);
      if (free <= 0) return offered;
      const waiting = data.results.filter((r) => r.programmeId === p.id && r.outcome === 'waitlist' && r.publishedAt !== null && statusOf(r.applicationId) === 'waitlist')
        .sort((a, b) => nullsLast(a.rank, b.rank) || cmp(a.applicationId, b.applicationId));
      let n = data.results.filter((r) => r.programmeId === p.id && r.offerKey).length;
      for (const r of waiting.slice(0, free)) {
        n += 1;
        const key = V.offerKey(p.id, n);
        if (data.results.some((x) => x.offerKey === key)) continue;
        Object.assign(r, { outcome: 'passed', offerKey: key, offeredAt: when, confirmBy: R.iso(confirmBy) });
        touch(app(r.applicationId), 'passed', when);
        offered.push({ applicationId: r.applicationId, offerKey: key });
      }
      if (offered.length) await persist();
      return offered;
    },
    async lapseSeats({ roundId, at } = {}) {
      const when = R.iso(at) || new Date().toISOString();
      const out = [];
      for (const r of data.results) {
        if (r.roundId !== String(roundId) || r.publishedAt === null || r.outcome !== 'passed' || !r.confirmBy || r.confirmBy >= when) continue;
        const a = app(r.applicationId);
        if (!a || a.status !== 'passed') continue;
        touch(a, 'declined', when);
        out.push({ applicationId: a.id, programmeId: r.programmeId });
      }
      if (out.length) await persist();
      return out;
    },
  };
};
