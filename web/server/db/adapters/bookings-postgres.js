'use strict';

const crypto = require('node:crypto');

const LIMIT = 5000;
const MEETING_LIMIT = 500;
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const nextDay = (date) => new Date(Date.parse(`${date}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
const HOLDING = ['pending', 'approved', 'checked_out'];
const low = (v) => String(v || '').trim().toLowerCase();

module.exports = function bookingsPostgres({ rows, one, inTransaction, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const toResource = (r) => r && {
    id: r.id, unitId: r.unit_id, kind: r.kind, code: r.code, name: r.name || { en: '', th: '' }, description: r.description || { en: '', th: '' }, campusId: r.campus_id || null,
    building: r.building || '', room: r.room || '', timetableRoom: r.timetable_room === true, capacity: r.capacity === null ? null : Number(r.capacity), audience: r.audience,
    unitOnly: r.unit_only === true, requiresApproval: r.requires_approval === true, managerIds: r.manager_ids || [], rules: r.rules || {}, active: r.active !== false,
    editors: r.editors || [], createdBy: r.created_by || null, version: Number(r.version) || 0, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
  const toBooking = (r) => r && {
    id: r.id, resourceId: r.resource_id, unitId: r.unit_id, userId: r.user_id, kind: r.kind, date: r.on_date || null, start: r.start_time || null, end: r.end_time || null,
    fromDate: r.from_date || null, toDate: r.to_date || null, startsAt: iso(r.starts_at), endsAt: iso(r.ends_at), purpose: r.purpose || '', attendees: r.attendees === null ? null : Number(r.attendees),
    status: r.status, caseId: r.case_id || null, note: r.note || '', cancelledBy: r.cancelled_by || null, version: Number(r.version) || 0, createdAt: iso(r.created_at),
    decidedAt: iso(r.decided_at), cancelledAt: iso(r.cancelled_at), checkedOutAt: iso(r.checked_out_at), returnedAt: iso(r.returned_at),
  };

  function resourceWhere({ unitIds, kind, active, campusId, q, ids, timetableRoom, bookable } = {}, params) {
    const out = [];
    if (Array.isArray(unitIds)) out.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    if (kind) out.push(`kind = $${params.push(String(kind))}`);
    if (active === true || active === false) out.push(`active = $${params.push(active)}`);
    if (campusId) out.push(`campus_id = $${params.push(String(campusId))}`);
    if (Array.isArray(ids)) out.push(`id = ANY($${params.push(ids.map(String))}::text[])`);
    if (timetableRoom === true || timetableRoom === false) out.push(`timetable_room = $${params.push(timetableRoom)}`);
    if (q) {
      const like = `%${low(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const n = params.push(like);
      out.push(`(lower(code) LIKE $${n} OR lower(name->>'en') LIKE $${n} OR lower(name->>'th') LIKE $${n})`);
    }
    if (bookable) {
      out.push('active');
      if (bookable.student) out.push("audience = 'all'");
      out.push(`(NOT unit_only OR unit_id = ANY($${params.push((bookable.unitIds || []).map(String))}::text[]))`);
    }
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  function bookingWhere({ resourceId, resourceIds, unitIds, userId, status, kind, from, to, caseId, ids, endsBefore, endsAfter, startsBefore, decidedSince, cancelledSince } = {}, params) {
    const out = [];
    if (resourceId) out.push(`resource_id = $${params.push(String(resourceId))}`);
    if (Array.isArray(resourceIds)) out.push(`resource_id = ANY($${params.push(resourceIds.map(String))}::text[])`);
    if (Array.isArray(unitIds)) out.push(`unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    if (userId) out.push(`user_id = $${params.push(String(userId))}`);
    const statuses = asList(status);
    if (statuses) out.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (kind) out.push(`kind = $${params.push(String(kind))}`);
    if (caseId) out.push(`case_id = $${params.push(String(caseId))}`);
    if (Array.isArray(ids)) out.push(`id = ANY($${params.push(ids.map(String))}::text[])`);
    if (from) out.push(`ends_at > $${params.push(from)}::timestamptz`);
    if (to) out.push(`starts_at < $${params.push(to)}::timestamptz`);
    if (endsBefore) out.push(`ends_at <= $${params.push(endsBefore)}::timestamptz`);
    if (endsAfter) out.push(`ends_at > $${params.push(endsAfter)}::timestamptz`);
    if (startsBefore) out.push(`starts_at <= $${params.push(startsBefore)}::timestamptz`);
    if (decidedSince) out.push(`decided_at >= $${params.push(decidedSince)}::timestamptz`);
    if (cancelledSince) out.push(`cancelled_at >= $${params.push(cancelledSince)}::timestamptz`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }

  const RESOURCE_COLS = 'id, unit_id, kind, code, name, description, campus_id, building, room, timetable_room, capacity, audience, unit_only, requires_approval, manager_ids, rules, active, editors, created_by';
  const resourceVals = (r) => [r.id || `brs_${crypto.randomUUID()}`, String(r.unitId), r.kind, String(r.code), JSON.stringify(r.name || {}), JSON.stringify(r.description || {}), r.campusId || null,
    r.building || '', r.room || '', r.timetableRoom === true, r.capacity === null || r.capacity === undefined ? null : Number(r.capacity), r.audience || 'all', r.unitOnly === true,
    r.requiresApproval === true, JSON.stringify(Array.isArray(r.managerIds) ? r.managerIds : []), JSON.stringify(r.rules || {}), r.active !== false,
    JSON.stringify(Array.isArray(r.editors) ? r.editors : []), r.createdBy || ''];
  const codeClash = (err) => err && err.code === '23505';

  return {
    async getBookingResource(id) {
      return toResource(await one('SELECT * FROM scx_booking_resources WHERE id = $1', [String(id)]));
    },

    async listBookingResources({ limit = 200, offset = 0, ...filter } = {}) {
      const params = [];
      const w = resourceWhere(filter, params);
      return (await rows(`SELECT * FROM scx_booking_resources ${w} ORDER BY lower(code), id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toResource);
    },

    async countBookingResources(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_booking_resources ${resourceWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveBookingResource(r, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      const vals = resourceVals(r);
      try {
        if (expected === 0) {
          const made = await one(`INSERT INTO scx_booking_resources (${RESOURCE_COLS}, version, created_at, updated_at)
            VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16::jsonb, $17, $18::jsonb, $19, 1, now(), now())
            ON CONFLICT (id) DO NOTHING RETURNING *`, vals);
          if (!made) throw new ConflictError('version');
          return toResource(made);
        }
        const saved = await one(`UPDATE scx_booking_resources SET unit_id = $2, kind = $3, code = $4, name = $5::jsonb, description = $6::jsonb, campus_id = $7, building = $8, room = $9,
          timetable_room = $10, capacity = $11, audience = $12, unit_only = $13, requires_approval = $14, manager_ids = $15::jsonb, rules = $16::jsonb, active = $17, editors = $18::jsonb,
          version = version + 1, updated_at = now() WHERE id = $1 AND version = $19 RETURNING *`, [...vals.slice(0, 18), expected]);
        if (!saved) throw new ConflictError('version');
        return toResource(saved);
      } catch (err) {
        if (codeClash(err)) throw new ConflictError('code');
        throw err;
      }
    },

    async createBooking(b, slotKeys, { maxActive = 0, now = new Date().toISOString(), resourceVersion = null } = {}) {
      const keys = [...new Set(slotKeys)].sort();
      if (!keys.length) throw new ConflictError('slot_taken');
      let made = null;
      await inTransaction(async (q) => {
        await q('SELECT pg_advisory_xact_lock(hashtext($1))', [`bk|${b.userId}`]);
        if (resourceVersion !== null) {
          const [r] = await q('SELECT version, active FROM scx_booking_resources WHERE id = $1 FOR SHARE', [String(b.resourceId)]);
          if (!r || !r.active || Number(r.version) !== Number(resourceVersion)) throw new ConflictError('resource');
        }
        if (maxActive > 0) {
          const [{ n }] = await q(`SELECT count(*)::int AS n FROM scx_bookings WHERE user_id = $1
            AND (status = 'checked_out' OR (status IN ('pending', 'approved') AND ends_at > $2::timestamptz))`, [String(b.userId), now]);
          if (Number(n) >= maxActive) throw new ConflictError('too_many');
        }
        [made] = await q(`INSERT INTO scx_bookings (id, resource_id, unit_id, user_id, kind, on_date, start_time, end_time, from_date, to_date, starts_at, ends_at, purpose, attendees,
          status, case_id, note, cancelled_by, version, created_at, decided_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz, $12::timestamptz, $13, $14, $15, $16, $17, NULL, 1, $18::timestamptz, $19::timestamptz) RETURNING *`, [
          b.id || `bk_${crypto.randomUUID()}`, String(b.resourceId), String(b.unitId), String(b.userId), b.kind, b.date || null, b.start || null, b.end || null, b.fromDate || null, b.toDate || null,
          b.startsAt, b.endsAt, b.purpose || '', b.attendees === null || b.attendees === undefined ? null : Number(b.attendees), b.status || 'pending', b.caseId || null, b.note || '',
          b.createdAt || now, b.decidedAt || null]);
        const inserted = await q(`INSERT INTO scx_booking_slots (resource_id, slot, booking_id) SELECT $1, k, $3 FROM unnest($2::text[]) AS k ORDER BY k
          ON CONFLICT DO NOTHING RETURNING slot`, [String(b.resourceId), keys, made.id]);
        if (inserted.length < keys.length) throw new ConflictError('slot_taken');
      });
      return toBooking(made);
    },

    async setBookingStatus({ id, expectedVersion, status, patch = {}, releaseAfter = null }) {
      let saved = null;
      await inTransaction(async (q) => {
        const cur = toBooking((await q('SELECT * FROM scx_bookings WHERE id = $1 FOR UPDATE', [String(id)]))[0] || null);
        if (!cur || cur.version !== (Number(expectedVersion) || 0)) throw new ConflictError('version');
        const n = { ...cur, ...patch, status: status || cur.status };
        [saved] = await q(`UPDATE scx_bookings SET status = $2, purpose = $3, attendees = $4, case_id = $5, note = $6, cancelled_by = $7, decided_at = $8::timestamptz,
          cancelled_at = $9::timestamptz, checked_out_at = $10::timestamptz, returned_at = $11::timestamptz, version = version + 1 WHERE id = $1 RETURNING *`, [
          cur.id, n.status, n.purpose || '', n.attendees === null || n.attendees === undefined ? null : Number(n.attendees), n.caseId || null, n.note || '', n.cancelledBy || null,
          n.decidedAt || null, n.cancelledAt || null, n.checkedOutAt || null, n.returnedAt || null]);
        if (n.status === 'returned' && releaseAfter) await q('DELETE FROM scx_booking_slots WHERE booking_id = $1 AND left(slot, 10) > $2', [cur.id, String(releaseAfter)]);
        else if (!HOLDING.includes(n.status)) await q('DELETE FROM scx_booking_slots WHERE booking_id = $1', [cur.id]);
      });
      return toBooking(saved);
    },

    async getBooking(id) {
      return toBooking(await one('SELECT * FROM scx_bookings WHERE id = $1', [String(id)]));
    },

    async listBookings({ limit = 200, offset = 0, order = 'asc', ...filter } = {}) {
      const params = [];
      const w = bookingWhere(filter, params);
      const dir = order === 'desc' ? 'DESC' : 'ASC';
      return (await rows(`SELECT * FROM scx_bookings ${w} ORDER BY starts_at ${dir}, id ${dir} LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toBooking);
    },

    async countBookings(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_bookings ${bookingWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async busySlots({ resourceId, from, to }) {
      return (await rows(`SELECT s.slot, b.status FROM scx_booking_slots s JOIN scx_bookings b ON b.id = s.booking_id
        WHERE s.resource_id = $1 AND s.slot >= $2 AND s.slot < $3 AND b.status = ANY($4::text[]) ORDER BY s.slot`, [String(resourceId), String(from), nextDay(String(to)), HOLDING]))
        .map((r) => ({ slot: r.slot, status: r.status }));
    },

    async dueBookings({ status, kind, startsBefore, endsBefore, endsAfter, limit = 500 } = {}) {
      const params = [];
      const w = bookingWhere({ status, kind, startsBefore, endsBefore, endsAfter }, params);
      return (await rows(`SELECT * FROM scx_bookings ${w} ORDER BY starts_at, id LIMIT $${params.push(lim(limit))}`, params)).map(toBooking);
    },

    async roomMeetings({ termIds, campusId = '', building = '', room = '', rooms = null }) {
      const wanted = (Array.isArray(rooms) ? rooms : [{ campusId, building, room }]).filter((x) => low(x.room));
      if (!wanted.length || !Array.isArray(termIds) || !termIds.length) return [];
      const list = await rows(`SELECT s.id AS section_id, s.course_code, s.section, s.term_id, m->>'day' AS day, m->>'start' AS start_time, m->>'end' AS end_time,
        m->>'room' AS room, coalesce(m->>'building', '') AS building, coalesce(m->>'campusId', '') AS campus_id
        FROM scx_sections s CROSS JOIN LATERAL jsonb_array_elements(s.schedule) AS m
        WHERE s.term_id = ANY($1::text[]) AND lower(btrim(m->>'room')) = ANY($2::text[])
          AND EXISTS (SELECT 1 FROM unnest($2::text[], $3::text[], $4::text[]) AS w(room, building, campus_id)
            WHERE w.room = lower(btrim(m->>'room'))
              AND (coalesce(m->>'building', '') = '' OR w.building IS NULL OR lower(btrim(m->>'building')) = w.building)
              AND (coalesce(m->>'campusId', '') = '' OR w.campus_id IS NULL OR m->>'campusId' = w.campus_id))
        LIMIT $5`, [termIds.map(String), wanted.map((x) => low(x.room)), wanted.map((x) => (x.building ? low(x.building) : null)), wanted.map((x) => x.campusId || null), MEETING_LIMIT * wanted.length]);
      const fits = (m, x) => low(m.room) === low(x.room) && (!m.building || !x.building || low(m.building) === low(x.building)) && (!m.campus_id || !x.campusId || m.campus_id === x.campusId);
      return list.filter((m) => wanted.some((x) => fits(m, x))).map((m) => ({
        sectionId: m.section_id, courseCode: m.course_code, section: m.section, termId: m.term_id, day: Number(m.day), start: m.start_time, end: m.end_time,
        room: m.room, building: m.building, campusId: m.campus_id,
      }));
    },
  };
};
