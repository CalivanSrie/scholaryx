'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const SHEET_DATA = ['mode', 'components', 'cutoffs', 'showScores', 'round', 'digest', 'scale', 'returned', 'signatures', 'editors', 'deciders', 'publishedAt', 'publishedBy'];
const GRADE_DATA = ['courseName', 'credits', 'creditPattern', 'points', 'gpa', 'earn', 'register', 'scaleVersion', 'source', 'publishedBy', 'caseId'];
const GRADE_PATCH = ['letter', 'points', 'gpa', 'earn', 'register', 'scaleVersion', 'source', 'status', 'caseId', 'publishedAt', 'publishedBy'];
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k] === undefined ? null : obj[k]]));

module.exports = function gradesPostgres({ rows, one, inTransaction, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);

  const toSheet = (r) => r && {
    sectionId: r.section_id,
    termId: r.term_id,
    courseCode: r.course_code,
    unitId: r.unit_id || null,
    ...pick(r.data || {}, SHEET_DATA),
    mode: (r.data || {}).mode || 'letter',
    components: Array.isArray((r.data || {}).components) ? r.data.components : [],
    cutoffs: (r.data || {}).cutoffs || {},
    showScores: (r.data || {}).showScores === true,
    round: Number((r.data || {}).round) || 0,
    signatures: Array.isArray((r.data || {}).signatures) ? r.data.signatures : [],
    editors: Array.isArray((r.data || {}).editors) ? r.data.editors : [],
    deciders: (r.data || {}).deciders || {},
    status: r.status,
    caseId: r.case_id || null,
    releaseOn: r.release_on || null,
    version: Number(r.version) || 0,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
  const sheetData = (s) => JSON.stringify({
    ...pick(s, SHEET_DATA),
    mode: s.mode || 'letter',
    components: Array.isArray(s.components) ? s.components : [],
    cutoffs: s.cutoffs || {},
    showScores: s.showScores === true,
    round: Number(s.round) || 0,
    signatures: Array.isArray(s.signatures) ? s.signatures : [],
    editors: Array.isArray(s.editors) ? s.editors : [],
    deciders: s.deciders || {},
  });
  const toEntry = (r) => r && {
    sectionId: r.section_id, userId: r.user_id, ...(r.data || {}), version: Number(r.version) || 0, updatedAt: iso(r.updated_at),
  };
  const toGrade = (r) => r && {
    id: r.id, userId: r.user_id, termId: r.term_id, sectionId: r.section_id || null, courseCode: r.course_code, unitId: r.unit_id || null, letter: r.letter,
    ...pick(r.data || {}, GRADE_DATA), gpa: (r.data || {}).gpa === true, earn: (r.data || {}).earn === true, register: (r.data || {}).register === true,
    status: r.status, version: Number(r.version) || 0, publishedAt: iso(r.published_at),
  };
  const toChange = (r) => r && {
    id: r.id, kind: r.kind, sectionId: r.section_id || null, unitId: r.unit_id || null, createdBy: r.created_by, items: (r.data || {}).items || [], reason: (r.data || {}).reason || '',
    status: r.status, caseId: r.case_id || null, digest: (r.data || {}).digest || '', createdAt: iso(r.created_at), decidedAt: iso(r.decided_at),
  };
  const toAudit = (r) => r && {
    id: r.id, at: iso(r.at), by: r.by_id, sectionId: r.section_id || null, userId: r.user_id || null, what: r.what, from: r.from_value, to: r.to_value, reason: r.reason || '', caseId: r.case_id || null,
  };
  const toView = (r) => r && { id: r.id, studentId: r.student_id, viewerId: r.viewer_id, at: iso(r.at), what: r.what };

  const gradeRow = (g) => ({
    id: g.id || `gr_${crypto.randomBytes(12).toString('base64url')}`,
    userId: g.userId, termId: g.termId, sectionId: g.sectionId || null, courseCode: g.courseCode, unitId: g.unitId || null, letter: g.letter,
    status: g.status || 'current', version: Number(g.version) || 1, publishedAt: g.publishedAt || null,
    data: JSON.stringify({ ...pick(g, GRADE_DATA), gpa: g.gpa === true, earn: g.earn === true, register: g.register === true }),
  });
  const insertGrade = (q, g) => q(`INSERT INTO scx_grades (id, user_id, term_id, section_id, course_code, unit_id, letter, status, version, published_at, data)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, $11::jsonb) RETURNING *`,
  [g.id, g.userId, g.termId, g.sectionId, g.courseCode, g.unitId, g.letter, g.status, g.version, g.publishedAt, g.data]);

  async function insertAudits(q, list) {
    const items = list.map((r) => ({
      id: r.id || crypto.randomUUID(), at: r.at || null, by_id: r.by || 'system', section_id: r.sectionId || null, user_id: r.userId || null, what: r.what,
      from_value: r.from === undefined || r.from === null ? null : String(r.from), to_value: r.to === undefined || r.to === null ? null : String(r.to), reason: r.reason || '', case_id: r.caseId || null,
    }));
    const saved = await q(`INSERT INTO scx_grade_audit (id, at, by_id, section_id, user_id, what, from_value, to_value, reason, case_id)
      SELECT t.id, coalesce(t.at, now()), t.by_id, t.section_id, t.user_id, t.what, t.from_value, t.to_value, t.reason, t.case_id
      FROM ROWS FROM (jsonb_to_recordset($1::jsonb) AS (id text, at timestamptz, by_id text, section_id text, user_id text, what text, from_value text, to_value text, reason text, case_id text))
        WITH ORDINALITY AS t(id, at, by_id, section_id, user_id, what, from_value, to_value, reason, case_id, n)
      ORDER BY t.n RETURNING *`, [JSON.stringify(items)]);
    const byId = new Map(saved.map((r) => [r.id, r]));
    return items.map((r) => toAudit(byId.get(r.id))).filter(Boolean);
  }

  function sheetWhere({ termId, unitIds, status, sectionIds } = {}, params) {
    const where = [];
    if (termId) where.push(`term_id = $${params.push(termId)}`);
    if (Array.isArray(unitIds)) where.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    if (Array.isArray(sectionIds)) where.push(`section_id = ANY($${params.push(sectionIds.map(String))}::text[])`);
    const statuses = asList(status);
    if (statuses) where.push(`status = ANY($${params.push(statuses)}::text[])`);
    return where.length ? `WHERE ${where.join(' AND ')}` : '';
  }

  function gradeWhere({ userId, termId, sectionId, courseCode, unitIds, studentUnitIds, letter, status = 'current' } = {}, params) {
    const where = [];
    if (userId) where.push(`user_id = $${params.push(userId)}`);
    if (termId) where.push(`term_id = $${params.push(termId)}`);
    if (sectionId) where.push(`section_id = $${params.push(sectionId)}`);
    if (courseCode) where.push(`course_code = $${params.push(courseCode)}`);
    if (Array.isArray(unitIds)) where.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    if (Array.isArray(studentUnitIds)) where.push(`user_id IN (SELECT u.id FROM scx_users u WHERE u.org_unit_id = ANY($${params.push(studentUnitIds.map(String))}::text[]))`);
    if (letter) where.push(`letter = $${params.push(letter)}`);
    const statuses = asList(status);
    if (statuses) where.push(`status = ANY($${params.push(statuses)}::text[])`);
    return where.length ? `WHERE ${where.join(' AND ')}` : '';
  }

  function changeWhere({ kind, sectionId, userId, status, createdBy, caseId, unitIds, importUnitIds, mine } = {}, params) {
    const where = [];
    const reach = [];
    const units = Array.isArray(unitIds);
    const imports = Array.isArray(importUnitIds);
    if (units || imports) {
      const place = `(CASE WHEN scx_grade_changes.section_id IS NOT NULL THEN (SELECT s.unit_id FROM scx_sections s WHERE s.id = scx_grade_changes.section_id)
        ELSE (SELECT wc.unit_id FROM scx_cases wc WHERE wc.id = scx_grade_changes.case_id) END)`;
      const other = units ? `COALESCE(${place} = ANY($${params.push(unitIds.map(String))}::text[]), FALSE)` : 'TRUE';
      reach.push(imports ? `(CASE WHEN scx_grade_changes.kind = 'import' THEN COALESCE(${place} = ANY($${params.push(importUnitIds.map(String))}::text[]), FALSE) ELSE ${other} END)` : other);
    }
    if (mine && mine.userId) {
      const me = `$${params.push(String(mine.userId))}`;
      const taught = `$${params.push((Array.isArray(mine.sectionIds) ? mine.sectionIds : []).map(String))}::text[]`;
      reach.push(`(scx_grade_changes.created_by = ${me} AND (COALESCE(scx_grade_changes.section_id = ANY(${taught}), FALSE)
        OR (scx_grade_changes.kind = 'appeal' AND scx_grade_changes.user_ids @> ARRAY[${me}]::text[])))
        OR (scx_grade_changes.kind = 'appeal' AND COALESCE(scx_grade_changes.section_id = ANY(${taught}), FALSE))`);
    }
    if (reach.length) where.push(`(${reach.join(' OR ')})`);
    if (kind) where.push(`kind = $${params.push(kind)}`);
    if (sectionId) where.push(`section_id = $${params.push(sectionId)}`);
    if (userId) where.push(`user_ids @> ARRAY[$${params.push(userId)}]::text[]`);
    if (createdBy) where.push(`created_by = $${params.push(createdBy)}`);
    if (caseId) where.push(`case_id = $${params.push(caseId)}`);
    const statuses = asList(status);
    if (statuses) where.push(`status = ANY($${params.push(statuses)}::text[])`);
    return where.length ? `WHERE ${where.join(' AND ')}` : '';
  }

  function auditWhere({ sectionId, userId, unitIds, except } = {}, params) {
    const where = [];
    if (except && except.userId) where.push(`user_id IS DISTINCT FROM $${params.push(except.userId)}`);
    if (except && Array.isArray(except.sectionIds) && except.sectionIds.length) where.push(`(section_id IS NULL OR NOT (section_id = ANY($${params.push(except.sectionIds.map(String))}::text[])))`);
    if (Array.isArray(unitIds)) where.push(`(section_id IS NULL OR section_id IN (SELECT s.id FROM scx_sections s WHERE s.unit_id = ANY($${params.push(unitIds.map(String))}::text[])))`);
    if (sectionId) where.push(`section_id = $${params.push(sectionId)}`);
    if (userId) where.push(`user_id = $${params.push(userId)}`);
    return where.length ? `WHERE ${where.join(' AND ')}` : '';
  }

  const applyPatch = (g, patch) => {
    const next = { ...g };
    for (const k of GRADE_PATCH) if (patch[k] !== undefined) next[k] = patch[k];
    return next;
  };
  const updateRow = (q, next, expected) => q(`UPDATE scx_grades SET letter = $2, status = $3, published_at = $4::timestamptz, data = $5::jsonb, version = version + 1
    WHERE id = $1 AND version = $6 RETURNING *`,
  [next.id, next.letter, next.status, next.publishedAt || null, JSON.stringify({ ...pick(next, GRADE_DATA), gpa: next.gpa === true, earn: next.earn === true, register: next.register === true }), expected]);
  const unique = (err) => err && err.code === '23505';

  return {
    async getGradeSheet(sectionId) {
      return toSheet(await one('SELECT * FROM scx_grade_sheets WHERE section_id = $1', [sectionId]));
    },

    async listGradeSheets({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const where = sheetWhere(filter, params);
      return (await rows(`SELECT * FROM scx_grade_sheets ${where} ORDER BY course_code, section_id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toSheet);
    },

    async saveGradeSheet(sheet, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      const args = [sheet.sectionId, sheet.termId, sheet.courseCode, sheet.unitId || null, sheet.status || 'open', sheet.caseId || null, sheet.releaseOn || null, sheetData(sheet)];
      let saved;
      try {
        saved = expected === 0
          ? await one(`INSERT INTO scx_grade_sheets (section_id, term_id, course_code, unit_id, status, case_id, release_on, data, version, created_at, updated_at)
                       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, 1, now(), clock_timestamp()) ON CONFLICT (section_id) DO NOTHING RETURNING *`, args)
          : await one(`UPDATE scx_grade_sheets SET term_id = $2, course_code = $3, unit_id = $4, status = $5, case_id = $6, release_on = $7, data = $8::jsonb,
                       version = version + 1, updated_at = clock_timestamp() WHERE section_id = $1 AND version = $9 RETURNING *`, [...args, expected]);
      } catch (err) {
        if (unique(err)) throw new ConflictError('version');
        throw err;
      }
      if (!saved) throw new ConflictError('version');
      return toSheet(saved);
    },

    async listGradeEntries(sectionId) {
      return (await rows('SELECT * FROM scx_grade_entries WHERE section_id = $1 ORDER BY user_id', [sectionId])).map(toEntry);
    },

    async saveGradeEntries(sectionId, { sheetVersion, items = [], editor = null } = {}) {
      const out = [];
      await inTransaction(async (q) => {
        const sheet = (await q('SELECT version, status, data FROM scx_grade_sheets WHERE section_id = $1 FOR UPDATE', [sectionId]))[0];
        if (!sheet || Number(sheet.version) !== Number(sheetVersion) || sheet.status !== 'open') throw new ConflictError('sheet');
        const audits = [];
        for (const { entry, expectedVersion, audit = [] } of items) {
          const expected = Number(expectedVersion) || 0;
          const data = JSON.stringify({
            scores: entry.scores || {}, total: entry.total === undefined ? null : entry.total, proposed: entry.proposed || null, letter: entry.letter || null,
            override: entry.override === true, reason: entry.reason || '', updatedBy: entry.updatedBy || editor || '',
          });
          const saved = expected === 0
            ? (await q(`INSERT INTO scx_grade_entries (section_id, user_id, version, data, updated_at) VALUES ($1, $2, 1, $3::jsonb, clock_timestamp())
                        ON CONFLICT (section_id, user_id) DO NOTHING RETURNING version`, [sectionId, entry.userId, data]))[0]
            : (await q(`UPDATE scx_grade_entries SET data = $3::jsonb, version = version + 1, updated_at = clock_timestamp()
                        WHERE section_id = $1 AND user_id = $2 AND version = $4 RETURNING version`, [sectionId, entry.userId, data, expected]))[0];
          if (saved) {
            out.push({ userId: entry.userId, ok: true, version: Number(saved.version) });
            audits.push(...audit);
          } else {
            const cur = (await q('SELECT * FROM scx_grade_entries WHERE section_id = $1 AND user_id = $2', [sectionId, entry.userId]))[0];
            out.push({ userId: entry.userId, ok: false, error: 'entry_changed', current: toEntry(cur) || null });
          }
        }
        if (audits.length) await insertAudits(q, audits);
        const editors = Array.isArray((sheet.data || {}).editors) ? sheet.data.editors : [];
        if (editor && out.some((r) => r.ok) && !editors.includes(editor)) {
          await q(`UPDATE scx_grade_sheets SET data = jsonb_set(data, '{editors}', $2::jsonb) WHERE section_id = $1`, [sectionId, JSON.stringify([...editors, editor])]);
        }
      });
      return out;
    },

    async publishGrades(sectionId, { sheetVersion, grades = [], at, by } = {}) {
      let sheet = null;
      const made = [];
      try {
        await inTransaction(async (q) => {
          const row = (await q('SELECT * FROM scx_grade_sheets WHERE section_id = $1 FOR UPDATE', [sectionId]))[0];
          if (!row || Number(row.version) !== Number(sheetVersion) || row.status !== 'approved') throw new ConflictError('version');
          for (const g of grades) made.push(toGrade((await insertGrade(q, gradeRow(g)))[0]));
          const data = { ...(row.data || {}), publishedAt: at || new Date().toISOString(), publishedBy: by || 'system' };
          sheet = toSheet((await q(`UPDATE scx_grade_sheets SET status = 'published', data = $2::jsonb, version = version + 1, updated_at = clock_timestamp()
            WHERE section_id = $1 RETURNING *`, [sectionId, JSON.stringify(data)]))[0]);
        });
      } catch (err) {
        if (unique(err)) throw new ConflictError('duplicate');
        throw err;
      }
      return { sheet, grades: made };
    },

    async createGrades(list, { audit = null } = {}) {
      const given = (Array.isArray(list) ? list : []).map(gradeRow);
      const created = [];
      const duplicates = [];
      if (!given.length) return { created, duplicates };
      await inTransaction(async (q) => {
        const saved = await q(`INSERT INTO scx_grades (id, user_id, term_id, section_id, course_code, unit_id, letter, status, version, published_at, data)
          SELECT t.id, t.user_id, t.term_id, t.section_id, t.course_code, t.unit_id, t.letter, t.status, t.version, t.published_at, t.data
          FROM jsonb_to_recordset($1::jsonb) AS t(ord int, id text, user_id text, term_id text, section_id text, course_code text, unit_id text, letter text, status text, version int, published_at timestamptz, data jsonb)
          ORDER BY t.ord
          ON CONFLICT DO NOTHING RETURNING *`,
        [JSON.stringify(given.map((g, ord) => ({
          ord, id: g.id, user_id: g.userId, term_id: g.termId, section_id: g.sectionId, course_code: g.courseCode, unit_id: g.unitId, letter: g.letter,
          status: g.status, version: g.version, published_at: g.publishedAt, data: JSON.parse(g.data),
        })))]);
        const byId = new Map(saved.map((r) => [r.id, r]));
        given.forEach((g, index) => {
          const row = byId.get(g.id);
          if (row) {
            created.push(toGrade(row));
            byId.delete(g.id);
          } else duplicates.push(index);
        });
        if (audit && created.length) {
          await insertAudits(q, created.map((g) => ({ by: audit.by, sectionId: g.sectionId, userId: g.userId, what: 'grade', from: null, to: g.letter, reason: audit.reason, caseId: audit.caseId })));
        }
      });
      return { created, duplicates };
    },

    async getGrade(id) {
      return toGrade(await one('SELECT * FROM scx_grades WHERE id = $1', [id]));
    },

    async listGrades({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const where = gradeWhere(filter, params);
      return (await rows(`SELECT * FROM scx_grades ${where} ORDER BY user_id, term_id, course_code, id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toGrade);
    },

    async updateGrade(id, patch, { expectedVersion } = {}) {
      const cur = toGrade(await one('SELECT * FROM scx_grades WHERE id = $1', [id]));
      if (!cur || cur.version !== Number(expectedVersion)) throw new ConflictError('version');
      try {
        const saved = toGrade((await updateRow(rows, applyPatch(cur, patch), cur.version))[0]);
        if (!saved) throw new ConflictError('version');
        return saved;
      } catch (err) {
        if (unique(err)) throw new ConflictError('duplicate');
        throw err;
      }
    },

    async updateGrades(list) {
      const out = [];
      try {
        await inTransaction(async (q) => {
          for (const { id, patch, expectedVersion } of Array.isArray(list) ? list : []) {
            const cur = toGrade((await q('SELECT * FROM scx_grades WHERE id = $1 FOR UPDATE', [id]))[0]);
            if (!cur || cur.version !== Number(expectedVersion)) throw new ConflictError('version');
            const saved = (await updateRow(q, applyPatch(cur, patch), cur.version))[0];
            if (!saved) throw new ConflictError('version');
            out.push(toGrade(saved));
          }
        });
      } catch (err) {
        if (unique(err)) throw new ConflictError('duplicate');
        throw err;
      }
      return out;
    },

    async countGrades(filter = {}) {
      const params = [];
      const where = gradeWhere({ termId: filter.termId, unitIds: filter.unitIds, courseCode: filter.courseCode, status: 'current' }, params);
      const graded = `data->>'gpa' = 'true' AND jsonb_typeof(data->'points') = 'number'`;
      return (await rows(`SELECT section_id, letter, count(*)::int AS count, (count(*) FILTER (WHERE ${graded}))::int AS gpa_count,
          COALESCE(sum(round((data->>'points')::numeric * 100)) FILTER (WHERE ${graded}), 0)::bigint AS gpa_points
        FROM scx_grades ${where} GROUP BY section_id, letter ORDER BY section_id, letter`, params))
        .map((r) => ({ sectionId: r.section_id || null, letter: r.letter, count: Number(r.count), gpaCount: Number(r.gpa_count) || 0, gpaPoints: Number(r.gpa_points) || 0 }));
    },

    async gradeTracker({ termId, unitIds, status, limit = 50, offset = 0 } = {}) {
      const units = Array.isArray(unitIds) ? unitIds.map(String) : null;
      const base = `SELECT s.id, s.term_id, s.course_code, s.section, s.teacher_ids, s.unit_id, COALESCE(g.status, 'open') AS sheet_status
        FROM scx_sections s LEFT JOIN scx_grade_sheets g ON g.section_id = s.id
        WHERE s.term_id = $1 AND ($2::text[] IS NULL OR s.unit_id = ANY($2::text[]))`;
      const counts = { open: 0, submitted: 0, approved: 0, published: 0 };
      for (const r of await rows(`SELECT t.sheet_status, count(*)::int AS n FROM (${base}) t GROUP BY t.sheet_status`, [termId, units])) counts[r.sheet_status] = Number(r.n) || 0;
      const list = await rows(`SELECT t.*, (SELECT count(*)::int FROM scx_enrollments e WHERE e.section_id = t.id AND e.status = 'enrolled') AS students
        FROM (${base}) t WHERE ($3::text IS NULL OR t.sheet_status = $3) ORDER BY t.course_code, t.section, t.id LIMIT $4 OFFSET $5`,
      [termId, units, status || null, lim(limit), off(offset)]);
      const total = status ? counts[status] || 0 : Object.values(counts).reduce((a, b) => a + b, 0);
      return {
        items: list.map((r) => ({
          section: { id: r.id, termId: r.term_id, courseCode: r.course_code, section: r.section, teacherIds: Array.isArray(r.teacher_ids) ? r.teacher_ids : [], unitId: r.unit_id || null },
          status: r.sheet_status,
          students: Number(r.students) || 0,
        })),
        total,
        counts,
      };
    },

    async createGradeChange(c) {
      try {
        return toChange(await one(`INSERT INTO scx_grade_changes (id, kind, section_id, created_by, status, case_id, user_ids, data, created_at, decided_at, unit_id)
          VALUES ($1, $2, $3, $4, $5, $6, $7::text[], $8::jsonb, coalesce($9::timestamptz, now()), $10::timestamptz, $11) RETURNING *`,
        [c.id, c.kind, c.sectionId || null, c.createdBy, c.status || 'pending', c.caseId || null, [...new Set((c.items || []).map((i) => i && i.userId).filter(Boolean).map(String))],
          JSON.stringify({ items: c.items || [], reason: c.reason || '', digest: c.digest || '' }), c.createdAt || null, c.decidedAt || null, c.unitId || null]));
      } catch (err) {
        if (unique(err)) throw new ConflictError('id');
        throw err;
      }
    },

    async getGradeChange(id) {
      return toChange(await one('SELECT * FROM scx_grade_changes WHERE id = $1', [id]));
    },

    async listGradeChanges({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const where = changeWhere(filter, params);
      return (await rows(`SELECT * FROM scx_grade_changes ${where} ORDER BY created_at DESC, id DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toChange);
    },

    async countGradeChanges(filter = {}) {
      const params = [];
      const where = changeWhere(filter, params);
      return Number((await one(`SELECT count(*)::int AS n FROM scx_grade_changes ${where}`, params)).n);
    },

    async updateGradeChange(id, patch, { from } = {}) {
      const sets = [];
      const params = [id];
      if (patch.status !== undefined) sets.push(`status = $${params.push(patch.status)}`);
      if (patch.caseId !== undefined) sets.push(`case_id = $${params.push(patch.caseId)}`);
      if (patch.decidedAt !== undefined) sets.push(`decided_at = $${params.push(patch.decidedAt)}::timestamptz`);
      const allowed = asList(from);
      const guard = allowed ? ` AND status = ANY($${params.push(allowed)}::text[])` : '';
      if (!sets.length) return toChange(await one(`SELECT * FROM scx_grade_changes WHERE id = $1${guard}`, params));
      return toChange(await one(`UPDATE scx_grade_changes SET ${sets.join(', ')} WHERE id = $1${guard} RETURNING *`, params));
    },

    async addGradeAudit(list) {
      const given = (Array.isArray(list) ? list : [list]).filter(Boolean);
      if (!given.length) return [];
      let out = [];
      await inTransaction(async (q) => {
        out = await insertAudits(q, given);
      });
      return out;
    },

    async listGradeAudit({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const where = auditWhere(filter, params);
      return (await rows(`SELECT * FROM scx_grade_audit ${where} ORDER BY at DESC, seq DESC LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toAudit);
    },

    async countGradeAudit(filter = {}) {
      const params = [];
      const where = auditWhere(filter, params);
      return Number((await one(`SELECT count(*)::int AS n FROM scx_grade_audit ${where}`, params)).n);
    },

    async addGradeView(v) {
      return toView(await one('INSERT INTO scx_grade_views (id, student_id, viewer_id, at, what) VALUES ($1, $2, $3, coalesce($4::timestamptz, now()), $5) RETURNING *',
        [v.id || crypto.randomUUID(), v.studentId, v.viewerId, v.at || null, v.what]));
    },

    async addGradeViews(list) {
      const items = Array.isArray(list) ? list : [];
      if (!items.length) return 0;
      const col = (f) => items.map(f);
      await rows(`INSERT INTO scx_grade_views (id, student_id, viewer_id, at, what)
        SELECT t.id, t.student_id, t.viewer_id, coalesce(t.at, now()), t.what FROM unnest($1::text[], $2::text[], $3::text[], $4::timestamptz[], $5::text[]) AS t(id, student_id, viewer_id, at, what)`,
      [col((v) => v.id || crypto.randomUUID()), col((v) => v.studentId), col((v) => v.viewerId), col((v) => v.at || null), col((v) => v.what)]);
      return items.length;
    },

    async listGradeViews({ studentId, limit = 200 } = {}) {
      return (await rows('SELECT * FROM scx_grade_views WHERE student_id = $1 ORDER BY at DESC, id DESC LIMIT $2', [studentId, Math.max(0, Math.min(1000, Math.floor(Number(limit) || 0)))])).map(toView);
    },

    async countGradeViewsBefore({ before }) {
      return (await one('SELECT count(*)::int AS n FROM scx_grade_views WHERE at < $1::timestamptz', [before])).n;
    },

    async deleteGradeViewsBefore({ before, limit }) {
      return (await one(`WITH d AS (DELETE FROM scx_grade_views WHERE id IN (SELECT id FROM scx_grade_views WHERE at < $1::timestamptz ORDER BY at LIMIT $2) RETURNING 1)
        SELECT count(*)::int AS n FROM d`, [before, Math.max(0, Math.floor(Number(limit) || 0))])).n;
    },
  };
};
