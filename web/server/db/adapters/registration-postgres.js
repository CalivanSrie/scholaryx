'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const COUNTED = ['enrolled', 'audit'];
const lim = (n, d = 50) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n === undefined ? d : n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const newId = (prefix) => `${prefix}${crypto.randomUUID()}`;
const like = (s) => `%${String(s).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const historyValues = (list) => list.map((h) => [
  h.id || newId('eh_'), String(h.userId), String(h.termId || ''), String(h.sectionId || ''), String(h.courseCode || ''), Number(h.credits) || 0, String(h.action),
  h.fromStatus || null, h.toStatus || null, h.batchId || null, String(h.source || ''), h.at || new Date().toISOString(), String(h.by || 'system'),
]);

async function insertHistory(q, list) {
  if (!list.length) return;
  const cols = historyValues(list);
  const arr = (i) => cols.map((c) => c[i]);
  await q(`INSERT INTO scx_enrollment_history (id, user_id, term_id, section_id, course_code, credits, action, from_status, to_status, batch_id, source, at, by_id)
    SELECT x.id, x.user_id, x.term_id, x.section_id, x.course_code, x.credits, x.action, x.from_status, x.to_status, x.batch_id, x.source, x.at, x.by_id
    FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::numeric[], $7::text[], $8::text[], $9::text[], $10::text[], $11::text[], $12::timestamptz[], $13::text[])
    WITH ORDINALITY AS x (id, user_id, term_id, section_id, course_code, credits, action, from_status, to_status, batch_id, source, at, by_id, n) ORDER BY x.n`,
  [arr(0), arr(1), arr(2), arr(3), arr(4), arr(5), arr(6), arr(7), arr(8), arr(9), arr(10), arr(11), arr(12)]);
}

class SeatsMissing extends Error {}

module.exports = function registrationPostgres({ rows, one, inTransaction, ConflictError, insertCase }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);

  const toRequest = (r) => r && {
    id: r.id, userId: r.user_id, termId: r.term_id, items: (r.data || {}).items || [], exceptions: (r.data || {}).exceptions || [], status: r.status, caseId: r.case_id || null,
    digest: r.digest || '', source: r.source, createdBy: r.created_by, unitId: r.unit_id || null, expiresAt: iso(r.expires_at), version: Number(r.version) || 0,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
  const toHold = (r) => r && { sectionId: r.section_id, userId: r.user_id, requestId: r.request_id, at: iso(r.at) };
  const toHistory = (r) => r && {
    id: r.id, userId: r.user_id, termId: r.term_id, sectionId: r.section_id, courseCode: r.course_code, credits: Number(r.credits) || 0, action: r.action,
    fromStatus: r.from_status || null, toStatus: r.to_status || null, batchId: r.batch_id || null, source: r.source, at: iso(r.at), by: r.by_id,
  };
  const toLink = (r) => r && { sectionId: r.section_id, classCode: r.class_code, updatedAt: iso(r.updated_at), updatedBy: r.updated_by };

  function where({ userId, termId, status, caseId, source, unitIds, q } = {}, { withStatus = true } = {}) {
    const out = [];
    const params = [];
    if (userId) out.push(`r.user_id = $${params.push(userId)}`);
    if (termId) out.push(`r.term_id = $${params.push(termId)}`);
    const statuses = withStatus ? asList(status) : null;
    if (statuses) out.push(`r.status = ANY($${params.push(statuses)}::text[])`);
    if (caseId) out.push(`r.case_id = $${params.push(caseId)}`);
    const sources = asList(source);
    if (sources) out.push(`r.source = ANY($${params.push(sources)}::text[])`);
    if (Array.isArray(unitIds)) {
      const n = params.push(unitIds);
      out.push(`((r.source <> 'import' AND u.org_unit_id = ANY($${n}::text[])) OR (r.source = 'import' AND r.unit_id = ANY($${n}::text[])))`);
    }
    if (typeof q === 'string' && q.trim()) {
      const n = params.push(like(q.trim()));
      out.push(`(u.student_id ILIKE $${n} OR u.name ILIKE $${n})`);
    }
    return { sql: out.length ? `WHERE ${out.join(' AND ')}` : '', params };
  }
  const FROM = 'FROM scx_registration_requests r LEFT JOIN scx_users u ON u.id = r.user_id';

  async function writeRequest(q, r, expectedVersion) {
    const payload = JSON.stringify({ items: Array.isArray(r.items) ? r.items : [], exceptions: Array.isArray(r.exceptions) ? r.exceptions : [] });
    const params = [r.id, r.userId, r.termId, r.status, r.caseId || null, r.digest || '', r.source || 'student', r.createdBy || '', r.unitId || null, r.expiresAt || null, payload];
    if (!expectedVersion) {
      return toRequest((await q(`INSERT INTO scx_registration_requests (id, user_id, term_id, status, case_id, digest, source, created_by, unit_id, expires_at, data, version)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, $11::jsonb, 1) RETURNING *`, params))[0]);
    }
    const [saved] = await q(`UPDATE scx_registration_requests SET user_id = $2, term_id = $3, status = $4, case_id = $5, digest = $6, source = $7, created_by = $8, unit_id = $9,
      expires_at = $10::timestamptz, data = $11::jsonb, version = version + 1, updated_at = now() WHERE id = $1 AND version = $12 RETURNING *`, [...params, expectedVersion]);
    if (!saved) throw new ConflictError('version');
    return toRequest(saved);
  }

  const placeTaken = (err) => {
    if (err.code !== '23505') return err;
    return new ConflictError(String(err.constraint || '').includes('draft') ? 'draft' : 'id');
  };

  async function takeSeats(q, { requestId, userId, sectionIds, waiting = false }) {
    const out = [];
    const sections = await lockSections(q, sectionIds || []);
    for (const sectionId of [...new Set(sectionIds || [])]) {
      const s = sections.get(sectionId);
      if (!s) {
        out.push({ sectionId, ok: false, full: false });
        continue;
      }
      const [mine] = await q('SELECT request_id FROM scx_seat_holds WHERE section_id = $1 AND user_id = $2', [sectionId, userId]);
      if (mine) {
        out.push({ sectionId, ok: mine.request_id === requestId, full: false });
        continue;
      }
      const [current] = await q('SELECT status FROM scx_enrollments WHERE section_id = $1 AND user_id = $2', [sectionId, userId]);
      if (current ? COUNTED.includes(current.status) || (waiting && current.status !== 'waitlisted') : waiting) {
        out.push({ sectionId, ok: false, full: false });
        continue;
      }
      const full = s.seats !== null && s.seats !== undefined && (await taken(q, sectionId, { exceptUserId: userId })) >= Number(s.seats);
      if (!full) await q('INSERT INTO scx_seat_holds (section_id, user_id, request_id, at) VALUES ($1, $2, $3, now())', [sectionId, userId, requestId]);
      out.push({ sectionId, ok: !full, full });
    }
    return out;
  }

  async function lockSections(q, ids) {
    const list = [...new Set(ids)].sort();
    if (!list.length) return new Map();
    const found = await q('SELECT id, term_id, course_code, seats FROM scx_sections WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE', [list]);
    return new Map(found.map((s) => [s.id, s]));
  }

  async function taken(q, sectionId, { exceptUserId = null, exceptRequestId = null, exceptOwnHolds = false } = {}) {
    const [r] = await q(`SELECT
      (SELECT count(*)::int FROM scx_enrollments WHERE section_id = $1 AND status = ANY($2::text[]) AND ($3::text IS NULL OR user_id <> $3)) +
      (SELECT count(*)::int FROM scx_seat_holds WHERE section_id = $1 AND ($4::text IS NULL OR request_id <> $4) AND ($5::text IS NULL OR user_id <> $5)) AS n`,
    [sectionId, COUNTED, exceptUserId, exceptRequestId, exceptOwnHolds ? exceptUserId : null]);
    return Number(r.n) || 0;
  }

  return {
    async getRegRequest(id) {
      return toRequest(await one('SELECT * FROM scx_registration_requests WHERE id = $1', [id]));
    },

    async listRegRequests(filter = {}) {
      const w = where(filter);
      const n = w.params.length;
      return (await rows(`SELECT r.* ${FROM} ${w.sql} ORDER BY r.updated_at DESC, r.id DESC LIMIT $${n + 1} OFFSET $${n + 2}`, [...w.params, lim(filter.limit), off(filter.offset)])).map(toRequest);
    },

    async countRegRequests(filter = {}) {
      const w = where(filter);
      return Number((await one(`SELECT count(*)::int AS n ${FROM} ${w.sql}`, w.params)).n) || 0;
    },

    async regRequestCounts(filter = {}) {
      const w = where(filter, { withStatus: false });
      const out = {};
      for (const r of await rows(`SELECT r.status, count(*)::int AS n ${FROM} ${w.sql} GROUP BY r.status`, w.params)) out[r.status] = Number(r.n);
      return out;
    },

    async saveRegRequest(r, { expectedVersion = 0 } = {}) {
      try {
        return await writeRequest(rows, r, expectedVersion);
      } catch (err) {
        throw placeTaken(err);
      }
    },

    async holdSeats(wanted) {
      let out = [];
      await inTransaction(async (q) => { out = await takeSeats(q, wanted); });
      return out;
    },

    async sendRegRequest(r, { expectedVersion = 0, seats = [], allSeats = false, replaces = [], newCase = null } = {}) {
      let out = null;
      const got = [];
      try {
        await inTransaction(async (q) => {
          const request = await writeRequest(q, r, expectedVersion);
          await lockSections(q, seats.flatMap((s) => s.sectionIds || []));
          for (const s of seats) got.push(...(await takeSeats(q, { ...s, requestId: request.id })).map((x) => ({ ...x, userId: s.userId })));
          if (allSeats && got.some((x) => !x.ok)) throw new SeatsMissing();
          if (replaces.length) {
            await q(`UPDATE scx_registration_requests SET status = 'withdrawn', version = version + 1, updated_at = now()
              WHERE id = ANY($1::text[]) AND user_id = $2 AND status = 'returned'`, [replaces, request.userId]);
          }
          out = { request, case: newCase ? await insertCase(q, newCase) : null, seats: got };
        });
      } catch (err) {
        if (err instanceof SeatsMissing) return { request: null, case: null, seats: got };
        throw placeTaken(err);
      }
      return out;
    },

    async closeRegRequest(id, { expectedVersion, status, leave = [] }) {
      let out = null;
      await inTransaction(async (q) => {
        const [saved] = await q('UPDATE scx_registration_requests SET status = $3, version = version + 1, updated_at = now() WHERE id = $1 AND version = $2 RETURNING *', [id, expectedVersion, status]);
        if (!saved) throw new ConflictError('version');
        const past = [];
        for (const x of leave) {
          const gone = await q("DELETE FROM scx_enrollments WHERE section_id = $1 AND user_id = $2 AND status = 'waitlisted' RETURNING section_id", [x.sectionId, x.userId]);
          if (gone.length && x.history) past.push(x.history);
        }
        await insertHistory(q, past);
        await q('DELETE FROM scx_seat_holds WHERE request_id = $1', [id]);
        out = toRequest(saved);
      });
      return out;
    },

    async releaseSeats({ requestId, sectionIds } = {}) {
      const params = [requestId];
      const extra = Array.isArray(sectionIds) ? ` AND section_id = ANY($${params.push(sectionIds)}::text[])` : '';
      return (await rows(`DELETE FROM scx_seat_holds WHERE request_id = $1${extra} RETURNING section_id`, params)).length;
    },

    async listSeatHolds({ requestId, sectionId, userId, limit, offset } = {}) {
      const out = [];
      const params = [];
      if (requestId) out.push(`request_id = $${params.push(requestId)}`);
      if (sectionId) out.push(`section_id = $${params.push(sectionId)}`);
      if (userId) out.push(`user_id = $${params.push(userId)}`);
      const n = params.length;
      return (await rows(`SELECT * FROM scx_seat_holds ${out.length ? `WHERE ${out.join(' AND ')}` : ''} ORDER BY at LIMIT $${n + 1} OFFSET $${n + 2}`, [...params, lim(limit, LIMIT), off(offset)])).map(toHold);
    },

    async seatCounts(sectionIds) {
      const ids = [...new Set(sectionIds || [])];
      if (!ids.length) return [];
      const list = await rows(`SELECT s.id, s.seats,
          coalesce(e.enrolled, 0) AS enrolled, coalesce(e.audit, 0) AS audit, coalesce(e.waitlisted, 0) AS waitlisted, coalesce(h.held, 0) AS held
        FROM scx_sections s
        LEFT JOIN (SELECT section_id, count(*) FILTER (WHERE status = 'enrolled')::int AS enrolled, count(*) FILTER (WHERE status = 'audit')::int AS audit,
            count(*) FILTER (WHERE status = 'waitlisted')::int AS waitlisted
          FROM scx_enrollments WHERE section_id = ANY($1::text[]) GROUP BY section_id) e ON e.section_id = s.id
        LEFT JOIN (SELECT section_id, count(*)::int AS held FROM scx_seat_holds WHERE section_id = ANY($1::text[]) GROUP BY section_id) h ON h.section_id = s.id
        WHERE s.id = ANY($1::text[])`, [ids]);
      return list.map((r) => ({ sectionId: r.id, seats: r.seats === null ? null : Number(r.seats), enrolled: Number(r.enrolled), audit: Number(r.audit), held: Number(r.held), waitlisted: Number(r.waitlisted) }));
    },

    async applyRegistration({ requestId, expectedVersion, items, history = {}, at, by }) {
      let out = null;
      await inTransaction(async (q) => {
        const [locked] = await q('SELECT * FROM scx_registration_requests WHERE id = $1 FOR UPDATE', [requestId]);
        const req = toRequest(locked);
        if (!req || req.version !== expectedVersion) throw new ConflictError('version');
        const when = at || new Date().toISOString();
        const sections = await lockSections(q, items.map((x) => x.sectionId));
        const results = [];
        const hist = [];
        const seated = [];
        const base = { batchId: history.batchId || requestId, source: history.source || req.source, at: when, by: by || 'system' };
        const put = (s, userId, status) => q(`INSERT INTO scx_enrollments (section_id, user_id, term_id, status, source, changed_at, changed_by) VALUES ($1, $2, $3, $4, 'registration', $5::timestamptz, $6)
          ON CONFLICT (section_id, user_id) DO UPDATE SET status = EXCLUDED.status, source = EXCLUDED.source, changed_at = EXCLUDED.changed_at, changed_by = EXCLUDED.changed_by`,
        [s.id, userId, s.term_id, status, when, by || '']);
        for (const item of items) {
          const userId = item.userId || req.userId;
          const s = sections.get(item.sectionId);
          if (!s) {
            results.push({ itemId: item.itemId, result: 'refused', code: 'section_gone' });
            continue;
          }
          const [current] = await q('SELECT status FROM scx_enrollments WHERE section_id = $1 AND user_id = $2', [s.id, userId]);
          const from = current ? current.status : null;
          const row = (action, toStatus) => hist.push({ ...base, userId, termId: s.term_id, sectionId: s.id, courseCode: item.courseCode || s.course_code, credits: item.credits, action, fromStatus: from, toStatus });
          if (item.action === 'add' || item.action === 'audit') {
            if (from && COUNTED.includes(from)) {
              results.push({ itemId: item.itemId, result: 'refused', code: 'already_enrolled' });
              continue;
            }
            const full = s.seats !== null && s.seats !== undefined && (await taken(q, s.id, { exceptUserId: userId, exceptRequestId: requestId, exceptOwnHolds: true })) >= Number(s.seats);
            if (full) {
              if (history.waitlist === true) {
                if (from !== 'waitlisted' && Number.isInteger(history.waitlistMax)
                  && Number((await q("SELECT count(*)::int AS n FROM scx_enrollments WHERE section_id = $1 AND status = 'waitlisted'", [s.id]))[0].n) >= history.waitlistMax) {
                  results.push({ itemId: item.itemId, result: 'refused', code: 'waitlist_full' });
                  continue;
                }
                if (from !== 'waitlisted') {
                  await put(s, userId, 'waitlisted');
                  row('waitlist', 'waitlisted');
                }
                results.push({ itemId: item.itemId, result: 'waitlisted', code: 'section_full' });
              } else results.push({ itemId: item.itemId, result: 'refused', code: 'section_full' });
              continue;
            }
            const to = item.action === 'add' ? 'enrolled' : 'audit';
            await put(s, userId, to);
            await q('DELETE FROM scx_seat_holds WHERE section_id = $1 AND user_id = $2', [s.id, userId]);
            seated.push({ sectionId: s.id, userId });
            row(item.action === 'add' && base.source === 'waitlist' ? 'promoted' : item.action, to);
            results.push({ itemId: item.itemId, result: 'applied', code: null });
          } else if (item.action === 'drop' || item.action === 'withdraw') {
            if (!from || !COUNTED.includes(from)) {
              results.push({ itemId: item.itemId, result: 'refused', code: 'not_enrolled' });
              continue;
            }
            if (item.action === 'drop') {
              await q('DELETE FROM scx_enrollments WHERE section_id = $1 AND user_id = $2', [s.id, userId]);
              if (history.keepDrops !== false) row('drop', null);
            } else {
              await put(s, userId, 'withdrawn');
              row('withdraw', 'withdrawn');
            }
            results.push({ itemId: item.itemId, result: 'applied', code: null });
          } else results.push({ itemId: item.itemId, result: 'refused', code: 'invalid' });
        }
        await q('DELETE FROM scx_seat_holds WHERE request_id = $1', [requestId]);
        for (const x of seated) {
          await q(`WITH open AS (
              SELECT id FROM scx_registration_requests
              WHERE user_id = $1 AND source = 'waitlist' AND status = 'pending' AND case_id IS NULL AND id <> $3 AND data->'items' @> $2::jsonb FOR UPDATE SKIP LOCKED),
            offers AS (UPDATE scx_registration_requests SET status = 'stale', version = version + 1, updated_at = now() WHERE id IN (SELECT id FROM open) RETURNING id)
            DELETE FROM scx_seat_holds WHERE request_id IN (SELECT id FROM offers)`, [x.userId, JSON.stringify([{ sectionId: x.sectionId }]), requestId]);
        }
        await insertHistory(q, hist);
        const byItem = new Map(results.map((r) => [r.itemId, r]));
        const nextItems = req.items.map((x) => (byItem.has(x.itemId) ? { ...x, result: byItem.get(x.itemId).result, code: byItem.get(x.itemId).code } : x));
        const status = results.length && results.every((r) => r.result === 'applied') ? 'applied' : 'partly_applied';
        const [saved] = await q(`UPDATE scx_registration_requests SET status = $2, data = $3::jsonb, version = version + 1, updated_at = now() WHERE id = $1 RETURNING *`,
          [requestId, status, JSON.stringify({ items: nextItems, exceptions: req.exceptions })]);
        out = { request: toRequest(saved), results };
      });
      return out;
    },

    async addEnrolmentHistory(list) {
      const rowsIn = (Array.isArray(list) ? list : [list]).filter(Boolean);
      if (!rowsIn.length) return 0;
      await insertHistory((text, params) => rows(text, params), rowsIn);
      return rowsIn.length;
    },

    async listEnrolmentHistory({ userId, termId, sectionId, limit, offset } = {}) {
      const out = [];
      const params = [];
      if (userId) out.push(`user_id = $${params.push(userId)}`);
      if (termId) out.push(`term_id = $${params.push(termId)}`);
      if (sectionId) out.push(`section_id = $${params.push(sectionId)}`);
      const n = params.length;
      return (await rows(`SELECT * FROM scx_enrollment_history ${out.length ? `WHERE ${out.join(' AND ')}` : ''} ORDER BY at DESC, seq DESC LIMIT $${n + 1} OFFSET $${n + 2}`,
        [...params, lim(limit), off(offset)])).map(toHistory);
    },

    async getSectionLink(sectionId) {
      return toLink(await one('SELECT * FROM scx_section_links WHERE section_id = $1', [sectionId]));
    },

    async listSectionLinks(sectionIds) {
      const ids = [...new Set(sectionIds || [])];
      if (!ids.length) return [];
      return (await rows('SELECT * FROM scx_section_links WHERE section_id = ANY($1::text[])', [ids])).map(toLink);
    },

    async saveSectionLink({ sectionId, classCode, updatedAt, updatedBy }) {
      if (classCode === null || classCode === undefined || classCode === '') {
        await rows('DELETE FROM scx_section_links WHERE section_id = $1', [sectionId]);
        return null;
      }
      return toLink(await one(`INSERT INTO scx_section_links (section_id, class_code, updated_at, updated_by) VALUES ($1, $2, coalesce($3::timestamptz, now()), $4)
        ON CONFLICT (section_id) DO UPDATE SET class_code = EXCLUDED.class_code, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by RETURNING *`,
      [sectionId, classCode, updatedAt || null, updatedBy || '']));
    },
  };
};

module.exports.insertHistory = insertHistory;
