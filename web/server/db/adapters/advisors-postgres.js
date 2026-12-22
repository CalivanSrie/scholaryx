'use strict';

const crypto = require('node:crypto');

const LIMIT = 500;
const lim = (n) => Math.max(0, Math.min(LIMIT, Math.floor(Number(n) || 0)));
const off = (n) => Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(Number(n) || 0)));
const asList = (v) => (v === undefined || v === null || v === '' ? null : Array.isArray(v) ? v : [v]);
const like = (q) => `%${String(q).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
const STUDENT = `(EXISTS (SELECT 1 FROM scx_user_roles r WHERE r.user_id = u.id AND r.role_id = 'student')
  OR (u.org_unit_id IS NULL AND u.role = 'student' AND NOT EXISTS (SELECT 1 FROM scx_user_roles r WHERE r.user_id = u.id)))`;
const CONFIRMED = 'COALESCE(u.advisor_id IS NOT NULL AND u.advisor_records = u.advisor_id AND u.id <> u.advisor_id, FALSE)';
const FLAG_JOIN = `LEFT JOIN scx_advisor_flags f ON f.user_id = u.id AND f.advisor_id = u.advisor_id AND ${CONFIRMED}`;
const ABSENCE_AT = { warn: "f.absence IN ('warn', 'limit')", limit: "f.absence = 'limit'" };
const FLAGGED = (live) => {
  if (!live) return 'f.flagged_at IS NOT NULL';
  const parts = [...(live.lowGpax === true ? ['f.low_gpax'] : []), ...(ABSENCE_AT[live.absenceLevel] ? [ABSENCE_AT[live.absenceLevel]] : [])];
  return parts.length ? `(f.flagged_at IS NOT NULL AND (${parts.join(' OR ')}))` : 'FALSE';
};

module.exports = function advisorsPostgres({ rows, one, inTransaction, ConflictError }) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  const flagOut = (r) => (r.f_user_id ? { termId: r.f_term_id || null, lowGpax: r.f_low_gpax === true, absence: r.f_absence || null, flaggedAt: iso(r.f_flagged_at), checkedAt: iso(r.f_checked_at) } : null);
  const toStudent = (r) => r && {
    id: r.id, studentId: r.student_id || '', name: r.name || '', email: r.email || '', orgUnitId: r.org_unit_id || null, advisorId: r.advisor_id || null, advisorRecords: r.advisor_records || null,
    flag: flagOut(r),
  };
  const toAppointment = (r) => r && {
    id: r.id, advisorId: r.advisor_id, studentId: r.student_id || null, date: r.on_date, start: r.start_time, end: r.end_time, startsAt: iso(r.starts_at), endsAt: iso(r.ends_at),
    mode: r.mode, place: r.place || '', link: r.link || '', topic: r.topic || '', status: r.status, cancelledBy: r.cancelled_by || null, cancelledAt: iso(r.cancelled_at),
    bookedBy: r.booked_by || null, bookedAt: iso(r.booked_at), version: Number(r.version) || 0, createdAt: iso(r.created_at),
  };
  const toNote = (r) => r && {
    id: r.id, studentId: r.student_id, advisorId: r.advisor_id, appointmentId: r.appointment_id || null, on: r.on_date, kind: r.kind, sealed: r.sealed || '', shared: r.shared === true,
    version: Number(r.version) || 0, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
  const SELECT_STUDENT = `SELECT u.id, u.student_id, u.name, u.email, u.org_unit_id, u.advisor_id, u.advisor_records,
    f.user_id AS f_user_id, f.term_id AS f_term_id, f.low_gpax AS f_low_gpax, f.absence AS f_absence, f.flagged_at AS f_flagged_at, f.checked_at AS f_checked_at
    FROM scx_users u ${FLAG_JOIN}`;

  function adviseeWhere({ advisorId, userId, q, flagged, flaggedSince, live } = {}, params) {
    const out = [`u.active`, STUDENT, CONFIRMED, `u.advisor_id = $${params.push(String(advisorId || ''))}`];
    if (userId) out.push(`u.id = $${params.push(String(userId))}`);
    if (q) {
      const n = params.push(like(q));
      out.push(`(u.name ILIKE $${n} OR u.student_id ILIKE $${n})`);
    }
    if (flagged) out.push(FLAGGED(live));
    if (flaggedSince) out.push(`f.flagged_at >= $${params.push(flaggedSince)}::timestamptz`);
    return `WHERE ${out.join(' AND ')}`;
  }
  function advisingWhere({ unitIds, advisor, flagged, q, live } = {}, params) {
    const out = ['u.active', STUDENT];
    if (Array.isArray(unitIds)) out.push(`u.org_unit_id = ANY($${params.push(unitIds.map(String))}::text[])`);
    if (advisor === 'none') out.push('u.advisor_id IS NULL');
    else if (advisor === 'unconfirmed') out.push(`u.advisor_id IS NOT NULL AND NOT (${CONFIRMED})`);
    else if (advisor === 'any') out.push(CONFIRMED);
    if (q) {
      const n = params.push(like(q));
      out.push(`(u.name ILIKE $${n} OR u.student_id ILIKE $${n})`);
    }
    if (flagged) out.push(FLAGGED(live));
    return `WHERE ${out.join(' AND ')}`;
  }
  function appointmentWhere({ advisorId, studentId, status, from, to, since } = {}, params) {
    const out = [];
    if (advisorId) out.push(`advisor_id = $${params.push(String(advisorId))}`);
    if (studentId) out.push(`student_id = $${params.push(String(studentId))}`);
    const statuses = asList(status);
    if (statuses) out.push(`status = ANY($${params.push(statuses.map(String))}::text[])`);
    if (from) out.push(`starts_at >= $${params.push(from)}::timestamptz`);
    if (to) out.push(`starts_at < $${params.push(to)}::timestamptz`);
    if (since) {
      const n = params.push(since);
      out.push(`(booked_at >= $${n}::timestamptz OR cancelled_at >= $${n}::timestamptz)`);
    }
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }
  function noteWhere({ studentId, advisorId, shared, since } = {}, params) {
    const out = [];
    if (studentId) out.push(`student_id = $${params.push(String(studentId))}`);
    if (advisorId) out.push(`advisor_id = $${params.push(String(advisorId))}`);
    if (shared !== undefined && shared !== null) out.push(`shared = $${params.push(Boolean(shared))}`);
    if (since) out.push(`updated_at >= $${params.push(since)}::timestamptz`);
    return out.length ? `WHERE ${out.join(' AND ')}` : '';
  }
  const appointmentValues = (a) => [a.advisorId, a.studentId || null, a.date, a.start, a.end, a.startsAt, a.endsAt, a.mode, String(a.place || ''), String(a.link || ''), String(a.topic || ''),
    a.status, a.cancelledBy || null, a.cancelledAt || null, a.bookedBy || null, a.bookedAt || null];

  return {
    async listAdvisees({ limit = 50, offset = 0, ...filter } = {}) {
      const params = [];
      const w = adviseeWhere(filter, params);
      return (await rows(`${SELECT_STUDENT} ${w} ORDER BY u.name COLLATE scx_name, u.id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toStudent);
    },

    async countAdvisees(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_users u ${FLAG_JOIN} ${adviseeWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async listAdvisingStudents({ limit = 50, offset = 0, ...filter } = {}) {
      const params = [];
      const w = advisingWhere(filter, params);
      return (await rows(`${SELECT_STUDENT} ${w} ORDER BY u.name COLLATE scx_name, u.id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toStudent);
    },

    async countAdvisingStudents(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_users u ${FLAG_JOIN} ${advisingWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async advisingCounts({ unitIds, live } = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS students, count(*) FILTER (WHERE ${CONFIRMED})::int AS with_advisor,
        count(*) FILTER (WHERE u.advisor_id IS NOT NULL AND NOT (${CONFIRMED}))::int AS unconfirmed, count(*) FILTER (WHERE ${FLAGGED(live)})::int AS flagged
        FROM scx_users u ${FLAG_JOIN} ${advisingWhere({ unitIds }, params)}`, params);
      return { students: Number(r && r.students) || 0, withAdvisor: Number(r && r.with_advisor) || 0, unconfirmed: Number(r && r.unconfirmed) || 0, flagged: Number(r && r.flagged) || 0 };
    },

    async advisorLoads({ unitIds, since, live, limit = 50, offset = 0 } = {}) {
      const params = [];
      const w = advisingWhere({ unitIds }, params);
      const s = params.push(since || '1970-01-01T00:00:00.000Z');
      const scoped = (col) => (Array.isArray(unitIds) ? ` AND EXISTS (SELECT 1 FROM scx_users s WHERE s.id = ${col} AND s.org_unit_id = ANY($${params.push(unitIds.map(String))}::text[]))` : '');
      const inMeetings = scoped('a.student_id');
      const inNotes = scoped('n.student_id');
      const list = await rows(`WITH g AS (
          SELECT u.advisor_id, count(*)::int AS advisees, count(*) FILTER (WHERE ${FLAGGED(live)})::int AS flagged
          FROM scx_users u ${FLAG_JOIN} ${w} AND ${CONFIRMED} GROUP BY u.advisor_id
        ), p AS (
          SELECT g.*, count(*) OVER ()::int AS total FROM g ORDER BY g.advisees DESC, g.advisor_id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}
        )
        SELECT p.*, (SELECT count(*)::int FROM scx_advisor_appointments a WHERE a.advisor_id = p.advisor_id AND a.status = 'held' AND a.starts_at >= $${s}::timestamptz${inMeetings}) AS meetings,
          (SELECT max(n.on_date) FROM scx_advisor_notes n WHERE n.advisor_id = p.advisor_id${inNotes}) AS last_note_on
        FROM p ORDER BY p.advisees DESC, p.advisor_id`, params);
      return list.map((r) => ({ advisorId: r.advisor_id, advisees: Number(r.advisees), flagged: Number(r.flagged), meetings: Number(r.meetings) || 0, lastNoteOn: r.last_note_on || null, total: Number(r.total) }));
    },

    async studentsForRisk({ afterId = '', limit = 200 } = {}) {
      const list = await rows(`SELECT u.id, u.student_id, u.name, u.org_unit_id, u.advisor_id, u.advisor_records FROM scx_users u
        WHERE u.active AND ${STUDENT} AND ${CONFIRMED} AND u.id COLLATE "C" > $1 ORDER BY u.id COLLATE "C" LIMIT $2`, [String(afterId || ''), Math.max(0, Math.min(2000, Math.floor(Number(limit) || 0)))]);
      return list.map((r) => ({ id: r.id, studentId: r.student_id || '', name: r.name || '', orgUnitId: r.org_unit_id || null, advisorId: r.advisor_id, advisorRecords: r.advisor_records, active: true }));
    },

    async saveAdvisorFlags(list) {
      const items = (Array.isArray(list) ? list : []).slice(0, 500);
      if (!items.length) return [];
      const made = await rows(`WITH x AS (
          SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::boolean[], $5::text[], $6::timestamptz[]) AS t (user_id, advisor_id, term_id, low_gpax, absence, at)
        ), old AS (
          SELECT o.user_id, o.advisor_id, o.flagged_at FROM scx_advisor_flags o WHERE o.user_id = ANY($1::text[])
        ), up AS (
          INSERT INTO scx_advisor_flags (user_id, advisor_id, term_id, low_gpax, absence, flagged_at, checked_at)
          SELECT x.user_id, x.advisor_id, x.term_id, x.low_gpax, x.absence,
            CASE WHEN x.low_gpax OR x.absence IS NOT NULL THEN coalesce((SELECT old.flagged_at FROM old WHERE old.user_id = x.user_id AND old.advisor_id = x.advisor_id), x.at) END, x.at
          FROM x
          ON CONFLICT (user_id) DO UPDATE SET advisor_id = EXCLUDED.advisor_id, term_id = EXCLUDED.term_id, low_gpax = EXCLUDED.low_gpax, absence = EXCLUDED.absence,
            flagged_at = EXCLUDED.flagged_at, checked_at = EXCLUDED.checked_at
          RETURNING user_id, advisor_id, flagged_at
        )
        SELECT up.user_id FROM up LEFT JOIN old ON old.user_id = up.user_id
        WHERE up.flagged_at IS NOT NULL AND (old.flagged_at IS NULL OR old.advisor_id IS DISTINCT FROM up.advisor_id) ORDER BY up.user_id`, [
        items.map((r) => String(r.userId)), items.map((r) => String(r.advisorId)), items.map((r) => r.termId || null), items.map((r) => r.lowGpax === true),
        items.map((r) => r.absence || null), items.map((r) => r.at || new Date().toISOString())]);
      return made.map((r) => r.user_id);
    },

    async getAdvisorAppointment(id) {
      return toAppointment(await one('SELECT * FROM scx_advisor_appointments WHERE id = $1', [String(id)]));
    },

    async listAdvisorAppointments({ limit = 50, offset = 0, ...filter } = {}) {
      const params = [];
      const w = appointmentWhere(filter, params);
      return (await rows(`SELECT * FROM scx_advisor_appointments ${w} ORDER BY starts_at, id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toAppointment);
    },

    async countAdvisorAppointments(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_advisor_appointments ${appointmentWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveAdvisorAppointment(a, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      const vals = [a.id || `ava_${crypto.randomUUID()}`, ...appointmentValues(a)];
      if (expected === 0) {
        try {
          return toAppointment(await one(`INSERT INTO scx_advisor_appointments (id, advisor_id, student_id, on_date, start_time, end_time, starts_at, ends_at, mode, place, link, topic, status,
            cancelled_by, cancelled_at, booked_by, booked_at, version, created_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz, $9, $10, $11, $12, $13, $14, $15::timestamptz, $16, $17::timestamptz, 1, coalesce($18::timestamptz, now())) RETURNING *`,
          [...vals, a.createdAt || null]));
        } catch (err) {
          if (err.code === '23505') throw new ConflictError('version');
          throw err;
        }
      }
      const r = await one(`UPDATE scx_advisor_appointments SET advisor_id = $2, student_id = $3, on_date = $4, start_time = $5, end_time = $6, starts_at = $7::timestamptz, ends_at = $8::timestamptz,
        mode = $9, place = $10, link = $11, topic = $12, status = $13, cancelled_by = $14, cancelled_at = $15::timestamptz, booked_by = $16, booked_at = $17::timestamptz, version = version + 1
        WHERE id = $1 AND version = $18 RETURNING *`, [...vals, expected]);
      if (!r) throw new ConflictError('version');
      return toAppointment(r);
    },

    async addAdvisorAppointments(advisorId, list) {
      const items = (Array.isArray(list) ? list : []).slice(0, 100);
      if (!items.length) return [];
      let made = [];
      await inTransaction(async (q) => {
        await q("SELECT pg_advisory_xact_lock(hashtext('ava|' || $1))", [String(advisorId)]);
        const clash = await q(`SELECT 1 AS x FROM unnest($2::timestamptz[], $3::timestamptz[]) AS t (s, e)
          WHERE EXISTS (SELECT 1 FROM scx_advisor_appointments a WHERE a.advisor_id = $1 AND a.status <> 'cancelled' AND a.starts_at < t.e AND a.ends_at > t.s) LIMIT 1`,
        [String(advisorId), items.map((r) => r.startsAt), items.map((r) => r.endsAt)]);
        const spans = items.map((r) => [Date.parse(r.startsAt), Date.parse(r.endsAt)]);
        const inner = spans.some(([s, e], i) => spans.some(([s2, e2], j) => i !== j && s2 < e && e2 > s));
        if (clash.length || inner) throw new ConflictError('overlap');
        made = await q(`INSERT INTO scx_advisor_appointments (id, advisor_id, student_id, on_date, start_time, end_time, starts_at, ends_at, mode, place, link, topic, status, booked_by, booked_at, version)
          SELECT t.id, $1, t.student_id, t.on_date, t.start_time, t.end_time, t.starts_at, t.ends_at, t.mode, t.place, t.link, t.topic, t.status, t.booked_by, t.booked_at, 1
          FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::timestamptz[], $8::timestamptz[], $9::text[], $10::text[], $11::text[], $12::text[], $13::text[], $14::text[], $15::timestamptz[])
          AS t (id, student_id, on_date, start_time, end_time, starts_at, ends_at, mode, place, link, topic, status, booked_by, booked_at)
          ORDER BY t.starts_at RETURNING *`, [String(advisorId), items.map((r) => r.id || `ava_${crypto.randomUUID()}`), items.map((r) => r.studentId || null), items.map((r) => r.date),
          items.map((r) => r.start), items.map((r) => r.end), items.map((r) => r.startsAt), items.map((r) => r.endsAt), items.map((r) => r.mode), items.map((r) => String(r.place || '')),
          items.map((r) => String(r.link || '')), items.map((r) => String(r.topic || '')), items.map((r) => r.status || 'open'), items.map((r) => r.bookedBy || null), items.map((r) => r.bookedAt || null)]);
      });
      return made.map(toAppointment).sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
    },

    async bookAdvisorAppointment({ id, studentId, topic = '', at, maxBooked }) {
      const when = at || new Date().toISOString();
      let out = null;
      await inTransaction(async (q) => {
        await q("SELECT pg_advisory_xact_lock(hashtext('avs|' || $1))", [String(studentId)]);
        out = (await q(`UPDATE scx_advisor_appointments a SET student_id = $2, topic = $3, status = 'booked', booked_at = $4::timestamptz, booked_by = 'student', version = a.version + 1
          WHERE a.id = $1 AND a.status = 'open' AND a.student_id IS NULL AND a.starts_at > $4::timestamptz
            AND (SELECT count(*) FROM scx_advisor_appointments b WHERE b.student_id = $2 AND b.status = 'booked' AND b.starts_at > $4::timestamptz) < $5
          RETURNING *`, [String(id), String(studentId), String(topic || ''), when, Number(maxBooked) || 0]))[0] || null;
        if (out) return;
        const cur = (await q('SELECT status, student_id, starts_at FROM scx_advisor_appointments WHERE id = $1', [String(id)]))[0];
        if (!cur || cur.status !== 'open' || cur.student_id || new Date(cur.starts_at).getTime() <= Date.parse(when)) throw new ConflictError('taken');
        throw new ConflictError('too_many');
      });
      return toAppointment(out);
    },

    async getAdvisorNote(id) {
      return toNote(await one('SELECT * FROM scx_advisor_notes WHERE id = $1', [String(id)]));
    },

    async listAdvisorNotes({ limit = 50, offset = 0, ...filter } = {}) {
      const params = [];
      const w = noteWhere(filter, params);
      return (await rows(`SELECT * FROM scx_advisor_notes ${w} ORDER BY on_date DESC, created_at DESC, id LIMIT $${params.push(lim(limit))} OFFSET $${params.push(off(offset))}`, params)).map(toNote);
    },

    async countAdvisorNotes(filter = {}) {
      const params = [];
      const r = await one(`SELECT count(*)::int AS n FROM scx_advisor_notes ${noteWhere(filter, params)}`, params);
      return r ? Number(r.n) : 0;
    },

    async saveAdvisorNote(n, { expectedVersion = 0 } = {}) {
      const expected = Number(expectedVersion) || 0;
      const vals = [n.id || `avn_${crypto.randomUUID()}`, String(n.studentId), String(n.advisorId), n.appointmentId || null, n.on, n.kind, String(n.sealed || ''), n.shared === true];
      if (expected === 0) {
        try {
          return toNote(await one(`INSERT INTO scx_advisor_notes (id, student_id, advisor_id, appointment_id, on_date, kind, sealed, shared, version, created_at, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, coalesce($9::timestamptz, now()), now()) RETURNING *`, [...vals, n.createdAt || null]));
        } catch (err) {
          if (err.code === '23505') throw new ConflictError('version');
          throw err;
        }
      }
      const r = await one(`UPDATE scx_advisor_notes SET student_id = $2, advisor_id = $3, appointment_id = $4, on_date = $5, kind = $6, sealed = $7, shared = $8, version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $9 RETURNING *`, [...vals, expected]);
      if (!r) throw new ConflictError('version');
      return toNote(r);
    },

    async lastAdvisorNotes({ advisorId, studentIds } = {}) {
      const list = Array.isArray(studentIds) ? studentIds.map(String) : [];
      if (!list.length) return [];
      return (await rows('SELECT student_id, max(on_date) AS last_on FROM scx_advisor_notes WHERE advisor_id = $1 AND student_id = ANY($2::text[]) GROUP BY student_id',
        [String(advisorId), list])).map((r) => ({ studentId: r.student_id, lastOn: r.last_on }));
    },
  };
};
