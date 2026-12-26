'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const low = (v) => String(v || '').normalize('NFC').trim().toLowerCase();
const like = (q) => `%${low(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const big = (v) => {
  const n = typeof v === 'string' ? Number(v) : v;
  if (!Number.isSafeInteger(n)) throw new RangeError('scholarships: amount out of range');
  return n;
};
const json = (v) => JSON.stringify(v === undefined ? null : v);

module.exports = function scholarshipsPostgres({ rows, one, inTransaction, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toCall = (r) => r && {
    id: r.id, unitId: r.unit_id, code: r.code, name: r.name || { en: '', th: '' }, description: r.description || { en: '', th: '' }, sponsor: r.sponsor || '', kind: r.kind,
    amountSatang: big(r.amount_satang), currency: r.currency, awards: Number(r.awards), opensOn: r.opens_on, closesOn: r.closes_on, termId: r.term_id || null,
    eligibility: r.eligibility || { unitIds: [], admitYears: [], minGpax: null, showGpax: false }, documents: r.documents || [], committeeIds: r.committee_ids || [],
    minReviews: Number(r.min_reviews), advisorStep: r.advisor_step === true, status: r.status, announcedOn: r.announced_on || null, announcedAt: iso(r.announced_at),
    closedAt: iso(r.closed_at), idemKey: r.idem_key || null, idemHash: r.idem_hash || null, version: Number(r.version) || 0, createdBy: r.created_by || null, createdAt: iso(r.created_at),
    updatedBy: r.updated_by || null, updatedAt: iso(r.updated_at),
  };
  const toApp = (r) => r && {
    id: r.id, callId: r.call_id, studentId: r.student_id, unitId: r.unit_id || null, sealed: r.sealed || '', documents: r.documents || [], shareGpax: r.share_gpax === true,
    status: r.status, caseId: r.case_id || null, reviews: r.reviews || [], awardId: r.award_id || null, idemKey: r.idem_key || null, idemHash: r.idem_hash || null,
    version: Number(r.version) || 0, createdAt: iso(r.created_at), submittedAt: iso(r.submitted_at), decidedAt: iso(r.decided_at), updatedAt: iso(r.updated_at),
  };
  const toAward = (r) => r && {
    id: r.id, callId: r.call_id, applicationId: r.application_id, studentId: r.student_id, amountSatang: big(r.amount_satang), currency: r.currency, termId: r.term_id || null,
    kind: r.kind, payout: r.payout, creditKey: r.credit_key || null, creditStatus: r.credit_status || null, status: r.status, reason: r.reason || null, by: r.by_id, at: iso(r.at),
    endedBy: r.ended_by || null, endedAt: iso(r.ended_at), version: Number(r.version) || 0,
  };
  const unique = (err, name) => err && err.code === '23505' && String(err.constraint || '') === name;

  function callWhere({ unitIds, status, q, ids, committeeId, closesBefore, idemKey, code } = {}, params) {
    const out = [];
    if (Array.isArray(unitIds)) out.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    const statuses = asList(status);
    if (statuses) out.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (Array.isArray(ids)) out.push(`id = ANY($${params.push(ids.map(String))}::text[])`);
    if (committeeId) out.push(`$${params.push(String(committeeId))} = ANY(committee_ids)`);
    if (closesBefore) out.push(`closes_on < $${params.push(String(closesBefore))}`);
    if (idemKey) out.push(`idem_key = $${params.push(String(idemKey))}`);
    if (code) out.push(`lower(code) = $${params.push(low(code))}`);
    if (q) {
      const n = params.push(like(q));
      out.push(`(lower(code) LIKE $${n} OR lower(name->>'en') LIKE $${n} OR lower(name->>'th') LIKE $${n} OR lower(sponsor) LIKE $${n})`);
    }
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  function studentWhere({ unitIds, admitYear, today, q } = {}, params) {
    const out = ["status = 'open'"];
    if (today) out.push(`closes_on >= $${params.push(String(today))}`);
    out.push(`(cardinality(elig_units) = 0 OR elig_units && $${params.push((Array.isArray(unitIds) ? unitIds : []).map(String))}::text[])`);
    if (q) {
      const n = params.push(like(q));
      out.push(`(lower(code) LIKE $${n} OR lower(name->>'en') LIKE $${n} OR lower(name->>'th') LIKE $${n} OR lower(sponsor) LIKE $${n})`);
    }
    out.push(Number.isInteger(admitYear) ? `(cardinality(admit_years) = 0 OR $${params.push(admitYear)}::int = ANY(admit_years))` : 'cardinality(admit_years) = 0');
    return `WHERE ${out.join(' AND ')}`;
  }

  function appWhere({ callId, callIds, studentId, unitIds, status, caseId, q, ids, idemKey, notReviewedBy, excludeStudentId } = {}, params) {
    const out = [];
    if (callId) out.push(`a.call_id = $${params.push(String(callId))}`);
    if (Array.isArray(callIds)) out.push(`a.call_id = ANY($${params.push(callIds.map(String))}::text[])`);
    if (studentId) out.push(`a.student_id = $${params.push(String(studentId))}`);
    if (excludeStudentId) out.push(`a.student_id <> $${params.push(String(excludeStudentId))}`);
    if (Array.isArray(unitIds)) out.push(`a.unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    const statuses = asList(status);
    if (statuses) out.push(`a.status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (caseId) out.push(`a.case_id = $${params.push(String(caseId))}`);
    if (Array.isArray(ids)) out.push(`a.id = ANY($${params.push(ids.map(String))}::text[])`);
    if (idemKey) out.push(`a.idem_key = $${params.push(String(idemKey))}`);
    if (notReviewedBy) out.push(`NOT EXISTS (SELECT 1 FROM jsonb_array_elements(a.reviews) r WHERE r->>'by' = $${params.push(String(notReviewedBy))})`);
    if (q) {
      const n = params.push(like(q));
      out.push(`EXISTS (SELECT 1 FROM scx_users u WHERE u.id = a.student_id AND (lower(u.student_id) LIKE $${n} OR lower(u.name) LIKE $${n}))`);
    }
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  function awardWhere({ callId, callIds, studentId, unitIds, status, ids, applicationId, creditOpen, payout, excludeStudentId } = {}, params) {
    const out = [];
    if (callId) out.push(`w.call_id = $${params.push(String(callId))}`);
    if (Array.isArray(callIds)) out.push(`w.call_id = ANY($${params.push(callIds.map(String))}::text[])`);
    if (studentId) out.push(`w.student_id = $${params.push(String(studentId))}`);
    if (excludeStudentId) out.push(`w.student_id <> $${params.push(String(excludeStudentId))}`);
    if (Array.isArray(unitIds)) out.push(`EXISTS (SELECT 1 FROM scx_scholarship_calls c WHERE c.id = w.call_id AND c.unit_id = ANY($${params.push(unitIds.map(String))}::text[]))`);
    const statuses = asList(status);
    if (statuses) out.push(`w.status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (Array.isArray(ids)) out.push(`w.id = ANY($${params.push(ids.map(String))}::text[])`);
    if (applicationId) out.push(`w.application_id = $${params.push(String(applicationId))}`);
    if (payout) out.push(`w.payout = $${params.push(String(payout))}`);
    if (creditOpen) out.push("w.credit_key IS NOT NULL AND w.credit_status IS DISTINCT FROM 'withdrawn'");
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  const callVals = (c) => {
    const e = c.eligibility || { unitIds: [], admitYears: [], minGpax: null, showGpax: false };
    return [
      c.unitId, c.code, json(c.name || { en: '', th: '' }), json(c.description || { en: '', th: '' }), c.sponsor || '', c.kind, c.amountSatang, c.currency, c.awards, c.opensOn, c.closesOn,
      c.termId || null, json(e), (e.unitIds || []).map(String), (e.admitYears || []).map(Number), json(c.documents || []), (c.committeeIds || []).map(String), c.minReviews,
      c.advisorStep === true, c.status || 'draft', c.announcedOn || null, c.announcedAt || null, c.closedAt || null, c.updatedBy || c.createdBy || '',
    ];
  };
  const callConflict = (err) => {
    if (unique(err, 'scx_scholarship_calls_code_idx')) return new ConflictError('code');
    if (unique(err, 'scx_scholarship_calls_idem_idx')) return new ConflictError('idem');
    return err;
  };
  const appConflict = (err) => {
    if (unique(err, 'scx_scholarship_applications_one_idx')) return new ConflictError('applied');
    if (unique(err, 'scx_scholarship_applications_idem_idx')) return new ConflictError('idem');
    return err;
  };
  const callOpenQ = async (q, callId, today) => {
    const [c] = await q('SELECT status, opens_on, closes_on FROM scx_scholarship_calls WHERE id = $1 FOR SHARE', [String(callId)]);
    if (!c || c.status !== 'open' || c.opens_on > today || c.closes_on < today) throw new ConflictError('call_closed');
  };

  return {
    async getScholarshipCall(id) {
      return toCall(await one('SELECT * FROM scx_scholarship_calls WHERE id = $1', [String(id)]));
    },

    async listScholarshipCalls({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = callWhere(filter, params);
      return (await rows(`SELECT * FROM scx_scholarship_calls ${w} ORDER BY created_at DESC, id COLLATE "C" DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toCall);
    },

    async countScholarshipCalls(filter = {}) {
      const params = [];
      return Number((await one(`SELECT count(*)::int AS n FROM scx_scholarship_calls ${callWhere(filter, params)}`, params)).n);
    },

    async saveScholarshipCall(c, { expectedVersion = 0 } = {}) {
      const v = callVals(c);
      try {
        if (!(Number(expectedVersion) || 0)) {
          const id = c.id || `sc_${crypto.randomUUID()}`;
          const made = await one(`INSERT INTO scx_scholarship_calls (id, unit_id, code, name, description, sponsor, kind, amount_satang, currency, awards, opens_on, closes_on, term_id,
            eligibility, elig_units, admit_years, documents, committee_ids, min_reviews, advisor_step, status, announced_on, announced_at, closed_at, updated_by, idem_key, idem_hash,
            created_by, created_at, updated_at, version)
            VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15::text[], $16::int[], $17::jsonb, $18::text[], $19, $20, $21, $22,
              $23::timestamptz, $24::timestamptz, $25, $26, $27, $28, coalesce($29::timestamptz, now()), now(), 1)
            ON CONFLICT (id) DO NOTHING RETURNING *`, [id, ...v, c.idemKey || null, c.idemHash || null, c.createdBy || '', c.createdAt || null]);
          if (!made) throw new ConflictError('version');
          return toCall(made);
        }
        const update = [`UPDATE scx_scholarship_calls SET unit_id = $3, code = $4, name = $5::jsonb, description = $6::jsonb, sponsor = $7, kind = $8, amount_satang = $9,
          currency = $10, awards = $11, opens_on = $12, closes_on = $13, term_id = $14, eligibility = $15::jsonb, elig_units = $16::text[], admit_years = $17::int[], documents = $18::jsonb,
          committee_ids = $19::text[], min_reviews = $20, advisor_step = $21, status = $22, announced_on = $23, announced_at = $24::timestamptz, closed_at = $25::timestamptz,
          updated_by = $26, updated_at = now(), version = version + 1
          WHERE id = $1 AND version = $2 RETURNING *`, [String(c.id), Number(expectedVersion), ...v]];
        let saved = null;
        if (c.status === 'cancelled') {
          await inTransaction(async (q) => {
            await q('SELECT pg_advisory_xact_lock(hashtext($1))', [`sc|${c.id}`]);
            if ((await q("SELECT 1 FROM scx_scholarship_awards WHERE call_id = $1 AND status = 'active' LIMIT 1", [String(c.id)])).length) throw new ConflictError('has_awards');
            [saved] = await q(...update);
          });
        } else saved = await one(...update);
        if (!saved) throw new ConflictError('version');
        return toCall(saved);
      } catch (err) {
        throw callConflict(err);
      }
    },

    async callsForStudent({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = studentWhere(filter, params);
      return (await rows(`SELECT * FROM scx_scholarship_calls ${w} ORDER BY closes_on, id COLLATE "C" LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toCall);
    },

    async countCallsForStudent(filter = {}) {
      const params = [];
      return Number((await one(`SELECT count(*)::int AS n FROM scx_scholarship_calls ${studentWhere(filter, params)}`, params)).n);
    },

    async getScholarshipApplication(id) {
      return toApp(await one('SELECT * FROM scx_scholarship_applications WHERE id = $1', [String(id)]));
    },

    async listScholarshipApplications({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = appWhere(filter, params);
      return (await rows(`SELECT a.* FROM scx_scholarship_applications a ${w}
        ORDER BY a.submitted_at DESC NULLS LAST, a.created_at DESC, a.id COLLATE "C" DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toApp);
    },

    async countScholarshipApplications(filter = {}) {
      const params = [];
      return Number((await one(`SELECT count(*)::int AS n FROM scx_scholarship_applications a ${appWhere(filter, params)}`, params)).n);
    },

    async saveScholarshipApplication(a, { expectedVersion = 0, today = null } = {}) {
      try {
        if (!(Number(expectedVersion) || 0)) {
          const insert = [`INSERT INTO scx_scholarship_applications (id, call_id, student_id, unit_id, sealed, documents, share_gpax, status, case_id, reviews, award_id,
            idem_key, idem_hash, created_at, submitted_at, decided_at, updated_at, version)
            VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10::jsonb, $11, $12, $13, coalesce($14::timestamptz, now()), $15::timestamptz, $16::timestamptz, now(), 1)
            ON CONFLICT (id) DO NOTHING RETURNING *`, [
            a.id || `sa_${crypto.randomUUID()}`, String(a.callId), String(a.studentId), a.unitId || null, a.sealed || '', json(a.documents || []), a.shareGpax === true, a.status || 'draft',
            a.caseId || null, json(a.reviews || []), a.awardId || null, a.idemKey || null, a.idemHash || null, a.createdAt || null, a.submittedAt || null, a.decidedAt || null]];
          let made = null;
          if (today) {
            await inTransaction(async (q) => {
              await callOpenQ(q, a.callId, today);
              [made] = await q(...insert);
            });
          } else made = await one(...insert);
          if (!made) throw new ConflictError('version');
          return toApp(made);
        }
        const saved = await one(`UPDATE scx_scholarship_applications SET unit_id = $3, sealed = $4, documents = $5::jsonb, share_gpax = $6, status = $7, case_id = $8, reviews = coalesce($9::jsonb, reviews),
          award_id = $10, submitted_at = $11::timestamptz, decided_at = $12::timestamptz, updated_at = now(), version = version + 1
          WHERE id = $1 AND version = $2 RETURNING *`, [String(a.id), Number(expectedVersion), a.unitId || null, a.sealed || '', json(a.documents || []), a.shareGpax === true,
          a.status, a.caseId || null, a.reviews === undefined ? null : json(a.reviews || []), a.awardId || null, a.submittedAt || null, a.decidedAt || null]);
        if (!saved) throw new ConflictError('version');
        return toApp(saved);
      } catch (err) {
        const known = appConflict(err);
        if (known.field === 'applied' && a.idemKey && await one('SELECT 1 FROM scx_scholarship_applications WHERE idem_key = $1 AND id <> $2', [a.idemKey, String(a.id || '')])) throw new ConflictError('idem');
        throw known;
      }
    },

    async submitScholarshipApplication({ id, expectedVersion, maxOpen, at, unitId, caseId, today = null }) {
      let saved = null;
      await inTransaction(async (q) => {
        const [cur] = await q('SELECT student_id, call_id, version FROM scx_scholarship_applications WHERE id = $1', [String(id)]);
        if (!cur || Number(cur.version) !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
        await q('SELECT pg_advisory_xact_lock(hashtext($1))', [`sa|${cur.student_id}`]);
        if (today) await callOpenQ(q, cur.call_id, today);
        [saved] = await q(`UPDATE scx_scholarship_applications a SET status = 'submitted', submitted_at = $3::timestamptz, decided_at = NULL, unit_id = CASE WHEN $7::boolean THEN $5 ELSE a.unit_id END,
          case_id = CASE WHEN $8::boolean THEN $6 ELSE a.case_id END, updated_at = now(), version = a.version + 1
          WHERE a.id = $1 AND a.version = $2 AND (SELECT count(*) FROM scx_scholarship_applications o WHERE o.student_id = a.student_id AND o.status = 'submitted' AND o.id <> a.id
            AND NOT EXISTS (SELECT 1 FROM scx_scholarship_calls c WHERE c.id = o.call_id AND c.status = 'cancelled')) < $4
          RETURNING *`, [String(id), Number(expectedVersion), at, Number(maxOpen), unitId === undefined ? null : unitId, caseId === undefined ? null : caseId, unitId !== undefined, caseId !== undefined]);
        if (!saved) {
          const [again] = await q('SELECT version FROM scx_scholarship_applications WHERE id = $1', [String(id)]);
          throw new ConflictError(again && Number(again.version) === Number(expectedVersion) ? 'too_many' : 'version');
        }
      });
      return toApp(saved);
    },

    async saveScholarshipReview({ id, expectedVersion, review, members }) {
      const saved = await one(`UPDATE scx_scholarship_applications a SET reviews = coalesce((SELECT jsonb_agg(r ORDER BY n) FROM jsonb_array_elements(a.reviews) WITH ORDINALITY AS x(r, n)
          WHERE r->>'by' <> $3), '[]'::jsonb) || jsonb_build_array($4::jsonb), updated_at = now()
        WHERE a.id = $1 AND a.version = $2
          AND (SELECT count(*) FROM jsonb_array_elements(a.reviews) r WHERE r->>'by' <> $3 AND ($5::text[] IS NULL OR r->>'by' = ANY($5::text[]))) < 20
          AND (SELECT count(*) FROM jsonb_array_elements(a.reviews) r WHERE r->>'by' <> $3) < 100 RETURNING *`,
      [String(id), Number(expectedVersion) || 0, String(review.by), json(review), Array.isArray(members) ? members.map(String) : null]);
      if (!saved) {
        const cur = await one('SELECT version FROM scx_scholarship_applications WHERE id = $1', [String(id)]);
        throw new ConflictError(cur && Number(cur.version) === Number(expectedVersion) ? 'reviews_full' : 'version');
      }
      return toApp(saved);
    },

    async createScholarshipAward({ award, max }) {
      let out = null;
      await inTransaction(async (q) => {
        await q('SELECT pg_advisory_xact_lock(hashtext($1))', [`sc|${award.callId}`]);
        const [found] = await q("SELECT * FROM scx_scholarship_awards WHERE application_id = $1 AND status = 'active'", [String(award.applicationId)]);
        if (found) {
          out = { ...toAward(found), existing: true };
          return;
        }
        const [call] = await q('SELECT status FROM scx_scholarship_calls WHERE id = $1', [String(award.callId)]);
        if (call && call.status === 'cancelled') throw new ConflictError('call_cancelled');
        const [app] = await q('SELECT status, call_id FROM scx_scholarship_applications WHERE id = $1 FOR UPDATE', [String(award.applicationId)]);
        if (!app || app.status !== 'submitted' || app.call_id !== award.callId) throw new ConflictError('version');
        const [{ n }] = await q("SELECT count(*)::int AS n FROM scx_scholarship_awards WHERE call_id = $1 AND status = 'active'", [String(award.callId)]);
        if (Number(n) >= Number(max)) throw new ConflictError('awards_full');
        const [made] = await q(`INSERT INTO scx_scholarship_awards (id, call_id, application_id, student_id, amount_satang, currency, term_id, kind, payout, credit_key, credit_status,
          status, reason, by_id, at, version) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'active', NULL, $12, coalesce($13::timestamptz, now()), 1) RETURNING *`, [
          award.id || `saw_${crypto.randomUUID()}`, String(award.callId), String(award.applicationId), String(award.studentId), award.amountSatang, award.currency, award.termId || null,
          award.kind, award.payout || 'outside', award.creditKey || null, award.creditStatus || null, String(award.by || ''), award.at || null]);
        await q(`UPDATE scx_scholarship_applications SET status = 'awarded', award_id = $2, decided_at = $3::timestamptz, updated_at = now(), version = version + 1 WHERE id = $1`,
          [String(award.applicationId), made.id, made.at]);
        out = { ...toAward(made), existing: false };
      });
      return out;
    },

    async getScholarshipAward(id) {
      return toAward(await one('SELECT * FROM scx_scholarship_awards w WHERE id = $1', [String(id)]));
    },

    async listScholarshipAwards({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = awardWhere(filter, params);
      return (await rows(`SELECT w.* FROM scx_scholarship_awards w ${w} ORDER BY w.at DESC, w.id COLLATE "C" DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toAward);
    },

    async countScholarshipAwards(filter = {}) {
      const params = [];
      return Number((await one(`SELECT count(*)::int AS n FROM scx_scholarship_awards w ${awardWhere(filter, params)}`, params)).n);
    },

    async saveScholarshipAward(a, { expectedVersion }) {
      const saved = await one(`UPDATE scx_scholarship_awards SET payout = coalesce($3, payout), credit_key = CASE WHEN $4::boolean THEN $5 ELSE credit_key END,
        credit_status = CASE WHEN $6::boolean THEN $7 ELSE credit_status END, status = coalesce($8, status), reason = CASE WHEN $9::boolean THEN $10 ELSE reason END,
        ended_by = CASE WHEN $11::boolean THEN $12 ELSE ended_by END, ended_at = CASE WHEN $13::boolean THEN $14::timestamptz ELSE ended_at END, version = version + 1
        WHERE id = $1 AND version = $2 RETURNING *`, [
        String(a.id), Number(expectedVersion) || 0, a.payout === undefined ? null : a.payout, a.creditKey !== undefined, a.creditKey === undefined ? null : a.creditKey,
        a.creditStatus !== undefined, a.creditStatus === undefined ? null : a.creditStatus, a.status === undefined ? null : a.status, a.reason !== undefined, a.reason === undefined ? null : a.reason,
        a.endedBy !== undefined, a.endedBy === undefined ? null : a.endedBy, a.endedAt !== undefined, a.endedAt === undefined ? null : a.endedAt]);
      if (!saved) throw new ConflictError('version');
      return toAward(saved);
    },

    async scholarshipCounts({ unitIds, callIds, excludeStudentId } = {}) {
      const params = [];
      const where = [];
      const other = excludeStudentId ? `AND student_id <> $${params.push(String(excludeStudentId))}` : '';
      if (excludeStudentId) where.push(`a.student_id <> $${params.length}`);
      if (Array.isArray(unitIds)) where.push(`c.unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
      if (Array.isArray(callIds)) where.push(`c.id = ANY($${params.push(callIds.map(String))}::text[])`);
      const list = await rows(`SELECT a.call_id, a.status, count(*)::int AS n, coalesce(w.awards, 0)::int AS awards, coalesce(w.total, 0)::bigint AS total
        FROM scx_scholarship_applications a
        JOIN scx_scholarship_calls c ON c.id = a.call_id
        LEFT JOIN (SELECT call_id, count(*) AS awards, sum(amount_satang) AS total FROM scx_scholarship_awards WHERE status = 'active' ${other} GROUP BY call_id) w ON w.call_id = a.call_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        GROUP BY a.call_id, a.status, w.awards, w.total
        ORDER BY a.call_id COLLATE "C", a.status COLLATE "C"`, params);
      return list.map((r) => ({ callId: r.call_id, status: r.status, count: Number(r.n), awards: Number(r.awards), awardedSatang: big(r.total) }));
    },
  };
};
