'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const CLASH_LIMIT = 500;
const DATA = ['start', 'end', 'rooms', 'invigilatorIds', 'note', 'round', 'editors', 'published', 'cancel'];
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const minutes = (t) => (typeof t === 'string' && /^\d{2}:\d{2}$/.test(t) ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : 0);

module.exports = function examsPostgres({ rows, one, inTransaction, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);

  const toSlot = (r) => r && {
    id: r.id,
    termId: r.term_id,
    sectionId: r.section_id,
    unitId: r.unit_id || null,
    kind: r.kind,
    date: r.date || null,
    start: (r.data || {}).start || null,
    end: (r.data || {}).end || null,
    rooms: Array.isArray((r.data || {}).rooms) ? r.data.rooms : [],
    invigilatorIds: Array.isArray((r.data || {}).invigilatorIds) ? r.data.invigilatorIds : [],
    forUserIds: Array.isArray(r.for_user_ids) ? r.for_user_ids : [],
    note: (r.data || {}).note || { en: '', th: '' },
    status: r.status,
    round: Number((r.data || {}).round) || 0,
    editors: Array.isArray((r.data || {}).editors) ? r.data.editors : [],
    batchId: r.batch_id || null,
    published: (r.data || {}).published || null,
    cancel: (r.data || {}).cancel === true,
    version: Number(r.version) || 0,
    publishedAt: iso(r.published_at),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
  const toSeat = (r) => r && { slotId: r.slot_id, userId: r.user_id, room: r.room || null, seat: r.seat === null ? null : Number(r.seat), extraMinutes: Number(r.extra_minutes) || 0, separateRoom: r.separate_room === true };
  const toBatch = (r) => r && {
    id: r.id, termId: r.term_id, unitId: r.unit_id || null, slotIds: Array.isArray(r.slot_ids) ? r.slot_ids : [], digest: r.digest || '', status: r.status, caseId: r.case_id || null,
    createdBy: r.created_by || '', createdAt: iso(r.created_at),
  };

  function slotWhere({ termId, sectionIds, unitIds, status, date, userId, kind, batchId, ids, live } = {}, params) {
    const where = [];
    if (termId) where.push(`term_id = $${params.push(termId)}`);
    if (Array.isArray(sectionIds)) where.push(`section_id = ANY($${params.push(sectionIds.map(String))}::text[])`);
    if (Array.isArray(unitIds)) where.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    if (Array.isArray(ids)) where.push(`id = ANY($${params.push(ids.map(String))}::text[])`);
    const statuses = asList(status);
    if (statuses) where.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    const kinds = asList(kind);
    if (kinds) where.push(`kind = ANY($${params.push(kinds.map(String))}::text[])`);
    if (live) where.push("status <> 'cancelled' AND jsonb_typeof(data->'published') = 'object'");
    if (date) where.push(`${live ? "data->'published'->>'date'" : 'date'} = $${params.push(date)}`);
    if (batchId) where.push(`batch_id = $${params.push(batchId)}`);
    if (userId) {
      const p = params.push(String(userId));
      where.push(`((kind <> 'makeup' AND section_id IN (SELECT section_id FROM scx_enrollments WHERE user_id = $${p} AND status IN ('enrolled', 'audit'))) OR (kind = 'makeup' AND ${live ? "coalesce(data->'published'->'forUserIds', '[]'::jsonb)" : 'for_user_ids'} ? $${p}))`);
    }
    return where.length ? `WHERE ${where.join(' AND ')}` : '';
  }

  return {
    async getExamSlot(id) {
      return toSlot(await one('SELECT * FROM scx_exam_slots WHERE id = $1', [String(id)]));
    },

    async listExamSlots({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const where = slotWhere(filter, params);
      return (await rows(`SELECT * FROM scx_exam_slots ${where} ORDER BY date NULLS LAST, start_min, id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toSlot);
    },

    async countExamSlots(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_exam_slots ${slotWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveExamSlot(slot, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      const id = slot.id || `exs_${crypto.randomUUID()}`;
      const data = JSON.stringify(Object.fromEntries(DATA.map((k) => [k, slot[k] === undefined ? null : slot[k]])));
      const forUsers = JSON.stringify(Array.isArray(slot.forUserIds) ? slot.forUserIds : []);
      const vals = [id, slot.termId, slot.sectionId, slot.unitId || null, slot.kind, slot.date || null, minutes(slot.start), minutes(slot.end), slot.status || 'draft', slot.batchId || null, forUsers, data, slot.publishedAt || null];
      try {
        if (expected === 0) {
          return toSlot(await one(`INSERT INTO scx_exam_slots (id, term_id, section_id, unit_id, kind, date, start_min, end_min, status, batch_id, for_user_ids, data, published_at, version)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13::timestamptz, 1) RETURNING *`, vals));
        }
        const r = await one(`UPDATE scx_exam_slots SET term_id = $2, section_id = $3, unit_id = $4, kind = $5, date = $6, start_min = $7, end_min = $8, status = $9, batch_id = $10,
          for_user_ids = $11::jsonb, data = $12::jsonb, published_at = $13::timestamptz, version = version + 1, updated_at = now() WHERE id = $1 AND version = $14 RETURNING *`, [...vals, expected]);
        if (!r) throw new ConflictError('version');
        return toSlot(r);
      } catch (err) {
        if (err.code === '23505') throw new ConflictError(expected === 0 && /pkey/.test(String(err.constraint || '')) ? 'version' : 'slot');
        throw err;
      }
    },

    async replaceExamSeats(slotId, seats = []) {
      await inTransaction(async (q) => {
        await q('DELETE FROM scx_exam_seats WHERE slot_id = $1', [slotId]);
        for (let i = 0; i < seats.length; i += 500) {
          const part = seats.slice(i, i + 500);
          await q(`INSERT INTO scx_exam_seats (slot_id, user_id, room, seat, extra_minutes, separate_room)
            SELECT $1, * FROM unnest($2::text[], $3::text[], $4::int[], $5::int[], $6::boolean[])`, [
            slotId, part.map((s) => s.userId), part.map((s) => s.room || null), part.map((s) => (s.seat === undefined || s.seat === null ? null : Number(s.seat))),
            part.map((s) => Number(s.extraMinutes) || 0), part.map((s) => s.separateRoom === true),
          ]);
        }
      });
      return seats.length;
    },

    async listExamSeats({ slotId, slotIds, userId } = {}) {
      const params = [];
      const where = [];
      if (slotId) where.push(`slot_id = $${params.push(slotId)}`);
      if (Array.isArray(slotIds)) where.push(`slot_id = ANY($${params.push(slotIds.map(String))}::text[])`);
      if (userId) where.push(`user_id = $${params.push(userId)}`);
      return (await rows(`SELECT * FROM scx_exam_seats ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY slot_id, room NULLS LAST, seat NULLS LAST LIMIT ${LIMIT}`, params)).map(toSeat);
    },

    async examClashes({ termId, unitIds, padMinutes = 0 } = {}) {
      const params = [termId, Math.max(0, Math.floor(Number(padMinutes) || 0))];
      const unitFilter = Array.isArray(unitIds) ? `AND (a.unit_id = ANY($${params.push(unitIds.map(String))}::text[]) OR b.unit_id = ANY($${params.length}::text[]))` : '';
      const list = await rows(`WITH s AS (SELECT id, section_id, unit_id, kind, date, start_min, end_min, for_user_ids FROM scx_exam_slots WHERE term_id = $1 AND status <> 'cancelled' AND date IS NOT NULL),
        m AS (
          SELECT s.id AS slot_id, s.unit_id, e.user_id, s.date, s.start_min, s.end_min FROM s JOIN scx_enrollments e ON e.section_id = s.section_id AND e.status IN ('enrolled', 'audit') WHERE s.kind <> 'makeup'
          UNION SELECT s.id, s.unit_id, u.user_id, s.date, s.start_min, s.end_min FROM s CROSS JOIN LATERAL jsonb_array_elements_text(s.for_user_ids) AS u(user_id) WHERE s.kind = 'makeup'
        )
        SELECT a.user_id, a.slot_id AS slot_a, b.slot_id AS slot_b FROM m a JOIN m b ON a.user_id = b.user_id AND a.date = b.date AND a.slot_id < b.slot_id
          AND a.start_min < b.end_min + $2 AND b.start_min < a.end_min + $2 ${unitFilter}
        ORDER BY a.slot_id, b.slot_id, a.user_id LIMIT ${CLASH_LIMIT}`, params);
      return list.map((r) => ({ userId: r.user_id, slotA: r.slot_a, slotB: r.slot_b }));
    },

    async roomClashes({ termId } = {}) {
      const list = await rows(`WITH s AS (SELECT id, date, start_min, end_min, data FROM scx_exam_slots WHERE term_id = $1 AND status <> 'cancelled' AND date IS NOT NULL),
        r AS (SELECT s.id, s.date, s.start_min, s.end_min, x->>'room' AS room, coalesce(x->>'building', '') AS building, coalesce(x->>'campusId', '') AS campus_id
          FROM s CROSS JOIN LATERAL jsonb_array_elements(coalesce(s.data->'rooms', '[]'::jsonb)) AS x)
        SELECT DISTINCT a.id AS slot_a, b.id AS slot_b, a.room, a.building, a.campus_id FROM r a JOIN r b ON a.id < b.id AND a.date = b.date AND a.room = b.room
          AND a.building = b.building AND a.campus_id = b.campus_id AND a.start_min < b.end_min AND b.start_min < a.end_min
        ORDER BY 1, 2 LIMIT ${CLASH_LIMIT}`, [termId]);
      return list.map((r) => ({ slotA: r.slot_a, slotB: r.slot_b, room: r.room, building: r.building, campusId: r.campus_id }));
    },

    async createExamBatch(b) {
      try {
        return toBatch(await one(`INSERT INTO scx_exam_batches (id, term_id, unit_id, slot_ids, digest, status, case_id, created_by, created_at)
          VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, coalesce($9::timestamptz, now())) RETURNING *`, [
          b.id || `exb_${crypto.randomUUID()}`, b.termId, b.unitId || null, JSON.stringify(b.slotIds || []), b.digest || '', b.status || 'pending', b.caseId || null, b.createdBy || '', b.createdAt || null,
        ]));
      } catch (err) {
        if (err.code === '23505') throw new ConflictError('id');
        throw err;
      }
    },

    async getExamBatch(id) {
      return toBatch(await one('SELECT * FROM scx_exam_batches WHERE id = $1', [String(id)]));
    },

    async updateExamBatch(id, patch = {}, { from } = {}) {
      const params = [String(id)];
      const sets = [];
      if (patch.status !== undefined) sets.push(`status = $${params.push(patch.status)}`);
      if (patch.caseId !== undefined) sets.push(`case_id = $${params.push(patch.caseId)}`);
      if (patch.digest !== undefined) sets.push(`digest = $${params.push(patch.digest)}`);
      if (!sets.length) return this.getExamBatch(id);
      const froms = asList(from);
      const guard = froms ? ` AND status = ANY($${params.push(froms)}::text[])` : '';
      const r = await one(`UPDATE scx_exam_batches SET ${sets.join(', ')} WHERE id = $1${guard} RETURNING *`, params);
      if (!r) throw new ConflictError(froms && await this.getExamBatch(id) ? 'status' : 'batch');
      return toBatch(r);
    },

    async listExamBatches({ termId, unitIds, status, caseId, limit = 200, offset = 0 } = {}) {
      const params = [];
      const where = [];
      if (termId) where.push(`term_id = $${params.push(termId)}`);
      if (Array.isArray(unitIds)) where.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
      const statuses = asList(status);
      if (statuses) where.push(`status = ANY($${params.push(statuses)}::text[])`);
      if (caseId) where.push(`case_id = $${params.push(caseId)}`);
      return (await rows(`SELECT * FROM scx_exam_batches ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toBatch);
    },
  };
};
