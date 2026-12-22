'use strict';

const R = require('./rows');
const V = require('./review-rows');

const iso = (v) => (v ? new Date(v).toISOString() : null);
const n = (v) => (v === null || v === undefined ? null : Number(v));
const json = (v) => JSON.stringify(v === undefined ? null : v);

const toScore = (r) => r && {
  applicationId: r.application_id, reviewerId: r.reviewer_id, items: r.items || {}, total: Number(r.total), noteSealed: r.note_sealed || '', at: iso(r.at),
};
const toResult = (r) => r && {
  applicationId: r.application_id, roundId: r.round_id, programmeId: r.programme_id || null, rank: n(r.rank), outcome: r.outcome, total: n(r.total),
  publishedAt: iso(r.published_at), confirmBy: iso(r.confirm_by), offerKey: r.offer_key || null, offeredAt: iso(r.offered_at), caseId: r.case_id || null,
};
const toRanking = (r) => r && {
  roundId: r.round_id, caseId: r.case_id || null, status: r.status, digest: r.digest || '', counts: r.counts || {}, createdBy: r.created_by || null,
  createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), version: Number(r.version),
};
const toApplication = (r) => r && {
  id: r.id, number: r.number || null, roundId: r.round_id, programmeIds: r.programme_ids || [], applicantId: r.applicant_id, status: r.status, sentAt: iso(r.sent_at),
  caseId: r.case_id || null, idemKey: r.idem_key || null, idemHash: r.idem_hash || null, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), version: Number(r.version),
};

const FIELD_OF = { adm_scores_application_id_fkey: 'application', adm_rankings_round_id_fkey: 'round', adm_results_application_id_fkey: 'application', adm_results_offer_idx: 'offer' };

module.exports = function reviewMethods({ rows, one, inTransaction, ConflictError }) {
  const guard = async (fn) => {
    try {
      return await fn();
    } catch (err) {
      if (err && (err.code === '23505' || err.code === '23503') && FIELD_OF[String(err.constraint || '')]) throw new ConflictError(FIELD_OF[err.constraint]);
      throw err;
    }
  };
  function resultWhere({ roundId, programmeId, outcome, applicationIds, published } = {}, params) {
    const out = [];
    const outcomes = R.listOf(outcome);
    const ids = R.listOf(applicationIds);
    if (roundId) out.push(`round_id = $${params.push(String(roundId))}`);
    if (programmeId) out.push(`programme_id = $${params.push(String(programmeId))}`);
    if (outcomes) out.push(`outcome = ANY($${params.push(outcomes)}::text[])`);
    if (ids) out.push(`application_id = ANY($${params.push(ids)}::text[])`);
    if (published === true) out.push('published_at IS NOT NULL');
    if (published === false) out.push('published_at IS NULL');
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }
  const page = (params, { limit, offset }) => {
    const p = R.pageOf(limit, offset);
    return `LIMIT $${params.push(p.limit)} OFFSET $${params.push(p.offset)}`;
  };
  const statusFilter = (status, params, alias = 'a') => {
    const list = R.listOf(status);
    return list ? ` AND ${alias}.status = ANY($${params.push(list)}::text[])` : '';
  };
  const bump = `version = version + 1, updated_at = $2::timestamptz`;

  return {
    async saveScore(s) {
      const x = V.score(s);
      return guard(async () => toScore(await one(`INSERT INTO adm_scores (application_id, reviewer_id, items, total, note_sealed, at) VALUES ($1, $2, $3::jsonb, $4, $5, $6::timestamptz)
        ON CONFLICT (application_id, reviewer_id) DO UPDATE SET items = EXCLUDED.items, total = EXCLUDED.total, note_sealed = EXCLUDED.note_sealed, at = EXCLUDED.at RETURNING *`,
      [x.applicationId, x.reviewerId, json(x.items), x.total, x.noteSealed, x.at])));
    },
    async getScore(applicationId, reviewerId) {
      return toScore(await one('SELECT * FROM adm_scores WHERE application_id = $1 AND reviewer_id = $2', [String(applicationId), String(reviewerId)]));
    },
    async listScores({ applicationId, applicationIds, reviewerId, limit, offset } = {}) {
      const params = [];
      const out = [];
      const ids = R.listOf(applicationIds === undefined ? applicationId : applicationIds);
      const reviewers = R.listOf(reviewerId);
      if (ids) out.push(`application_id = ANY($${params.push(ids)}::text[])`);
      if (reviewers) out.push(`reviewer_id = ANY($${params.push(reviewers)}::text[])`);
      const w = out.length ? `WHERE ${out.join(' AND ')}` : '';
      return (await rows(`SELECT * FROM adm_scores ${w} ORDER BY application_id COLLATE "C", reviewer_id COLLATE "C" ${page(params, { limit, offset })}`, params)).map(toScore);
    },
    async scoreCounts({ roundId, reviewerIds, status } = {}) {
      const params = [String(roundId), (reviewerIds || []).map(String)];
      const f = statusFilter(status, params);
      const r = await one(`SELECT (SELECT count(*)::int FROM adm_applications a WHERE a.round_id = $1${f}) AS applications,
        (SELECT count(*)::int FROM adm_scores s JOIN adm_applications a ON a.id = s.application_id WHERE a.round_id = $1 AND s.reviewer_id = ANY($2::text[])${f}) AS scores`, params);
      return { applications: Number(r.applications), scores: Number(r.scores) };
    },
    async scoreTotals({ roundId, reviewerIds, status, limit, offset } = {}) {
      const params = [String(roundId), (reviewerIds || []).map(String)];
      const f = statusFilter(status, params);
      const list = await rows(`SELECT a.id, a.number, a.sent_at, a.programme_ids, a.status, a.applicant_id, count(s.reviewer_id)::int AS n, COALESCE(sum(s.total), 0) AS sum
        FROM adm_applications a LEFT JOIN adm_scores s ON s.application_id = a.id AND s.reviewer_id = ANY($2::text[])
        WHERE a.round_id = $1${f} GROUP BY a.id ORDER BY a.number COLLATE "C" NULLS LAST, a.created_at, a.id COLLATE "C" ${page(params, { limit, offset })}`, params);
      return list.map((r) => ({
        applicationId: r.id, number: r.number || null, sentAt: iso(r.sent_at), programmeIds: r.programme_ids || [], status: r.status, applicantId: r.applicant_id, n: Number(r.n), sum: Number(r.sum),
      }));
    },

    async getRanking(roundId) {
      return toRanking(await one('SELECT * FROM adm_rankings WHERE round_id = $1', [String(roundId)]));
    },
    async saveRanking(r, { expectedVersion = 0 } = {}) {
      return guard(async () => {
        if (!(Number(expectedVersion) || 0)) {
          const x = V.ranking(r);
          const made = await one(`INSERT INTO adm_rankings (round_id, case_id, status, digest, counts, created_by, created_at, updated_at, version)
            VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::timestamptz, now(), 1) ON CONFLICT (round_id) DO NOTHING RETURNING *`,
          [x.roundId, x.caseId, x.status, x.digest, json(x.counts), x.createdBy, x.createdAt]);
          if (!made) throw new ConflictError('version');
          return toRanking(made);
        }
        const cur = toRanking(await one('SELECT * FROM adm_rankings WHERE round_id = $1', [String(r.roundId)]));
        if (!cur || cur.version !== Number(expectedVersion)) throw new ConflictError('version');
        const x = V.ranking(r, cur);
        const saved = await one(`UPDATE adm_rankings SET case_id = $3, status = $4, digest = $5, counts = $6::jsonb, updated_at = now(), version = version + 1
          WHERE round_id = $1 AND version = $2 RETURNING *`, [x.roundId, Number(expectedVersion), x.caseId, x.status, x.digest, json(x.counts)]);
        if (!saved) throw new ConflictError('version');
        return toRanking(saved);
      });
    },

    async writeResults(roundId, list, { caseId = null } = {}) {
      const rowsIn = (Array.isArray(list) ? list : []).map((r) => V.result(roundId, { ...r, caseId }));
      if (new Set(rowsIn.map((r) => r.applicationId)).size !== rowsIn.length) throw new ConflictError('application');
      return guard(() => inTransaction(async (q) => {
        const [round] = await q('SELECT id FROM adm_rounds WHERE id = $1 FOR UPDATE', [String(roundId)]);
        if (!round) throw new ConflictError('round');
        const [had] = await q(`SELECT count(*)::int AS n, count(*) FILTER (WHERE published_at IS NOT NULL)::int AS published,
          count(*) FILTER (WHERE case_id = $2)::int AS same FROM adm_results WHERE round_id = $1`, [String(roundId), caseId]);
        if (Number(had.published)) throw new ConflictError('published');
        if (caseId && Number(had.n) && Number(had.same) === Number(had.n)) return { written: Number(had.n), again: true };
        const ids = rowsIn.map((r) => r.applicationId);
        const [mine] = await q('SELECT count(*)::int AS n FROM adm_applications WHERE id = ANY($1::text[]) AND round_id = $2', [ids, String(roundId)]);
        if (Number(mine.n) !== ids.length) throw new ConflictError('application');
        await q('DELETE FROM adm_results WHERE round_id = $1', [String(roundId)]);
        for (let i = 0; i < rowsIn.length; i += 1000) {
          const part = rowsIn.slice(i, i + 1000);
          await q(`INSERT INTO adm_results (application_id, round_id, programme_id, rank, outcome, total, case_id)
            SELECT x.a, $1, x.p, x.r, x.o, x.t, $2 FROM unnest($3::text[], $4::text[], $5::int[], $6::text[], $7::float8[]) AS x(a, p, r, o, t)`,
          [String(roundId), caseId, part.map((r) => r.applicationId), part.map((r) => r.programmeId), part.map((r) => r.rank), part.map((r) => r.outcome), part.map((r) => r.total)]);
        }
        return { written: rowsIn.length, again: false };
      }));
    },
    async getResult(applicationId) {
      return toResult(await one('SELECT * FROM adm_results WHERE application_id = $1', [String(applicationId)]));
    },
    async listResults({ limit, offset, ...filter } = {}) {
      const params = [];
      const w = resultWhere(filter, params);
      return (await rows(`SELECT * FROM adm_results ${w} ORDER BY programme_id COLLATE "C" NULLS LAST, rank NULLS LAST, application_id COLLATE "C" ${page(params, { limit, offset })}`, params)).map(toResult);
    },
    async countResults(filter = {}) {
      const params = [];
      return Number((await one(`SELECT count(*)::int AS n FROM adm_results ${resultWhere(filter, params)}`, params)).n);
    },
    async publishResults(roundId, { at, confirmBy = null } = {}) {
      const when = R.iso(at) || new Date().toISOString();
      return inTransaction(async (q) => {
        const done = await q(`UPDATE adm_results SET published_at = $2::timestamptz, confirm_by = CASE WHEN outcome = 'passed' THEN $3::timestamptz ELSE confirm_by END
          WHERE round_id = $1 AND published_at IS NULL RETURNING application_id`, [String(roundId), when, R.iso(confirmBy)]);
        if (!done.length) return 0;
        await q(`UPDATE adm_applications a SET status = r.outcome, version = a.version + 1, updated_at = $2::timestamptz FROM adm_results r
          WHERE r.application_id = a.id AND r.application_id = ANY($3::text[]) AND r.round_id = $1 AND a.status IN ('sent', 'reviewing')`, [String(roundId), when, done.map((x) => x.application_id)]);
        return done.length;
      });
    },
    async confirmSeat(applicationId, { at } = {}) {
      const when = R.iso(at) || new Date().toISOString();
      return inTransaction(async (q) => {
        const [first] = await q('SELECT programme_id FROM adm_results WHERE application_id = $1', [String(applicationId)]);
        if (!first || !first.programme_id) throw new ConflictError('status');
        const [p] = await q('SELECT id, seats FROM adm_programmes WHERE id = $1 FOR UPDATE', [first.programme_id]);
        const [a] = await q('SELECT * FROM adm_applications WHERE id = $1 FOR UPDATE', [String(applicationId)]);
        const [r] = await q('SELECT * FROM adm_results WHERE application_id = $1', [String(applicationId)]);
        if (!a || !r || !r.published_at || r.programme_id !== first.programme_id) throw new ConflictError('status');
        if (a.status === 'confirmed') return toApplication(a);
        if (a.status !== 'passed' || r.outcome !== 'passed') throw new ConflictError('status');
        if (r.confirm_by && new Date(r.confirm_by).toISOString() < when) throw new ConflictError('deadline');
        const [taken] = await q(`SELECT count(*)::int AS n FROM adm_results x JOIN adm_applications y ON y.id = x.application_id
          WHERE x.programme_id = $1 AND y.status IN ('confirmed', 'enrolled')`, [first.programme_id]);
        if (!p || Number(taken.n) >= Number(p.seats)) throw new ConflictError('seats');
        const [saved] = await q(`UPDATE adm_applications SET status = 'confirmed', ${bump} WHERE id = $1 RETURNING *`, [String(applicationId), when]);
        return toApplication(saved);
      });
    },
    async declineSeat(applicationId, { at, lapse = false } = {}) {
      const when = R.iso(at) || new Date().toISOString();
      return inTransaction(async (q) => {
        const [a] = await q('SELECT * FROM adm_applications WHERE id = $1 FOR UPDATE', [String(applicationId)]);
        const [r] = await q('SELECT * FROM adm_results WHERE application_id = $1', [String(applicationId)]);
        if (!a || !r || !r.published_at) throw new ConflictError('status');
        if (a.status === 'declined') return toApplication(a);
        if (lapse ? a.status !== 'passed' : !['passed', 'confirmed'].includes(a.status)) throw new ConflictError('status');
        const late = Boolean(r.confirm_by) && new Date(r.confirm_by).toISOString() < when;
        if (lapse ? !late : late) throw new ConflictError('deadline');
        const [saved] = await q(`UPDATE adm_applications SET status = 'declined', ${bump} WHERE id = $1 RETURNING *`, [String(applicationId), when]);
        return toApplication(saved);
      });
    },
    async offerSeats({ programmeId, at, confirmBy } = {}) {
      const when = R.iso(at) || new Date().toISOString();
      return guard(() => inTransaction(async (q) => {
        const [p] = await q('SELECT id, seats FROM adm_programmes WHERE id = $1 FOR UPDATE', [String(programmeId)]);
        if (!p) throw new ConflictError('programme');
        const [taken] = await q(`SELECT count(*)::int AS n FROM adm_results x JOIN adm_applications y ON y.id = x.application_id
          WHERE x.programme_id = $1 AND y.status = ANY($2::text[])`, [p.id, V.SEAT_HOLDERS]);
        const free = Number(p.seats) - Number(taken.n);
        if (free <= 0) return [];
        const [made] = await q('SELECT count(*)::int AS n FROM adm_results WHERE programme_id = $1 AND offer_key IS NOT NULL', [p.id]);
        const waiting = await q(`SELECT x.application_id FROM adm_results x JOIN adm_applications y ON y.id = x.application_id
          WHERE x.programme_id = $1 AND x.outcome = 'waitlist' AND x.published_at IS NOT NULL AND y.status = 'waitlist'
          ORDER BY x.rank NULLS LAST, x.application_id COLLATE "C" LIMIT $2 FOR UPDATE OF y`, [p.id, free]);
        let k = Number(made.n);
        const out = [];
        for (const w of waiting) {
          k += 1;
          const key = V.offerKey(p.id, k);
          const [seen] = await q('SELECT 1 AS x FROM adm_results WHERE offer_key = $1', [key]);
          if (seen) continue;
          await q(`UPDATE adm_results SET outcome = 'passed', offer_key = $2, offered_at = $3::timestamptz, confirm_by = $4::timestamptz WHERE application_id = $1`,
            [w.application_id, key, when, R.iso(confirmBy)]);
          await q(`UPDATE adm_applications SET status = 'passed', ${bump} WHERE id = $1`, [w.application_id, when]);
          out.push({ applicationId: w.application_id, offerKey: key });
        }
        return out;
      }));
    },
    async lapseSeats({ roundId, at } = {}) {
      const when = R.iso(at) || new Date().toISOString();
      const list = await rows(`UPDATE adm_applications a SET status = 'declined', version = a.version + 1, updated_at = $2::timestamptz FROM adm_results r
        WHERE r.application_id = a.id AND r.round_id = $1 AND r.published_at IS NOT NULL AND r.outcome = 'passed' AND r.confirm_by IS NOT NULL
        AND r.confirm_by < $2::timestamptz AND a.status = 'passed' RETURNING a.id, r.programme_id`, [String(roundId), when]);
      return list.map((x) => ({ applicationId: x.id, programmeId: x.programme_id }));
    },
  };
};
