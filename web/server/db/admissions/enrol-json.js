'use strict';

const R = require('./rows');

const PURGE_LIST_MAX = 50;
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const endOf = (r) => r.confirmBy || r.closesAt || r.updatedAt || r.createdAt || null;
const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };

module.exports = function enrolJson({ data, persist, copy }) {
  if (!Array.isArray(data.roundCounts)) data.roundCounts = [];
  const countsOf = (roundId) => data.roundCounts.find((x) => x.roundId === String(roundId)) || null;

  return {
    async admissionsRoundCounts(roundId) {
      const id = String(roundId);
      const apps = data.applications.filter((a) => a.roundId === id);
      const ids = new Set(apps.map((a) => a.id));
      const byStatus = {};
      const choice = new Map();
      for (const a of apps) {
        bump(byStatus, a.status);
        const key = `${a.programmeIds[0] || ''}|${a.status}`;
        choice.set(key, (choice.get(key) || 0) + 1);
      }
      const outcome = new Map();
      for (const r of data.results.filter((x) => x.roundId === id)) {
        const key = `${r.programmeId || ''}|${r.outcome}`;
        outcome.set(key, (outcome.get(key) || 0) + 1);
      }
      const split = (m, name) => [...m.entries()].map(([k, n]) => {
        const [programmeId, value] = k.split('|');
        return { programmeId: programmeId || null, [name]: value, n };
      }).sort((a, b) => cmp(a.programmeId || '', b.programmeId || '') || cmp(a[name], b[name]));
      return {
        applications: apps.length, byStatus, byChoice: split(choice, 'status'), byOutcome: split(outcome, 'outcome'),
        files: data.files.filter((f) => ids.has(f.applicationId)).length,
      };
    },

    async getAdmissionsRoundCounts(roundId) {
      return copy(countsOf(roundId));
    },

    async keepAdmissionsRoundCounts(roundId, counts) {
      const seen = countsOf(roundId);
      if (seen) return copy(seen);
      const row = { roundId: String(roundId), counts: copy(counts) || {}, at: new Date().toISOString(), purgedAt: null };
      data.roundCounts.push(row);
      await persist();
      return copy(row);
    },

    async markAdmissionsRoundPurged(roundId, at) {
      const row = countsOf(roundId);
      if (!row) return null;
      if (!row.purgedAt) {
        row.purgedAt = R.iso(at) || new Date().toISOString();
        await persist();
      }
      return copy(row);
    },

    async listAdmissionsRoundsToPurge({ before, limit } = {}) {
      const cut = R.iso(before);
      if (!cut) return [];
      const purged = new Set(data.roundCounts.filter((x) => x.purgedAt).map((x) => x.roundId));
      return data.rounds.filter((r) => r.status === 'done' && !purged.has(r.id) && endOf(r) !== null && endOf(r) < cut)
        .sort((a, b) => cmp(endOf(a), endOf(b)) || cmp(a.id, b.id))
        .slice(0, Math.max(1, Math.min(PURGE_LIST_MAX, Math.floor(Number(limit) || PURGE_LIST_MAX)))).map(copy);
    },

    async admissionsPlacements(ids) {
      const want = new Set(R.listOf(ids) || []);
      const out = new Map();
      for (const r of data.results) if (want.has(r.applicationId)) out.set(r.applicationId, { programmeId: r.programmeId || null, outcome: r.outcome || null, rank: Number.isInteger(r.rank) ? r.rank : null });
      return out;
    },

    async admissionsApplicantsByIds(ids) {
      const want = new Set(R.listOf(ids) || []);
      return new Map(data.applicants.filter((a) => want.has(a.id)).map((a) => [a.id, copy(a)]));
    },

    async purgeAdmissionsApplication(id, { keep = false } = {}) {
      const app = data.applications.find((a) => a.id === String(id));
      if (!app) return { files: 0, removed: false };
      const before = data.files.length;
      data.files = data.files.filter((f) => f.applicationId !== app.id);
      data.scores = data.scores.filter((s) => s.applicationId !== app.id);
      data.results = data.results.filter((s) => s.applicationId !== app.id);
      if (!keep) data.applications.splice(data.applications.indexOf(app), 1);
      await persist();
      return { files: before - data.files.length, removed: !keep };
    },

    async deleteAdmissionsApplicantIfUnused(id) {
      const a = data.applicants.find((x) => x.id === String(id));
      if (!a || data.applications.some((x) => x.applicantId === a.id)) return false;
      data.applicants.splice(data.applicants.indexOf(a), 1);
      data.codes = data.codes.filter((c) => c.applicantId !== a.id);
      data.sessions = data.sessions.filter((s) => s.applicantId !== a.id);
      await persist();
      return true;
    },
  };
};
