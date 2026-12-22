'use strict';

const R = require('./rows');

const PURGE_LIST_MAX = 50;
const END = 'coalesce(r.confirm_by, r.closes_at, r.updated_at, r.created_at)';

module.exports = function enrolPostgres({ rows, one, inTransaction, toRound, toApplicant }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toCounts = (r) => r && { roundId: r.round_id, counts: r.counts || {}, at: iso(r.at), purgedAt: iso(r.purged_at) };

  return {
    async admissionsRoundCounts(roundId) {
      const id = String(roundId);
      const status = await rows('SELECT status, count(*)::int AS n FROM adm_applications WHERE round_id = $1 GROUP BY status', [id]);
      const choice = await rows(`SELECT programme_ids[1] AS programme_id, status, count(*)::int AS n FROM adm_applications WHERE round_id = $1
        GROUP BY programme_ids[1], status ORDER BY coalesce(programme_ids[1], '') COLLATE "C", status COLLATE "C"`, [id]);
      const outcome = await rows(`SELECT programme_id, outcome, count(*)::int AS n FROM adm_results WHERE round_id = $1
        GROUP BY programme_id, outcome ORDER BY coalesce(programme_id, '') COLLATE "C", outcome COLLATE "C"`, [id]);
      const files = await one('SELECT count(*)::int AS n FROM adm_files f JOIN adm_applications a ON a.id = f.application_id WHERE a.round_id = $1', [id]);
      const byStatus = Object.fromEntries(status.map((r) => [r.status, r.n]));
      return {
        applications: status.reduce((s, r) => s + r.n, 0), byStatus,
        byChoice: choice.map((r) => ({ programmeId: r.programme_id || null, status: r.status, n: r.n })),
        byOutcome: outcome.map((r) => ({ programmeId: r.programme_id || null, outcome: r.outcome, n: r.n })),
        files: files ? files.n : 0,
      };
    },

    async getAdmissionsRoundCounts(roundId) {
      return toCounts(await one('SELECT * FROM adm_round_counts WHERE round_id = $1', [String(roundId)]));
    },

    async keepAdmissionsRoundCounts(roundId, counts) {
      await one('INSERT INTO adm_round_counts (round_id, counts) VALUES ($1, $2::jsonb) ON CONFLICT (round_id) DO NOTHING', [String(roundId), JSON.stringify(counts || {})]);
      return toCounts(await one('SELECT * FROM adm_round_counts WHERE round_id = $1', [String(roundId)]));
    },

    async markAdmissionsRoundPurged(roundId, at) {
      await one('UPDATE adm_round_counts SET purged_at = coalesce(purged_at, $2::timestamptz) WHERE round_id = $1', [String(roundId), R.iso(at) || new Date().toISOString()]);
      return toCounts(await one('SELECT * FROM adm_round_counts WHERE round_id = $1', [String(roundId)]));
    },

    async listAdmissionsRoundsToPurge({ before, limit } = {}) {
      const cut = R.iso(before);
      if (!cut) return [];
      const n = Math.max(1, Math.min(PURGE_LIST_MAX, Math.floor(Number(limit) || PURGE_LIST_MAX)));
      return (await rows(`SELECT r.* FROM adm_rounds r LEFT JOIN adm_round_counts c ON c.round_id = r.id
        WHERE r.status = 'done' AND c.purged_at IS NULL AND ${END} IS NOT NULL AND ${END} < $1::timestamptz
        ORDER BY ${END}, r.id COLLATE "C" LIMIT $2`, [cut, n])).map(toRound);
    },

    async admissionsPlacements(ids) {
      const list = [...new Set((Array.isArray(ids) ? ids : []).map(String))];
      const out = new Map();
      if (!list.length) return out;
      for (const r of await rows('SELECT application_id, programme_id, outcome, rank FROM adm_results WHERE application_id = ANY($1::text[])', [list])) {
        out.set(r.application_id, { programmeId: r.programme_id || null, outcome: r.outcome || null, rank: r.rank === null ? null : Number(r.rank) });
      }
      return out;
    },

    async admissionsApplicantsByIds(ids) {
      const list = [...new Set((Array.isArray(ids) ? ids : []).map(String))];
      const out = new Map();
      if (!list.length) return out;
      for (const a of await rows('SELECT * FROM adm_applicants WHERE id = ANY($1::text[])', [list])) out.set(a.id, toApplicant(a));
      return out;
    },

    async purgeAdmissionsApplication(id, { keep = false } = {}) {
      let out = { files: 0, removed: false };
      await inTransaction(async (q) => {
        const [app] = await q('SELECT id FROM adm_applications WHERE id = $1 FOR UPDATE', [String(id)]);
        if (!app) return;
        const files = await q('DELETE FROM adm_files WHERE application_id = $1 RETURNING id', [app.id]);
        await q('DELETE FROM adm_scores WHERE application_id = $1', [app.id]);
        await q('DELETE FROM adm_results WHERE application_id = $1', [app.id]);
        if (!keep) await q('DELETE FROM adm_applications WHERE id = $1', [app.id]);
        out = { files: files.length, removed: !keep };
      });
      return out;
    },

    async deleteAdmissionsApplicantIfUnused(id) {
      const gone = await one(`DELETE FROM adm_applicants a WHERE a.id = $1 AND NOT EXISTS (SELECT 1 FROM adm_applications x WHERE x.applicant_id = a.id) RETURNING a.id`, [String(id)]);
      return Boolean(gone);
    },
  };
};
