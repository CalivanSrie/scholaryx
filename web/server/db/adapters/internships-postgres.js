'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const like = (q) => `%${String(q).normalize('NFC').trim().toLowerCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
const json = (v) => (v === undefined || v === null ? null : JSON.stringify(v));
const SEATED = "status IN ('approved', 'done')";

module.exports = function internshipsPostgres({ rows, one, inTransaction, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toCompany = (r) => r && {
    id: r.id, name: r.name || { en: '', th: '' }, registrationNo: r.registration_no || '', country: r.country, address: r.address || {}, website: r.website || null,
    contact: r.contact || {}, status: r.status, proposedBy: r.proposed_by || null, idemKey: r.idem_key || null, idemHash: r.idem_hash || null, version: Number(r.version) || 0,
    createdBy: r.created_by || null, createdAt: iso(r.created_at), updatedBy: r.updated_by || null, updatedAt: iso(r.updated_at),
  };
  const toPlacement = (r) => r && {
    id: r.id, companyId: r.company_id, unitId: r.unit_id, termId: r.term_id, kind: r.kind, title: r.title || { en: '', th: '' }, description: r.description || { en: '', th: '' },
    seats: Number(r.seats) || 0, fromDate: r.from_date, toDate: r.to_date, applyFrom: r.apply_from, applyTo: r.apply_to, unitIds: r.unit_ids || [], status: r.status,
    idemKey: r.idem_key || null, idemHash: r.idem_hash || null, version: Number(r.version) || 0, createdBy: r.created_by || null, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
    taken: r.taken === undefined ? 0 : Number(r.taken) || 0,
  };
  const toIntern = (r) => r && {
    id: r.id, studentId: r.student_id, unitId: r.unit_id, placementId: r.placement_id || null, companyId: r.company_id, termId: r.term_id, kind: r.kind, fromDate: r.from_date,
    toDate: r.to_date, role: r.role || '', status: r.status, caseId: r.case_id || null, supervisorId: r.supervisor_id || null, mentor: r.mentor || {}, criteria: r.criteria || [],
    linkHash: r.link_hash || null, linkExpiresAt: iso(r.link_expires_at), linkBy: r.link_by || null, linkAt: iso(r.link_at), mentorEval: r.mentor_eval || null,
    mentorWaived: r.mentor_waived || null, supervisorEval: r.supervisor_eval || null, result: r.result || null, resultBy: r.result_by || null, resultAt: iso(r.result_at),
    note: r.note || '', submittedAt: iso(r.submitted_at), decidedAt: iso(r.decided_at), supervisorAt: iso(r.supervisor_at), idemKey: r.idem_key || null, idemHash: r.idem_hash || null,
    version: Number(r.version) || 0, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
  const toLog = (r) => r && {
    internshipId: r.internship_id, week: Number(r.week), from: r.from_date, text: r.text || '', hours: Number(r.hours) || 0, status: r.status, submittedAt: iso(r.submitted_at),
    reviewedBy: r.reviewed_by || null, reviewedAt: iso(r.reviewed_at), comment: r.comment || '', version: Number(r.version) || 0,
  };
  const clash = (err) => {
    if (!err || err.code !== '23505') return null;
    const name = String(err.constraint || '');
    if (name.includes('registration')) return 'registration';
    if (name.includes('idem')) return 'idem';
    if (name.includes('link')) return 'link';
    if (name.includes('placed')) return 'already_placed';
    return 'version';
  };

  function companyWhere({ status, country, q, ids, idemKey, registrationNo } = {}, params) {
    const out = [];
    const statuses = asList(status);
    if (statuses) out.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (country) out.push(`country = $${params.push(String(country))}`);
    if (Array.isArray(ids)) out.push(`id = ANY($${params.push(ids.map(String))}::text[])`);
    if (idemKey) out.push(`idem_key = $${params.push(String(idemKey))}`);
    if (registrationNo) out.push(`lower(registration_no) = $${params.push(String(registrationNo).normalize('NFC').trim().toLowerCase())}`);
    if (q) {
      const n = params.push(like(q));
      out.push(`(lower(name->>'en') LIKE $${n} OR lower(name->>'th') LIKE $${n} OR lower(registration_no) LIKE $${n} OR lower(address->>'city') LIKE $${n})`);
    }
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  function placementWhere({ unitIds, termId, status, companyId, q, ids, idemKey, applyToBefore } = {}, params) {
    const out = [];
    if (Array.isArray(unitIds)) out.push(`p.unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    if (termId) out.push(`p.term_id = $${params.push(String(termId))}`);
    const statuses = asList(status);
    if (statuses) out.push(`p.status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (companyId) out.push(`p.company_id = $${params.push(String(companyId))}`);
    if (Array.isArray(ids)) out.push(`p.id = ANY($${params.push(ids.map(String))}::text[])`);
    if (idemKey) out.push(`p.idem_key = $${params.push(String(idemKey))}`);
    if (applyToBefore) out.push(`p.apply_to < $${params.push(String(applyToBefore))}`);
    if (q) {
      const n = params.push(like(q));
      out.push(`(lower(p.title->>'en') LIKE $${n} OR lower(p.title->>'th') LIKE $${n})`);
    }
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }
  const TAKEN = `(SELECT count(*)::int FROM scx_internships i WHERE i.placement_id = p.id AND i.${SEATED}) AS taken`;

  function openWhere({ unitIds = [], today = '', termId, q } = {}, params) {
    const out = ["p.status = 'open'", `p.apply_from <= $${params.push(String(today))}`, `p.apply_to >= $${params.length}`];
    out.push(`(jsonb_array_length(p.unit_ids) = 0 OR p.unit_ids ?| $${params.push((Array.isArray(unitIds) ? unitIds : []).map(String))}::text[])`);
    out.push("EXISTS (SELECT 1 FROM scx_intern_companies c WHERE c.id = p.company_id AND c.status = 'active')");
    if (termId) out.push(`p.term_id = $${params.push(String(termId))}`);
    if (q) {
      const n = params.push(like(q));
      out.push(`(lower(p.title->>'en') LIKE $${n} OR lower(p.title->>'th') LIKE $${n})`);
    }
    return `WHERE ${out.join(' AND ')}`;
  }

  function internWhere({ unitIds, studentId, exceptStudentId, supervisorId, placementId, companyId, termId, status, result, noSupervisor, q, ids, idemKey, decidedSince, supervisorSince, resultSince,
    mentorSince } = {}, params) {
    const out = [];
    if (Array.isArray(unitIds)) out.push(`i.unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    if (studentId) out.push(`i.student_id = $${params.push(String(studentId))}`);
    if (exceptStudentId) out.push(`i.student_id <> $${params.push(String(exceptStudentId))}`);
    if (supervisorId) out.push(`i.supervisor_id = $${params.push(String(supervisorId))}`);
    if (placementId) out.push(`i.placement_id = $${params.push(String(placementId))}`);
    if (companyId) out.push(`i.company_id = $${params.push(String(companyId))}`);
    if (termId) out.push(`i.term_id = $${params.push(String(termId))}`);
    const statuses = asList(status);
    if (statuses) out.push(`i.status = ANY($${params.push(statuses.map(String))}::text[])`);
    const results = asList(result);
    if (results) {
      const named = results.filter((r) => r !== 'none').map(String);
      const parts = [...(named.length ? [`i.result = ANY($${params.push(named)}::text[])`] : []), ...(results.includes('none') ? ['i.result IS NULL'] : [])];
      out.push(`(${parts.join(' OR ')})`);
    }
    if (noSupervisor === true) out.push('i.supervisor_id IS NULL');
    if (Array.isArray(ids)) out.push(`i.id = ANY($${params.push(ids.map(String))}::text[])`);
    if (idemKey) out.push(`i.idem_key = $${params.push(String(idemKey))}`);
    if (decidedSince) out.push(`i.decided_at >= $${params.push(decidedSince)}::timestamptz`);
    if (supervisorSince) out.push(`i.supervisor_at >= $${params.push(supervisorSince)}::timestamptz`);
    if (resultSince) out.push(`i.result_at >= $${params.push(resultSince)}::timestamptz`);
    if (mentorSince) out.push(`(i.mentor_eval->>'at')::timestamptz >= $${params.push(mentorSince)}::timestamptz`);
    if (q) {
      const n = params.push(like(q));
      out.push(`(lower(i.role) LIKE $${n} OR EXISTS (SELECT 1 FROM scx_users u WHERE u.id = i.student_id AND (lower(u.name) LIKE $${n} OR lower(u.student_id) LIKE $${n})))`);
    }
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  function logWhere({ internshipId, internshipIds, status, reviewedSince } = {}, params) {
    const out = [];
    if (internshipId) out.push(`internship_id = $${params.push(String(internshipId))}`);
    if (Array.isArray(internshipIds)) out.push(`internship_id = ANY($${params.push(internshipIds.map(String))}::text[])`);
    const statuses = asList(status);
    if (statuses) out.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (reviewedSince) out.push(`reviewed_at >= $${params.push(reviewedSince)}::timestamptz`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  const COMPANY_COLS = ['name', 'registration_no', 'country', 'address', 'website', 'contact', 'status', 'proposed_by', 'idem_key', 'idem_hash', 'created_by', 'updated_by'];
  const companyVals = (c) => [json(c.name || {}), c.registrationNo || '', String(c.country || ''), json(c.address || {}), c.website || null, json(c.contact || {}), c.status || 'active',
    c.proposedBy || null, c.idemKey || null, c.idemHash || null, c.createdBy || null, c.updatedBy || null];
  const PLACEMENT_COLS = ['company_id', 'unit_id', 'term_id', 'kind', 'title', 'description', 'seats', 'from_date', 'to_date', 'apply_from', 'apply_to', 'unit_ids', 'status', 'idem_key',
    'idem_hash', 'created_by'];
  const placementVals = (p) => [String(p.companyId), String(p.unitId), String(p.termId), p.kind, json(p.title || {}), json(p.description || {}), Number(p.seats) || 1, p.fromDate, p.toDate,
    p.applyFrom, p.applyTo, json(Array.isArray(p.unitIds) ? p.unitIds : []), p.status || 'draft', p.idemKey || null, p.idemHash || null, p.createdBy || null];
  const INTERN_COLS = ['student_id', 'unit_id', 'placement_id', 'company_id', 'term_id', 'kind', 'from_date', 'to_date', 'role', 'status', 'case_id', 'supervisor_id', 'mentor', 'criteria',
    'link_hash', 'link_expires_at', 'link_by', 'link_at', 'mentor_eval', 'mentor_waived', 'supervisor_eval', 'result', 'result_by', 'result_at', 'note', 'submitted_at', 'decided_at',
    'supervisor_at', 'idem_key', 'idem_hash'];
  const internVals = (i) => [String(i.studentId), String(i.unitId || ''), i.placementId || null, String(i.companyId), String(i.termId), i.kind, i.fromDate, i.toDate, i.role || '',
    i.status || 'draft', i.caseId || null, i.supervisorId || null, json(i.mentor || {}), json(Array.isArray(i.criteria) ? i.criteria : []), i.linkHash || null, i.linkExpiresAt || null,
    i.linkBy || null, i.linkAt || null, json(i.mentorEval || null), json(i.mentorWaived || null), json(i.supervisorEval || null), i.result || null, i.resultBy || null, i.resultAt || null,
    i.note || '', i.submittedAt || null, i.decidedAt || null, i.supervisorAt || null, i.idemKey || null, i.idemHash || null];
  const CASTS = { name: '::jsonb', address: '::jsonb', contact: '::jsonb', title: '::jsonb', description: '::jsonb', unit_ids: '::jsonb', mentor: '::jsonb', criteria: '::jsonb',
    mentor_eval: '::jsonb', mentor_waived: '::jsonb', supervisor_eval: '::jsonb', link_expires_at: '::timestamptz', link_at: '::timestamptz', result_at: '::timestamptz',
    submitted_at: '::timestamptz', decided_at: '::timestamptz', supervisor_at: '::timestamptz', reviewed_at: '::timestamptz' };
  const cast = (col, n) => `$${n}${CASTS[col] || ''}`;

  async function save(table, prefix, cols, vals, given, expectedVersion, map) {
    const expected = Number(expectedVersion) || 0;
    try {
      if (expected === 0) {
        const id = given.id || `${prefix}_${crypto.randomUUID()}`;
        const made = await one(`INSERT INTO ${table} (id, ${cols.join(', ')}, version, created_at, updated_at)
          VALUES ($1, ${cols.map((c, k) => cast(c, k + 2)).join(', ')}, 1, now(), now()) ON CONFLICT (id) DO NOTHING RETURNING *`, [id, ...vals]);
        if (!made) throw new ConflictError('version');
        return map(made);
      }
      const saved = await one(`UPDATE ${table} SET ${cols.map((c, k) => `${c} = ${cast(c, k + 2)}`).join(', ')}, version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $${cols.length + 2} RETURNING *`, [String(given.id), ...vals, expected]);
      if (!saved) throw new ConflictError('version');
      return map(saved);
    } catch (err) {
      const field = clash(err);
      if (field) throw new ConflictError(field);
      throw err;
    }
  }

  const placementById = async (id) => toPlacement(await one(`SELECT p.*, ${TAKEN} FROM scx_intern_placements p WHERE p.id = $1`, [String(id)]));

  return {
    async getInternCompany(id) {
      return toCompany(await one('SELECT * FROM scx_intern_companies WHERE id = $1', [String(id)]));
    },

    async listInternCompanies({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = companyWhere(filter, params);
      return (await rows(`SELECT * FROM scx_intern_companies ${w} ORDER BY lower(name->>'en'), id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toCompany);
    },

    async countInternCompanies(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_intern_companies ${companyWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveInternCompany(c, { expectedVersion = 0 } = {}) {
      return save('scx_intern_companies', 'ico', COMPANY_COLS, companyVals(c), c, expectedVersion, toCompany);
    },

    async getInternPlacement(id) {
      return placementById(id);
    },

    async listInternPlacements({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = placementWhere(filter, params);
      return (await rows(`SELECT p.*, ${TAKEN} FROM scx_intern_placements p ${w} ORDER BY p.created_at DESC, p.id DESC
        LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toPlacement);
    },

    async countInternPlacements(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_intern_placements p ${placementWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveInternPlacement(p, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      if (expected === 0) return placementById(await save('scx_intern_placements', 'ipl', PLACEMENT_COLS, placementVals(p), p, 0, (r) => r.id));
      let id = null;
      try {
        await inTransaction(async (q) => {
          await q('SELECT pg_advisory_xact_lock(hashtext($1))', [`ipl|${p.id}`]);
          const [t] = await q(`SELECT count(*)::int AS n FROM scx_internships WHERE placement_id = $1 AND ${SEATED}`, [String(p.id)]);
          if (Number(p.seats) < Number((t || {}).n || 0)) throw new ConflictError('seats_taken');
          const [saved] = await q(`UPDATE scx_intern_placements SET ${PLACEMENT_COLS.map((c, k) => `${c} = ${cast(c, k + 2)}`).join(', ')}, version = version + 1, updated_at = now()
            WHERE id = $1 AND version = $${PLACEMENT_COLS.length + 2} RETURNING id`, [String(p.id), ...placementVals(p), expected]);
          if (!saved) throw new ConflictError('version');
          id = saved.id;
        });
      } catch (err) {
        const field = clash(err);
        if (field) throw new ConflictError(field);
        throw err;
      }
      return placementById(id);
    },

    async placementsFor({ limit = 50, offset = 0, ...filter } = {}) {
      const params = [];
      const w = openWhere(filter, params);
      return (await rows(`SELECT p.*, ${TAKEN} FROM scx_intern_placements p ${w} ORDER BY p.apply_to, p.id
        LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toPlacement);
    },

    async countPlacementsFor(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_intern_placements p ${openWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async getInternship(id) {
      return toIntern(await one('SELECT * FROM scx_internships WHERE id = $1', [String(id)]));
    },

    async getInternshipByLink(hash) {
      if (typeof hash !== 'string' || !hash) return null;
      return toIntern(await one('SELECT * FROM scx_internships WHERE link_hash = $1', [hash]));
    },

    async listInternships({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = internWhere(filter, params);
      return (await rows(`SELECT i.* FROM scx_internships i ${w} ORDER BY i.created_at DESC, i.id DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params))
        .map(toIntern);
    },

    async countInternships(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_internships i ${internWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveInternship(i, { expectedVersion = 0 } = {}) {
      return save('scx_internships', 'int', INTERN_COLS, internVals(i), i, expectedVersion, toIntern);
    },

    async approveInternship({ id, expectedVersion, at = new Date().toISOString(), criteria = [] }) {
      let out = null;
      try {
        await inTransaction(async (q) => {
          const first = toIntern((await q('SELECT * FROM scx_internships WHERE id = $1', [String(id)]))[0] || null);
          if (!first) throw new ConflictError('version');
          if (first.placementId) await q('SELECT pg_advisory_xact_lock(hashtext($1))', [`ipl|${first.placementId}`]);
          const cur = toIntern((await q('SELECT * FROM scx_internships WHERE id = $1 FOR UPDATE', [String(id)]))[0] || null);
          if (!cur) throw new ConflictError('version');
          if (cur.status === 'approved') {
            out = { internship: cur, existing: true };
            return;
          }
          if (cur.status !== 'pending' || cur.version !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
          const [co] = await q('SELECT status FROM scx_intern_companies WHERE id = $1 FOR UPDATE', [String(cur.companyId)]);
          if (co && co.status === 'inactive') throw new ConflictError('company_inactive');
          if (cur.placementId) {
            const [p] = await q(`SELECT p.seats, ${TAKEN} FROM scx_intern_placements p WHERE p.id = $1`, [cur.placementId]);
            if (!p) throw new ConflictError('version');
            if (Number(p.taken) >= Number(p.seats)) throw new ConflictError('seats_full');
          }
          const [saved] = await q(`UPDATE scx_internships SET status = 'approved', criteria = $2::jsonb, decided_at = $3::timestamptz, version = version + 1, updated_at = $3::timestamptz
            WHERE id = $1 RETURNING *`, [cur.id, json(Array.isArray(criteria) ? criteria : []), at]);
          await q(`UPDATE scx_intern_companies SET status = 'active', version = version + 1, updated_at = $2::timestamptz WHERE id = $1 AND status = 'proposed'`, [cur.companyId, at]);
          out = { internship: toIntern(saved), existing: false };
        });
      } catch (err) {
        const field = clash(err);
        if (field) throw new ConflictError(field);
        throw err;
      }
      return out;
    },

    async submitMentorEvaluation({ hash, at = new Date().toISOString(), evaluation }) {
      const saved = typeof hash === 'string' && hash ? await one(`UPDATE scx_internships SET mentor_eval = $3::jsonb, link_hash = NULL, link_expires_at = NULL, version = version + 1,
        updated_at = $2::timestamptz WHERE link_hash = $1 AND link_expires_at > $2::timestamptz AND (mentor_eval IS NULL OR mentor_eval = 'null'::jsonb) AND status = 'approved' RETURNING *`, [hash, at, json(evaluation)]) : null;
      if (!saved) throw new ConflictError('link_used');
      return toIntern(saved);
    },

    async getInternLog(id, week) {
      return toLog(await one('SELECT * FROM scx_intern_logs WHERE internship_id = $1 AND week = $2', [String(id), Number(week) || 0]));
    },

    async listInternLogs({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = logWhere(filter, params);
      return (await rows(`SELECT * FROM scx_intern_logs ${w} ORDER BY internship_id, week LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toLog);
    },

    async countInternLogs(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_intern_logs ${logWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveInternLog(l, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      const vals = [String(l.internshipId), Number(l.week), l.from, l.text || '', Number(l.hours) || 0, l.status || 'draft', l.submittedAt || null, l.reviewedBy || null, l.reviewedAt || null,
        l.comment || ''];
      if (expected === 0) {
        const made = await one(`INSERT INTO scx_intern_logs (internship_id, week, from_date, text, hours, status, submitted_at, reviewed_by, reviewed_at, comment, version)
          VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8, $9::timestamptz, $10, 1) ON CONFLICT (internship_id, week) DO NOTHING RETURNING *`, vals);
        if (!made) throw new ConflictError('version');
        return toLog(made);
      }
      const saved = await one(`UPDATE scx_intern_logs SET from_date = $3, text = $4, hours = $5, status = $6, submitted_at = $7::timestamptz, reviewed_by = $8, reviewed_at = $9::timestamptz,
        comment = $10, version = version + 1 WHERE internship_id = $1 AND week = $2 AND version = $11 RETURNING *`, [...vals, expected]);
      if (!saved) throw new ConflictError('version');
      return toLog(saved);
    },

    async logCounts({ internshipIds = [] } = {}) {
      if (!Array.isArray(internshipIds) || !internshipIds.length) return [];
      return (await rows(`SELECT internship_id, count(*) FILTER (WHERE status = 'submitted')::int AS submitted, count(*) FILTER (WHERE status = 'reviewed')::int AS reviewed,
        coalesce(sum(hours) FILTER (WHERE status <> 'draft'), 0)::int AS hours FROM scx_intern_logs WHERE internship_id = ANY($1::text[]) GROUP BY internship_id ORDER BY internship_id`,
      [internshipIds.map(String)])).map((r) => ({ internshipId: r.internship_id, submitted: Number(r.submitted), reviewed: Number(r.reviewed), hours: Number(r.hours) }));
    },

    async internshipCounts({ unitIds, termId } = {}) {
      const params = [];
      const out = [];
      if (Array.isArray(unitIds)) out.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
      if (termId) out.push(`term_id = $${params.push(String(termId))}`);
      out.push("status <> 'draft'");
      return (await rows(`SELECT unit_id, status, result, count(*)::int AS n FROM scx_internships WHERE ${out.join(' AND ')}
        GROUP BY unit_id, status, result ORDER BY unit_id, status, coalesce(result, '')`, params)).map((r) => ({ unitId: r.unit_id, status: r.status, result: r.result || null, count: Number(r.n) }));
    },
  };
};
