'use strict';

const fs = require('node:fs');
const path = require('node:path');
const R = require('./rows');
const AR = require('./apply-rows');
const { openPool } = require('../pool');

const SCHEMA = path.join(__dirname, '..', 'schema.admissions.postgres.sql');
const json = (v) => JSON.stringify(v === undefined ? null : v);
const iso = (v) => (v ? new Date(v).toISOString() : null);
const n = (v) => (v === null || v === undefined ? null : Number(v));

const toRound = (r) => r && {
  id: r.id, code: r.code, unitId: r.unit_id || null, name: R.multi(r.name), kind: r.kind, academicYear: n(r.academic_year), opensAt: iso(r.opens_at), closesAt: iso(r.closes_at), announceAt: iso(r.announce_at),
  confirmBy: iso(r.confirm_by), status: r.status, committeeIds: r.committee_ids || [], scoreItems: r.score_items || [], passScore: n(r.pass_score), privacyNotice: R.multi(r.privacy_notice, R.NOTICE_MAX), idemKey: r.idem_key || null,
  idemHash: r.idem_hash || null, createdBy: r.created_by || null, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), version: Number(r.version),
};
const toProgramme = (r) => r && {
  id: r.id, roundId: r.round_id, curriculumId: r.curriculum_id || null, majorId: r.major_id || null, level: r.level || null, programType: r.program_type || null,
  seats: Number(r.seats), waitlist: Number(r.waitlist), minQualification: r.min_qualification || null, sort: Number(r.sort), createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at), version: Number(r.version),
};
const toDocument = (r) => r && { roundId: r.round_id, key: r.key, name: R.multi(r.name), required: r.required === true, purpose: r.purpose, sort: Number(r.sort) };
const toApplicant = (r) => r && {
  id: r.id, emailHash: r.email_hash, emailSealed: r.email_sealed || '', sealed: r.sealed || '', lang: r.lang || null, lastSignInAt: iso(r.last_sign_in_at),
  createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), version: Number(r.version),
};
const toApplication = (r) => r && {
  id: r.id, number: r.number || null, roundId: r.round_id, programmeIds: r.programme_ids || [], applicantId: r.applicant_id, status: r.status, sentAt: iso(r.sent_at),
  caseId: r.case_id || null, idemKey: r.idem_key || null, idemHash: r.idem_hash || null, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at), version: Number(r.version),
};
const toFile = (r) => r && { id: r.id, applicationId: r.application_id, docKey: r.doc_key, size: Number(r.size), sha256: r.sha256, at: iso(r.at) };
const toCode = (r) => r && { id: r.id, applicantId: r.applicant_id, codeHash: r.code_hash, expiresAt: iso(r.expires_at), tries: Number(r.tries), createdAt: iso(r.created_at) };
const toSession = (r) => r && { id: r.id, applicantId: r.applicant_id, createdAt: iso(r.created_at), lastSeenAt: iso(r.last_seen_at), expiresAt: iso(r.expires_at) };
const UNUSED_FILE = `(NOT EXISTS (SELECT 1 FROM adm_documents d WHERE d.round_id = a.round_id AND d.key = f.doc_key)
  OR EXISTS (SELECT 1 FROM adm_files g WHERE g.application_id = f.application_id AND g.doc_key = f.doc_key AND (g.at > f.at OR (g.at = f.at AND g.id COLLATE "C" > f.id COLLATE "C"))))`;
const toAudit = (r) => r && { id: r.id, at: iso(r.at), action: r.action, roundId: r.round_id || null, applicationId: r.application_id || null, by: r.by_id || null, detail: r.detail || {} };

module.exports = async function createAdmissionsPostgres(options, { ConflictError }) {
  try {
    require('pg');
  } catch {
    throw new Error('The admissions database needs the "pg" package. Run in web/: npm ci');
  }
  if (!options.url) throw new Error('admissions postgres: no address');
  const pool = openPool({ url: options.url, max: options.poolSize || 5, ssl: options.ssl, sslRejectUnauthorized: options.sslRejectUnauthorized, label: 'db:admissions' });
  try {
    await pool.query('SELECT 1');
  } catch (err) {
    await pool.end().catch(() => {});
    throw err;
  }
  const schemaUpgrade = { auto: options.autoUpgrade !== false && process.env.SCX_DB_AUTO_UPGRADE !== '0', ok: null };
  if (schemaUpgrade.auto) {
    try {
      await pool.query(fs.readFileSync(SCHEMA, 'utf8'));
      schemaUpgrade.ok = true;
    } catch (err) {
      schemaUpgrade.ok = false;
      console.error(`[db:admissions] ERROR: the admissions tables were NOT brought up to date (${err.message}); none of this update's new admissions tables or columns were added. Run schema.admissions.postgres.sql as the table owner (or set SCX_DB_AUTO_UPGRADE=0 if the app's database user may not change tables). System health shows this until it is fixed and the server restarts.`);
    }
  }

  const rows = (text, params) => pool.query(text, params).then((r) => r.rows);
  const one = async (text, params) => (await rows(text, params))[0] || null;
  async function inTransaction(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const out = await fn((text, params) => client.query(text, params).then((r) => r.rows));
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  const FIELD_OF = {
    adm_rounds_code_idx: 'code', adm_rounds_idem_idx: 'idem', adm_applicants_email_idx: 'email', adm_applications_one_idx: 'applied',
    adm_applications_number_idx: 'number', adm_applications_idem_idx: 'idem', adm_files_pkey: 'id',
    adm_programmes_round_id_fkey: 'round', adm_documents_round_id_fkey: 'round', adm_applications_round_id_fkey: 'round',
    adm_applications_applicant_id_fkey: 'applicant', adm_files_application_id_fkey: 'application',
    adm_codes_applicant_id_fkey: 'applicant', adm_sessions_applicant_id_fkey: 'applicant', adm_sessions_pkey: 'id',
  };
  const mapped = (err) => {
    if (err && (err.code === '23505' || err.code === '23503')) {
      const field = FIELD_OF[String(err.constraint || '')];
      if (field) return new ConflictError(field);
    }
    return err;
  };
  const guard = async (fn) => {
    try {
      return await fn();
    } catch (err) {
      throw mapped(err);
    }
  };

  function roundWhere({ ids, unitIds, status, kind, code, openAt } = {}, params) {
    const out = [];
    const idList = R.listOf(ids);
    const units = R.listOf(unitIds);
    const statuses = R.listOf(status);
    const kinds = R.listOf(kind);
    if (idList) out.push(`id = ANY($${params.push(idList)}::text[])`);
    if (units) out.push(`unit_id = ANY($${params.push(units)}::text[])`);
    if (statuses) out.push(`status = ANY($${params.push(statuses)}::text[])`);
    if (kinds) out.push(`kind = ANY($${params.push(kinds)}::text[])`);
    if (code) out.push(`lower(code) = lower($${params.push(String(code))})`);
    if (openAt) {
      const i = params.push(R.iso(openAt));
      out.push(`opens_at <= $${i}::timestamptz AND closes_at > $${i}::timestamptz`);
    }
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }
  function appWhere({ ids, roundId, roundIds, applicantId, status, programmeId, numbered } = {}, params) {
    const out = [];
    const idList = R.listOf(ids);
    const rounds = R.listOf(roundIds === undefined ? roundId : roundIds);
    const statuses = R.listOf(status);
    if (idList) out.push(`id = ANY($${params.push(idList)}::text[])`);
    if (rounds) out.push(`round_id = ANY($${params.push(rounds)}::text[])`);
    if (applicantId) out.push(`applicant_id = $${params.push(String(applicantId))}`);
    if (statuses) out.push(`status = ANY($${params.push(statuses)}::text[])`);
    if (programmeId) out.push(`programme_ids @> ARRAY[$${params.push(String(programmeId))}]::text[]`);
    if (numbered === true) out.push('number IS NOT NULL');
    if (numbered === false) out.push('number IS NULL');
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }
  const page = (params, { limit, offset }) => {
    const p = R.pageOf(limit, offset);
    return `LIMIT $${params.push(p.limit)} OFFSET $${params.push(p.offset)}`;
  };

  async function replay(table, toRow, row) {
    if (!row.idemKey) return null;
    const seen = await one(`SELECT * FROM ${table} WHERE idem_key = $1`, [row.idemKey]);
    if (!seen) return null;
    if ((seen.idem_hash || null) !== row.idemHash) throw new ConflictError('idempotency_mismatch');
    return toRow(seen);
  }

  async function allocate(q, roundId) {
    const [r] = await q('SELECT code FROM adm_rounds WHERE id = $1', [String(roundId)]);
    if (!r) throw new ConflictError('round');
    const [c] = await q('INSERT INTO adm_counters (round_id, seq) VALUES ($1, 1) ON CONFLICT (round_id) DO UPDATE SET seq = adm_counters.seq + 1 RETURNING seq', [String(roundId)]);
    return R.numberOf(r.code, Number(c.seq));
  }

  const roundVals = (x) => [x.code, x.unitId, json(x.name), x.kind, x.opensAt, x.closesAt, x.announceAt, x.confirmBy, x.status, x.committeeIds, json(x.scoreItems), x.passScore, json(x.privacyNotice), x.academicYear];
  const programmeVals = (x) => [x.curriculumId, x.majorId, x.level, x.programType, x.seats, x.waitlist, x.minQualification, x.sort];
  const applicantVals = (x) => [x.emailHash, x.emailSealed, x.sealed, x.lang, x.lastSignInAt];

  return {
    name: 'postgres',
    kind: 'admissions',
    close: () => pool.end(),
    pool,
    schemaState: () => ({ auto: schemaUpgrade.auto, ok: schemaUpgrade.ok }),

    async getRound(id) {
      return toRound(await one('SELECT * FROM adm_rounds WHERE id = $1', [String(id)]));
    },
    async getRoundByCode(code) {
      return toRound(await one('SELECT * FROM adm_rounds WHERE lower(code) = lower($1)', [String(code)]));
    },
    async listRounds({ limit, offset, ...filter } = {}) {
      const params = [];
      const w = roundWhere(filter, params);
      return (await rows(`SELECT * FROM adm_rounds ${w} ORDER BY opens_at DESC NULLS LAST, code COLLATE "C", id COLLATE "C" ${page(params, { limit, offset })}`, params)).map(toRound);
    },
    async countRounds(filter = {}) {
      const params = [];
      return Number((await one(`SELECT count(*)::int AS n FROM adm_rounds ${roundWhere(filter, params)}`, params)).n);
    },
    async saveRound(r, { expectedVersion = 0 } = {}) {
      return guard(async () => {
        if (!(Number(expectedVersion) || 0)) {
          const x = R.round(r);
          if (!x.code) throw new TypeError('admissions: round code missing');
          const again = await replay('adm_rounds', toRound, x);
          if (again) return again;
          const made = await one(`INSERT INTO adm_rounds (id, code, unit_id, name, kind, opens_at, closes_at, announce_at, confirm_by, status, committee_ids, score_items, pass_score,
            privacy_notice, academic_year, idem_key, idem_hash, created_by, created_at, updated_at, version)
            VALUES ($1, $2, $3, $4::jsonb, $5, $6::timestamptz, $7::timestamptz, $8::timestamptz, $9::timestamptz, $10, $11::text[], $12::jsonb, $13, $14::jsonb, $15, $16, $17, $18, $19::timestamptz, now(), 1)
            ON CONFLICT DO NOTHING RETURNING *`, [x.id, ...roundVals(x), x.idemKey, x.idemHash, x.createdBy, x.createdAt]);
          if (made) return toRound(made);
          const again2 = await replay('adm_rounds', toRound, x);
          if (again2) return again2;
          if (await one('SELECT 1 FROM adm_rounds WHERE id = $1', [x.id])) throw new ConflictError('version');
          throw new ConflictError('code');
        }
        const cur = toRound(await one('SELECT * FROM adm_rounds WHERE id = $1', [String(r.id)]));
        if (!cur || cur.version !== Number(expectedVersion)) throw new ConflictError('version');
        const x = R.round(r, cur);
        if (!x.code) throw new TypeError('admissions: round code missing');
        const saved = await one(`UPDATE adm_rounds SET code = $3, unit_id = $4, name = $5::jsonb, kind = $6, opens_at = $7::timestamptz, closes_at = $8::timestamptz,
          announce_at = $9::timestamptz, confirm_by = $10::timestamptz, status = $11, committee_ids = $12::text[], score_items = $13::jsonb, pass_score = $14,
          privacy_notice = $15::jsonb, academic_year = $16, updated_at = now(), version = version + 1 WHERE id = $1 AND version = $2 RETURNING *`, [x.id, Number(expectedVersion), ...roundVals(x)]);
        if (!saved) throw new ConflictError('version');
        return toRound(saved);
      });
    },

    async deleteRound(id, { expectedVersion = 0 } = {}) {
      return guard(() => inTransaction(async (q) => {
        const [cur] = await q('SELECT status, version FROM adm_rounds WHERE id = $1 FOR UPDATE', [String(id)]);
        if (!cur || Number(cur.version) !== Number(expectedVersion)) throw new ConflictError('version');
        if (cur.status !== 'draft') throw new ConflictError('status');
        if ((await q('SELECT 1 FROM adm_applications WHERE round_id = $1 LIMIT 1', [String(id)])).length) throw new ConflictError('applications');
        await q('DELETE FROM adm_counters WHERE round_id = $1', [String(id)]);
        await q('DELETE FROM adm_rounds WHERE id = $1', [String(id)]);
        return true;
      }));
    },

    async listProgrammes(roundId) {
      return (await rows('SELECT * FROM adm_programmes WHERE round_id = $1 ORDER BY sort, created_at, id COLLATE "C"', [String(roundId)])).map(toProgramme);
    },
    async saveProgramme(p, { expectedVersion = 0 } = {}) {
      return guard(async () => {
        if (!(Number(expectedVersion) || 0)) {
          const x = R.programme(p);
          const made = await one(`INSERT INTO adm_programmes (id, round_id, curriculum_id, major_id, level, program_type, seats, waitlist, min_qualification, sort, created_at, updated_at, version)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz, now(), 1) ON CONFLICT (id) DO NOTHING RETURNING *`, [x.id, x.roundId, ...programmeVals(x), x.createdAt]);
          if (!made) throw new ConflictError('version');
          return toProgramme(made);
        }
        const cur = toProgramme(await one('SELECT * FROM adm_programmes WHERE id = $1', [String(p.id)]));
        if (!cur || cur.version !== Number(expectedVersion)) throw new ConflictError('version');
        const x = R.programme(p, cur);
        const saved = await one(`UPDATE adm_programmes SET curriculum_id = $3, major_id = $4, level = $5, program_type = $6, seats = $7, waitlist = $8, min_qualification = $9, sort = $10,
          updated_at = now(), version = version + 1 WHERE id = $1 AND version = $2 RETURNING *`, [x.id, Number(expectedVersion), ...programmeVals(x)]);
        if (!saved) throw new ConflictError('version');
        return toProgramme(saved);
      });
    },

    async listRoundDocuments(roundId) {
      return (await rows('SELECT * FROM adm_documents WHERE round_id = $1 ORDER BY sort, key COLLATE "C"', [String(roundId)])).map(toDocument);
    },
    async saveRoundDocuments(roundId, docs) {
      const list = (Array.isArray(docs) ? docs : []).map((d, i) => R.roundDocument(roundId, d, i));
      if (new Set(list.map((d) => d.key)).size !== list.length) throw new ConflictError('key');
      return guard(() => inTransaction(async (q) => {
        const [r] = await q('SELECT id FROM adm_rounds WHERE id = $1 FOR UPDATE', [String(roundId)]);
        if (!r) throw new ConflictError('round');
        await q('DELETE FROM adm_documents WHERE round_id = $1', [String(roundId)]);
        const out = [];
        for (const d of list) {
          const [row] = await q('INSERT INTO adm_documents (round_id, key, name, required, purpose, sort) VALUES ($1, $2, $3::jsonb, $4, $5, $6) RETURNING *',
            [d.roundId, d.key, json(d.name), d.required, d.purpose, d.sort]);
          out.push(toDocument(row));
        }
        return out;
      }));
    },

    async getApplicant(id) {
      return toApplicant(await one('SELECT * FROM adm_applicants WHERE id = $1', [String(id)]));
    },
    async getApplicantByEmailHash(hash) {
      return toApplicant(await one('SELECT * FROM adm_applicants WHERE email_hash = $1', [String(hash)]));
    },
    async saveApplicant(a, { expectedVersion = 0 } = {}) {
      return guard(async () => {
        if (!(Number(expectedVersion) || 0)) {
          const x = R.applicant(a);
          const made = await one(`INSERT INTO adm_applicants (id, email_hash, email_sealed, sealed, lang, last_sign_in_at, created_at, updated_at, version)
            VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, now(), 1) ON CONFLICT DO NOTHING RETURNING *`, [x.id, ...applicantVals(x), x.createdAt]);
          if (made) return toApplicant(made);
          if (await one('SELECT 1 FROM adm_applicants WHERE id = $1', [x.id])) throw new ConflictError('version');
          throw new ConflictError('email');
        }
        const cur = toApplicant(await one('SELECT * FROM adm_applicants WHERE id = $1', [String(a.id)]));
        if (!cur || cur.version !== Number(expectedVersion)) throw new ConflictError('version');
        const x = R.applicant(a, cur);
        const saved = await one(`UPDATE adm_applicants SET email_hash = $3, email_sealed = $4, sealed = $5, lang = $6, last_sign_in_at = $7::timestamptz, updated_at = now(),
          version = version + 1 WHERE id = $1 AND version = $2 RETURNING *`, [x.id, Number(expectedVersion), ...applicantVals(x)]);
        if (!saved) throw new ConflictError('version');
        return toApplicant(saved);
      });
    },

    async getApplication(id) {
      return toApplication(await one('SELECT * FROM adm_applications WHERE id = $1', [String(id)]));
    },
    async getApplicationByNumber(number) {
      return toApplication(await one('SELECT * FROM adm_applications WHERE number = $1', [String(number)]));
    },
    async listApplications({ limit, offset, ...filter } = {}) {
      const params = [];
      const w = appWhere(filter, params);
      return (await rows(`SELECT * FROM adm_applications ${w} ORDER BY number COLLATE "C" NULLS LAST, created_at, id COLLATE "C" ${page(params, { limit, offset })}`, params)).map(toApplication);
    },
    async countApplications(filter = {}) {
      const params = [];
      return Number((await one(`SELECT count(*)::int AS n FROM adm_applications ${appWhere(filter, params)}`, params)).n);
    },
    async saveApplication(a, { expectedVersion = 0, assignNumber = false } = {}) {
      const create = !(Number(expectedVersion) || 0);
      if (create) {
        const again = await replay('adm_applications', toApplication, R.application(a));
        if (again) return again;
      }
      let replayed = null;
      const saved = await guard(() => inTransaction(async (q) => {
        let row;
        if (create) {
          const x = R.application(a);
          [row] = await q(`INSERT INTO adm_applications (id, number, round_id, programme_ids, applicant_id, status, sent_at, case_id, idem_key, idem_hash, created_at, updated_at, version)
            VALUES ($1, NULL, $2, $3::text[], $4, $5, $6::timestamptz, $7, $8, $9, $10::timestamptz, now(), 1) ON CONFLICT DO NOTHING RETURNING *`,
          [x.id, x.roundId, x.programmeIds, x.applicantId, x.status, x.sentAt, x.caseId, x.idemKey, x.idemHash, x.createdAt]);
          if (!row) {
            if (x.idemKey) {
              const [seen] = await q('SELECT * FROM adm_applications WHERE idem_key = $1', [x.idemKey]);
              if (seen) {
                if ((seen.idem_hash || null) !== x.idemHash) throw new ConflictError('idempotency_mismatch');
                replayed = toApplication(seen);
                return null;
              }
            }
            const [same] = await q('SELECT 1 AS x FROM adm_applications WHERE id = $1', [x.id]);
            throw new ConflictError(same ? 'version' : 'applied');
          }
        } else {
          const [curRow] = await q('SELECT * FROM adm_applications WHERE id = $1 FOR UPDATE', [String(a.id)]);
          const cur = toApplication(curRow);
          if (!cur || cur.version !== Number(expectedVersion)) throw new ConflictError('version');
          const x = R.application(a, cur);
          [row] = await q(`UPDATE adm_applications SET programme_ids = $3::text[], status = $4, sent_at = $5::timestamptz, case_id = $6, updated_at = now(), version = version + 1
            WHERE id = $1 AND version = $2 RETURNING *`, [x.id, Number(expectedVersion), x.programmeIds, x.status, x.sentAt, x.caseId]);
          if (!row) throw new ConflictError('version');
        }
        if (assignNumber && !row.number) {
          const number = await allocate(q, row.round_id);
          [row] = await q('UPDATE adm_applications SET number = $2 WHERE id = $1 RETURNING *', [row.id, number]);
        }
        return toApplication(row);
      }));
      return replayed || saved;
    },
    async nextApplicationNumber(roundId) {
      return guard(() => inTransaction((q) => allocate(q, roundId)));
    },

    async addApplicationFile(f) {
      const x = R.file(f);
      return guard(async () => toFile(await one(`INSERT INTO adm_files (id, application_id, doc_key, size, sha256, at) VALUES ($1, $2, $3, $4, $5, $6::timestamptz) RETURNING *`,
        [x.id, x.applicationId, x.docKey, x.size, x.sha256, x.at])));
    },
    async listApplicationFiles(applicationId) {
      return (await rows('SELECT * FROM adm_files WHERE application_id = $1 ORDER BY at, id COLLATE "C"', [String(applicationId)])).map(toFile);
    },
    async deleteApplicationFile(id) {
      return toFile(await one('DELETE FROM adm_files WHERE id = $1 RETURNING *', [String(id)]));
    },

    async addAdmissionsAudit(entry) {
      const x = R.auditEntry(entry);
      return toAudit(await one(`INSERT INTO adm_audit (id, at, action, round_id, application_id, by_id, detail) VALUES ($1, $2::timestamptz, $3, $4, $5, $6, $7::jsonb) RETURNING *`,
        [x.id, x.at, x.action, x.roundId, x.applicationId, x.by, json(x.detail)]));
    },
    async listAdmissionsAudit({ roundId, applicationId, limit, offset } = {}) {
      const params = [];
      const out = [];
      if (roundId) out.push(`round_id = $${params.push(String(roundId))}`);
      if (applicationId) out.push(`application_id = $${params.push(String(applicationId))}`);
      const w = out.length ? `WHERE ${out.join(' AND ')}` : '';
      return (await rows(`SELECT * FROM adm_audit ${w} ORDER BY at DESC, seq DESC ${page(params, { limit, offset })}`, params)).map(toAudit);
    },

    async replaceProgrammes(roundId, list) {
      const given = (Array.isArray(list) ? list : []).map((p, i) => ({ ...p, sort: i }));
      return guard(() => inTransaction(async (q) => {
        const [r] = await q('SELECT id FROM adm_rounds WHERE id = $1 FOR UPDATE', [String(roundId)]);
        if (!r) throw new ConflictError('round');
        const current = (await q('SELECT * FROM adm_programmes WHERE round_id = $1', [String(roundId)])).map(toProgramme);
        const byId = new Map(current.map((p) => [p.id, p]));
        for (const p of given) if (p.id && !byId.has(String(p.id))) throw new ConflictError('programme');
        const keep = new Set(given.filter((p) => p.id).map((p) => String(p.id)));
        if (keep.size !== given.filter((p) => p.id).length) throw new ConflictError('programme');
        const gone = current.filter((p) => !keep.has(p.id)).map((p) => p.id);
        if (gone.length) {
          const [used] = await q('SELECT 1 AS x FROM adm_applications WHERE round_id = $1 AND programme_ids && $2::text[] LIMIT 1', [String(roundId), gone]);
          if (used) throw new ConflictError('programme_used');
          await q('DELETE FROM adm_programmes WHERE id = ANY($1::text[])', [gone]);
        }
        const out = [];
        for (const p of given) {
          const cur = p.id ? byId.get(String(p.id)) : null;
          const x = R.programme({ ...p, roundId: String(roundId) }, cur);
          const [row] = cur
            ? await q(`UPDATE adm_programmes SET curriculum_id = $2, major_id = $3, level = $4, program_type = $5, seats = $6, waitlist = $7, min_qualification = $8, sort = $9,
              updated_at = now(), version = version + 1 WHERE id = $1 RETURNING *`, [x.id, ...programmeVals(x)])
            : await q(`INSERT INTO adm_programmes (id, round_id, curriculum_id, major_id, level, program_type, seats, waitlist, min_qualification, sort, created_at, updated_at, version)
              VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz, now(), 1) RETURNING *`, [x.id, x.roundId, ...programmeVals(x), x.createdAt]);
          out.push(toProgramme(row));
        }
        return out;
      }));
    },
    async saveApplyCode(c) {
      const row = AR.code(c);
      return guard(() => inTransaction(async (q) => {
        await q('SELECT 1 FROM adm_applicants WHERE id = $1 FOR UPDATE', [row.applicantId]);
        await q('DELETE FROM adm_codes WHERE applicant_id = $1', [row.applicantId]);
        const [made] = await q('INSERT INTO adm_codes (id, applicant_id, code_hash, expires_at, tries, created_at) VALUES ($1, $2, $3, $4::timestamptz, 0, $5::timestamptz) RETURNING *',
          [row.id, row.applicantId, row.codeHash, row.expiresAt, row.createdAt]);
        return toCode(made);
      }));
    },
    async getApplyCode(applicantId) {
      return toCode(await one('SELECT * FROM adm_codes WHERE applicant_id = $1 ORDER BY created_at DESC, id COLLATE "C" DESC LIMIT 1', [String(applicantId)]));
    },
    async spendApplyCodeTry(id, { maxTries = 5, now } = {}) {
      return toCode(await one('UPDATE adm_codes SET tries = tries + 1 WHERE id = $1 AND tries < $2 AND expires_at > $3::timestamptz RETURNING *',
        [String(id), Number(maxTries), R.iso(now) || new Date().toISOString()]));
    },
    async deleteApplyCode(id) {
      return toCode(await one('DELETE FROM adm_codes WHERE id = $1 RETURNING *', [String(id)]));
    },
    async createApplySession(x) {
      const row = AR.session(x);
      return guard(async () => toSession(await one(`INSERT INTO adm_sessions (id, applicant_id, created_at, last_seen_at, expires_at)
        VALUES ($1, $2, $3::timestamptz, $3::timestamptz, $4::timestamptz) RETURNING *`, [row.id, row.applicantId, row.createdAt, row.expiresAt])));
    },
    async getApplySession(id) {
      return toSession(await one('SELECT * FROM adm_sessions WHERE id = $1', [String(id)]));
    },
    async touchApplySession(id, at) {
      return toSession(await one('UPDATE adm_sessions SET last_seen_at = $2::timestamptz WHERE id = $1 RETURNING *', [String(id), R.iso(at) || new Date().toISOString()]));
    },
    async deleteApplySession(id) {
      return toSession(await one('DELETE FROM adm_sessions WHERE id = $1 RETURNING *', [String(id)]));
    },
    async deleteApplySessionsOf(applicantId) {
      return (await rows('DELETE FROM adm_sessions WHERE applicant_id = $1 RETURNING id', [String(applicantId)])).length;
    },
    async purgeApplyAccess({ now, idleBefore } = {}) {
      const at = R.iso(now) || new Date().toISOString();
      const idle = R.iso(idleBefore) || at;
      const [s] = await rows('WITH gone AS (DELETE FROM adm_sessions WHERE expires_at <= $1::timestamptz OR last_seen_at <= $2::timestamptz RETURNING 1) SELECT count(*)::int AS n FROM gone', [at, idle]);
      const [c] = await rows('WITH gone AS (DELETE FROM adm_codes WHERE expires_at <= $1::timestamptz RETURNING 1) SELECT count(*)::int AS n FROM gone', [at]);
      return { sessions: Number(s.n), codes: Number(c.n) };
    },
    async listApplicantFiles(applicantId) {
      return (await rows(`SELECT f.*, a.round_id, a.applicant_id, NOT ${UNUSED_FILE} AS used FROM adm_files f JOIN adm_applications a ON a.id = f.application_id
        WHERE a.applicant_id = $1 ORDER BY f.at, f.id COLLATE "C"`, [String(applicantId)]))
        .map((r) => ({ ...toFile(r), roundId: r.round_id, applicantId: r.applicant_id, used: r.used === true }));
    },
    async listUnusedApplicationFiles({ before, limit } = {}) {
      return (await rows(`SELECT f.*, a.applicant_id FROM adm_files f JOIN adm_applications a ON a.id = f.application_id
        WHERE f.at < $1::timestamptz AND ${UNUSED_FILE} ORDER BY f.at, f.id COLLATE "C" LIMIT $2`, [R.iso(before) || new Date().toISOString(), AR.limitOf(limit)]))
        .map((r) => ({ ...toFile(r), applicantId: r.applicant_id }));
    },
    async purgeIdleApplicants({ before, limit } = {}) {
      const [r] = await rows(`WITH gone AS (DELETE FROM adm_applicants WHERE id IN (
          SELECT p.id FROM adm_applicants p WHERE COALESCE(p.last_sign_in_at, p.created_at) < $1::timestamptz
            AND NOT EXISTS (SELECT 1 FROM adm_applications a WHERE a.applicant_id = p.id)
            AND NOT EXISTS (SELECT 1 FROM adm_codes c WHERE c.applicant_id = p.id AND c.expires_at > now())
            AND NOT EXISTS (SELECT 1 FROM adm_sessions s WHERE s.applicant_id = p.id AND s.expires_at > now())
          ORDER BY COALESCE(p.last_sign_in_at, p.created_at), p.id COLLATE "C" LIMIT $2)
          AND COALESCE(last_sign_in_at, created_at) < $1::timestamptz RETURNING 1)
        SELECT count(*)::int AS n FROM gone`, [R.iso(before) || new Date().toISOString(), AR.limitOf(limit)]);
      return Number(r.n);
    },
    ...require('./admissions-postgres-review')({ rows, one, inTransaction, ConflictError }),
    ...require('./enrol-postgres')({ rows, one, inTransaction, toRound, toApplicant }),
  };
};

module.exports.SCHEMA = SCHEMA;
